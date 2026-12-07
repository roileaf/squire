import fs from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from './fs-atomic.js';

const PRUNE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

function emptyData() {
  return { snapshots: {}, nextRollId: 1, nextRequestId: 1, rolls: [], requests: [] };
}

/** Drop v1 data (single snapshot, rolls/requests without a world). */
function migrate(data) {
  delete data.snapshot;
  data.snapshots ??= {};
  data.rolls = (data.rolls ?? []).filter((r) => r.worldId);
  data.requests = (data.requests ?? []).filter((r) => r.worldId);
  return data;
}

/** JSON-file store. All mutations persist atomically (write temp + rename), serialized. */
export async function createStore(dataDir) {
  await fs.mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, 'store.json');
  let data;
  try {
    data = migrate({ ...emptyData(), ...JSON.parse(await fs.readFile(file, 'utf8')) });
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    data = emptyData();
  }

  let chain = Promise.resolve();
  function persist() {
    const json = JSON.stringify(data);
    const next = chain.then(async () => {
      await writeFileAtomic(file, json);
    });
    chain = next.catch(() => {});
    return next;
  }

  const findRoll = (id) => data.rolls.find((r) => r.id === Number(id));
  const findRequest = (id) => data.requests.find((r) => r.id === Number(id));

  return {
    getSnapshot: (worldId) => data.snapshots[worldId] ?? null,
    listSnapshots: () => Object.values(data.snapshots),
    async setSnapshot(snapshot) {
      if (snapshot?.version !== 2 || typeof snapshot.worldId !== 'string') throw new Error('snapshot must be version 2 with a worldId');
      data.snapshots[snapshot.worldId] = snapshot;
      await persist();
    },
    /** Which world a Discord channel (or its thread parent) belongs to. */
    worldForChannel(channelId, parentId) {
      const worlds = Object.values(data.snapshots);
      if (!worlds.length) return { error: 'no-worlds' };
      for (const id of [channelId, parentId].filter(Boolean)) {
        const claims = worlds.filter((s) => (s.channels ?? []).includes(id));
        if (claims.length) {
          claims.sort((a, b) => Date.parse(b.syncedAt) - Date.parse(a.syncedAt));
          return { worldId: claims[0].worldId };
        }
      }
      if (worlds.length === 1) return { worldId: worlds[0].worldId };
      // A single world with no channels configured acts as the default for unclaimed channels.
      const unlinked = worlds.filter((s) => !(s.channels ?? []).length);
      if (unlinked.length === 1) return { worldId: unlinked[0].worldId };
      return { error: 'not-linked-channel' };
    },
    /** Queue something for Foundry to do (apply damage, spend a Hero Point). */
    async addAction(partial) {
      data.actions ??= [];
      data.nextActionId ??= 1;
      const action = { ...partial, id: data.nextActionId++, state: 'pending', createdAt: new Date().toISOString() };
      data.actions.push(action);
      await persist();
      return action;
    },
    pendingActions: (worldId) => (data.actions ?? []).filter((a) => a.worldId === worldId && a.state === 'pending'),
    actionsFor: (worldId, type, actorId) => (data.actions ?? []).filter((a) => a.worldId === worldId && a.type === type && a.actorId === actorId),
    /** Record Foundry's results ([{id, ok, error}]); returns the updated actions. */
    async ackActions(worldId, results) {
      const done = [];
      for (const r of results ?? []) {
        const action = (data.actions ?? []).find((a) => a.id === Number(r.id) && a.worldId === worldId && a.state === 'pending');
        if (!action) continue;
        Object.assign(action, r.ok ? { state: 'applied', appliedAt: new Date().toISOString() } : { state: 'failed', error: String(r.error ?? 'failed') });
        // Applied 5e damage to a concentrating creature: the save it now owes.
        const c = r.ok && action.type === 'applyDamage' ? r.concentration : null;
        if (c && Number.isInteger(c.dc) && c.dc > 0 && c.dc < 100) {
          action.concentration = { dc: c.dc, spells: (Array.isArray(c.spells) ? c.spells : []).map((s) => String(s).slice(0, 100)).slice(0, 5) };
        }
        done.push(action);
      }
      // Keep the queue small: drop finished actions older than 30 days.
      const cutoff = Date.now() - PRUNE_AFTER_MS;
      data.actions = (data.actions ?? []).filter((a) => a.state === 'pending' || Date.parse(a.appliedAt ?? a.createdAt) >= cutoff);
      await persist();
      return done;
    },
    /** Standing attack target for a Discord channel/thread: { worldId, tokenId, offGuard } or null. */
    getChannelTarget: (channelId) => (channelId && data.channelTargets?.[channelId]) || null,
    async setChannelTarget(channelId, target) {
      data.channelTargets ??= {};
      if (target) data.channelTargets[channelId] = target;
      else delete data.channelTargets[channelId];
      await persist();
    },
    /** The kingdom turn tracker message of a world: { channelId, messageId, since } or null. */
    getKingdomTurn: (worldId) => data.kingdomTurns?.[worldId] ?? null,
    async setKingdomTurn(worldId, record) {
      data.kingdomTurns ??= {};
      if (record) data.kingdomTurns[worldId] = record;
      else delete data.kingdomTurns[worldId];
      await persist();
    },
    /** Disconnect a world: forget its snapshot. Returns whether it existed. */
    async removeSnapshot(worldId) {
      if (!(worldId in data.snapshots)) return false;
      delete data.snapshots[worldId];
      await persist();
      return true;
    },

    async addRoll(partial) {
      const roll = { revealed: false, gmDms: [], ...partial, id: data.nextRollId++, at: new Date().toISOString(), imported: false };
      data.rolls.push(roll);
      await persist();
      return roll;
    },
    getRoll: (id) => findRoll(id),
    /** Every stored roll of a world, oldest first. */
    rollsFor: (worldId) => data.rolls.filter((r) => r.worldId === worldId),
    async updateRoll(id, patch) {
      const roll = findRoll(id);
      if (!roll) throw new Error(`No roll ${id}`);
      Object.assign(roll, patch);
      roll.version = (roll.version ?? 0) + 1;
      if (roll.imported) roll.updatedAfterImport = true;
      await persist();
      return roll;
    },
    rollsForImport(worldId, afterId) {
      const after = Number(afterId) || 0;
      return data.rolls.filter((r) => r.worldId === worldId && (r.id > after || r.updatedAfterImport)).sort((a, b) => a.id - b.id);
    },
    /**
     * Mark rolls up to upToId imported. If `imported` ([{id, version}]) is given, a re-sent
     * roll only loses its updatedAfterImport flag when the importer saw its latest version.
     */
    async ack(worldId, upToId, imported) {
      const upTo = Number(upToId);
      const seen = Array.isArray(imported) ? new Map(imported.map((r) => [Number(r.id), Number(r.version ?? 0)])) : null;
      for (const r of data.rolls) {
        if (r.worldId === worldId && r.id <= upTo) {
          if (r.updatedAfterImport && seen && seen.get(r.id) !== (r.version ?? 0)) continue;
          r.imported = true;
          r.updatedAfterImport = false;
        }
      }
      const cutoff = Date.now() - PRUNE_AFTER_MS;
      data.rolls = data.rolls.filter((r) => !(r.imported && Date.parse(r.at) < cutoff));
      await persist();
    },

    async addRequest(partial) {
      const request = { ...partial, id: data.nextRequestId++ };
      data.requests.push(request);
      await persist();
      return request;
    },
    getRequest: (id) => findRequest(id),
    async updateRequest(id, patch) {
      const request = findRequest(id);
      if (!request) throw new Error(`No request ${id}`);
      Object.assign(request, patch);
      await persist();
      return request;
    },
  };
}
