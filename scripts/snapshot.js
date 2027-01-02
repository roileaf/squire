import { getSetting } from './settings.js';
import { getAdapter } from './adapters/index.js';
import { discordIds } from './lib/mapping.js';
import { sheetText } from './lib/actor-sheet.js';
import { kingdomSnapshot } from './adapters/pf2e-kingdom.js';

function absoluteUrl(path) {
  if (!path) return null;
  try {
    return new URL(path, window.location.origin).href;
  } catch {
    return null;
  }
}

/** Discord channel IDs linked to this world (from the setup window). */
export function linkedChannels() {
  return String(getSetting('channels') ?? '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter((s) => /^\d{17,20}$/.test(s));
}

/** The PC a mapping row points at: explicit override, else the user's assigned character. */
export function mappedActor(row, adapter) {
  const actor = row.actorId ? game.actors.get(row.actorId) : game.users.get(row.foundryUserId)?.character;
  return actor && adapter?.pcTypes.includes(actor.type) ? actor : null;
}

const activeRows = () => (getSetting('mappings') ?? []).filter((m) => String(m.discordId ?? '').trim());

/** Build the v2 snapshot envelope the bot expects. Throws if the system isn't supported. */
export async function buildSnapshot() {
  const adapter = await getAdapter(game.system.id);
  if (!adapter) throw new Error(`Squire doesn't support ${game.system.title ?? game.system.id} yet.`);
  const rows = activeRows();
  const actors = [];
  for (const row of rows) {
    const actor = mappedActor(row, adapter);
    if (!actor) continue;
    let rollables = [];
    try {
      rollables = await adapter.rollables(actor);
    } catch (err) {
      console.error(`squire | could not read rolls for ${actor.name}`, err);
    }
    let sheet = '';
    try {
      sheet = sheetText(actor);
    } catch (err) {
      console.error(`squire | could not read the sheet of ${actor.name}`, err);
    }
    actors.push({ actorId: actor.id, name: actor.name, img: absoluteUrl(actor.img), ownerDiscordId: String(row.discordId).trim(), rollables, sheet, ...(adapter.actorExtras?.(actor) ?? {}) });
  }
  let kingdom = null;
  if (game.system.id === 'pf2e') {
    try {
      kingdom = await kingdomSnapshot();
    } catch (err) {
      console.error('squire | could not read the kingdom', err);
    }
  }
  return {
    version: 2,
    system: game.system.id,
    systemVersion: game.system.version,
    worldId: game.world.id,
    worldTitle: game.world.title,
    syncedAt: new Date().toISOString(),
    channels: linkedChannels(),
    gmDiscordIds: discordIds(getSetting('gmIds')).ids,
    secretInChannel: getSetting('secretInChannel'),
    targets: adapter.targets ? await adapter.targets() : [],
    mappings: rows.map(({ discordId, foundryUserId, actorId }) => ({ discordId: String(discordId).trim(), foundryUserId, actorId: actorId || null })),
    actors,
    kingdom,
  };
}

/** Actor ids of all currently mapped PCs. */
export async function mappedActorIds() {
  const adapter = await getAdapter(game.system.id);
  return new Set(activeRows().map((r) => mappedActor(r, adapter)).filter(Boolean).map((a) => a.id));
}
