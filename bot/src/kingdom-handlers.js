// /kingdom command, its GM buttons (Apply effects, choose an option, Fame reroll, event ping / ongoing / stage / resolve) and Foundry acks for kingdom actions.
import { activityChoices, skillChoices, kingdomRoll, effectsOf, effectOps, statusLines, notAppliedText, collectPartial, upkeepPartial, eventPartial, endTurnPartial, eventRoll, eventSkillChoices, eventTitle, eventCheckSteps, manualEffect, chosenOption, applicableEffects } from './kingdom.js';
import { judge } from './rules.js';
import { turnSummary, turnRolls } from './kingdom-turn.js';

const NO_KINGDOM = 'No kingdom synced for this campaign. The GM needs Kingmaker Tools active and **Sync the Kingmaker kingdom** on, then open the world.';
const STALE_EVENT = "That event isn't ongoing anymore.";
const ANOTHER_OPTION = 'Another option was chosen.';
const QUEUED = 'Queued — Foundry applies it within a minute while the world is open in your GM browser.';
// Unknown Message, Unknown Channel, Missing Access, Missing Permissions
const GONE_CODES = new Set([10008, 10003, 50001, 50013]);
const TURN_STEPS = { collect: collectPartial, upkeep: upkeepPartial, event: eventPartial, endturn: endTurnPartial };

const button = (custom_id, label, style, emoji) => ({ type: 2, style, label, custom_id, ...(emoji ? { emoji: { name: emoji } } : {}) });
const row = (...components) => ({ type: 1, components });
/** Activities with a check (the module already drops dc:'none', this is a safety net). */
const hasCheck = (a) => a.dc !== null && a.dc !== undefined && a.dc !== 'none';
const sentToFoundry = (s) => s?.state === 'queued' || s?.state === 'applied';
const LEADER_ORDER = ['ruler', 'counselor', 'emissary', 'general', 'magister', 'treasurer', 'viceroy', 'warden'];
const sameEvent = (a, b) => a.id === b.id && (a.settlementSceneId || undefined) === (b.settlementSceneId || undefined);
const roleLabel = (role) => role.charAt(0).toUpperCase() + role.slice(1);
const leaderText = (kingdom, role) => {
  const name = kingdom.leaders?.[role]?.name;
  return name ? `${roleLabel(role)}: ${name}` : roleLabel(role);
};

export function createKingdomHandlers({ store, rng, isGm, worldFor, snapshotOf, resolveActor, postRoll, refreshGmDms, postMessage, fail, UserError, ephemeral, client, log = console }) {
  function kingdomOf(worldId) {
    const kingdom = snapshotOf(worldId)?.kingdom;
    if (!kingdom) throw new UserError(NO_KINGDOM);
    return kingdom;
  }

  /** The linked player's character, or null for a GM without one. */
  function rollerOf(i, worldId) {
    const res = resolveActor(snapshotOf(worldId), i.user.id);
    if (res.actor) return res.actor;
    if (isGm(i.user.id, worldId)) return null;
    return fail(res.error, i);
  }

  /** Kingdom actions Foundry hasn't applied yet, or applied after the last sync, oldest first. */
  function unsyncedActions(worldId) {
    const syncedAt = Date.parse(snapshotOf(worldId)?.syncedAt ?? 0);
    return store
      .actionsFor(worldId, 'kingdom', undefined) // kingdom actions carry no actorId
      .filter((a) => a.state === 'pending' || (a.state === 'applied' && Date.parse(a.appliedAt) > syncedAt))
      .sort((a, b) => a.id - b.id);
  }

  /** Synced Fame plus the Fame changes Foundry hasn't applied yet (or applied after the last sync). */
  function fameLeft(worldId, kingdom) {
    const change = unsyncedActions(worldId)
      .flatMap((a) => a.ops ?? [])
      .filter((op) => op.path === 'fame.now' && typeof op.delta === 'number')
      .reduce((sum, op) => sum + op.delta, 0);
    return (Number(kingdom.fame?.now) || 0) + change;
  }

  function fameButton(worldId, kingdom, partial, secret) {
    if (secret || partial.fortune || !(fameLeft(worldId, kingdom) > 0)) return () => [];
    return (id) => [row(button(`dr:kfame:${id}`, 'Reroll (Fame)', 2, '👑'))];
  }

  const trackerQueue = new Map(); // worldId -> promise chain, so two quick actions don't post two trackers

  /**
   * Keep the turn tracker message current: edit the stored one, or post a new one when there is none,
   * it belongs to an earlier turn, or it is gone (deleted, or the bot lost access). Never throws.
   * `repost` forces a new message (/kingdom turn).
   */
  function updateTracker(worldId, channelId, { repost = false } = {}) {
    const run = async () => {
      try {
        const kingdom = snapshotOf(worldId)?.kingdom;
        if (!kingdom || !client) return;
        const rolls = store.rollsFor(worldId);
        const { since } = turnRolls(rolls);
        const payload = { embeds: [turnSummary(rolls, kingdom)] };
        const saved = store.getKingdomTurn(worldId);
        if (saved && !repost && saved.since === since) {
          try {
            const channel = await client.channels.fetch(saved.channelId);
            await channel.messages.edit(saved.messageId, payload);
            return;
          } catch (err) {
            // Only a gone / inaccessible message or channel is reposted; a transient error keeps the stored tracker.
            if (!GONE_CODES.has(err?.code)) {
              log.warn?.('[squire] could not edit the kingdom turn tracker, keeping it', err?.message);
              return;
            }
            log.warn?.('[squire] the kingdom turn tracker is gone, reposting', err?.message);
          }
        }
        const channel = await client.channels.fetch(channelId);
        const msg = await channel.send(payload);
        await store.setKingdomTurn(worldId, { channelId, messageId: msg.id, since });
      } catch (err) {
        log.warn?.('[squire] could not update the kingdom turn tracker', err?.message);
      }
    };
    const next = (trackerQueue.get(worldId) ?? Promise.resolve()).then(run);
    trackerQueue.set(worldId, next);
    return next;
  }

  /** Kingdom activity rolls since the world's last End Turn. */
  function rollsThisTurn(worldId) {
    const rolls = store.rollsFor(worldId);
    const lastEnd = Math.max(0, ...rolls.filter((r) => r.kind === 'kingdom-endturn').map((r) => r.id));
    return rolls.filter((r) => r.id > lastEnd && r.kind === 'kingdom');
  }

  /** Was this activity already rolled since the world's last End Turn? */
  const doneThisTurn = (worldId, activityId) => rollsThisTurn(worldId).some((r) => r.activityId === activityId);

  /** The synced ongoing events with the event ops Foundry hasn't synced back yet, applied as the module does. */
  function ongoingEventsOf(worldId, kingdom) {
    const list = (kingdom.ongoingEvents ?? []).map((o) => ({ ...o }));
    for (const op of unsyncedActions(worldId).flatMap((a) => a.ops ?? [])) {
      if (op.op === 'addOngoingEvent') {
        if (!list.some((o) => sameEvent(o, op))) list.push({ id: op.id, stage: 0, ...(op.settlementSceneId ? { settlementSceneId: op.settlementSceneId } : {}) });
      } else if (op.op === 'setEventStage' || op.op === 'resolveEvent') {
        const at = list.findIndex((o) => o.id === op.id && (op.settlementSceneId === undefined || o.settlementSceneId === op.settlementSceneId));
        if (at < 0) continue;
        if (op.op === 'setEventStage') list[at].stage = op.stage;
        else list.splice(at, 1);
      }
    }
    return list;
  }

  /** The event this turn's last /kingdom event rolled, unless an event check resolved it since. */
  function currentEvent(worldId) {
    const rolls = store.rollsFor(worldId);
    const lastEnd = Math.max(0, ...rolls.filter((r) => r.kind === 'kingdom-endturn').map((r) => r.id));
    const last = rolls.filter((r) => r.id > lastEnd && r.kind === 'kingdom-event').sort((a, b) => a.id - b.id).at(-1);
    if (!last?.event) return null;
    const resolved = store
      .actionsFor(worldId, 'kingdom', undefined)
      .some((a) => a.rollId > last.id && a.state !== 'failed' && (a.ops ?? []).some((op) => op.op === 'resolveEvent' && op.id === last.event.id));
    return resolved ? null : last.event;
  }

  /** Events an event check can be for: this turn's event and the ongoing ones. */
  function eventEntries(worldId, kingdom) {
    const byId = new Map((kingdom.events ?? []).map((e) => [e.id, e]));
    const entries = ongoingEventsOf(worldId, kingdom)
      .filter((o) => byId.has(o.id))
      .map((o) => ({ event: byId.get(o.id), stage: o.stage ?? 0, ongoing: true, settlementSceneId: o.settlementSceneId }));
    const current = currentEvent(worldId);
    if (current && byId.has(current.id) && !entries.some((e) => e.event.id === current.id)) entries.unshift({ event: byId.get(current.id), stage: 0, ongoing: false });
    return entries;
  }

  const eventValue = (e) => (e.settlementSceneId ? `${e.event.id}@${e.settlementSceneId}` : e.event.id);

  function eventChoices(worldId, kingdom, query = '') {
    const q = String(query ?? '').trim().toLowerCase();
    return eventEntries(worldId, kingdom)
      .filter((e) => !q || eventTitle(e.event).toLowerCase().includes(q) || e.event.id.toLowerCase().includes(q))
      .slice(0, 25)
      .map((e) => {
        const count = e.event.stages?.length ?? 0;
        const name = `${eventTitle(e.event)}${count > 1 ? ` · stage ${e.stage + 1}/${count}` : ''}${e.ongoing ? (e.settlementSceneId ? ' · ongoing in a settlement' : ' · ongoing') : ' · this turn'}`;
        return { name: name.slice(0, 100), value: eventValue(e) };
      });
  }

  /** The event picked for an event check; a stale one (not this turn's, not ongoing) is refused. */
  function pickEvent(worldId, kingdom, value) {
    const entry = eventEntries(worldId, kingdom).find((e) => eventValue(e) === value);
    if (!entry) throw new UserError(STALE_EVENT);
    return entry;
  }

  /** The leader role this roll is made as: the leader option, else the role the roller's character holds. */
  function leaderOf(i, kingdom, actor) {
    const opt = i.options.getString('leader');
    if (opt) {
      if (!kingdom.leaders?.[opt] || kingdom.leaders[opt].vacant) throw new UserError("That leader role is vacant or isn't synced. Pick a leader from the list.");
      return opt;
    }
    if (!actor) return null;
    return LEADER_ORDER.find((r) => kingdom.leaders?.[r] && !kingdom.leaders[r].vacant && kingdom.leaders[r].actorId === actor.actorId) ?? null;
  }

  /** Name the leader on the roll, and count this leader's kingdom rolls this turn (a Fame reroll keeps the count). */
  function withLeader(partial, worldId, kingdom, role, leaderRoll = null) {
    if (!role) return partial;
    const count = leaderRoll ?? rollsThisTurn(worldId).filter((r) => r.leader === role && !r.rerollOf).length + 1;
    return { ...partial, label: `${partial.label} · ${leaderText(kingdom, role)}`, leader: role, leaderName: kingdom.leaders?.[role]?.name ?? null, leaderRoll: count };
  }

  function groupIndexOf(i, kingdom) {
    const raw = i.options.getString('group');
    if (raw === null || raw === undefined || raw === '') return null;
    const idx = Number(raw);
    if (!Number.isInteger(idx) || !kingdom.groups?.[idx]) throw new UserError("That group isn't synced. Pick one from the list.");
    return idx;
  }

  /** A kingdom check, with the skill bonus shown apart from the situational modifier. */
  function activityPartial(kingdom, activityId, skill, { modifier, groupIndex, leader = null }) {
    const p = kingdomRoll(kingdom, activityId, skill, { modifier, groupIndex, leader, rng });
    const group = groupIndex === null ? null : kingdom.groups[groupIndex];
    return { ...p, baseMod: p.mod - p.modifier, groupIndex, ...(group ? { label: `${p.label} · ${group.name}` } : {}) };
  }

  async function rollActivity(i, worldId, kingdom) {
    const actor = rollerOf(i, worldId);
    const activityId = i.options.getString('activity');
    const act = (kingdom.activities ?? []).find((a) => a.id === activityId);
    if (!act || !hasCheck(act)) throw new UserError("That activity isn't synced. Pick one from the list.");
    const skill = i.options.getString('skill');
    if (!skillChoices(kingdom, activityId).some((c) => c.value === skill)) {
      throw new UserError(`The kingdom can't use that skill for ${act.title}. Pick one from the list.`);
    }
    const groupIndex = groupIndexOf(i, kingdom);
    const secret = !!i.options.getBoolean('secret');
    const role = leaderOf(i, kingdom, actor);
    const partial = withLeader(activityPartial(kingdom, activityId, skill, { modifier: i.options.getInteger('modifier') ?? 0, groupIndex, leader: role }), worldId, kingdom, role);
    if (partial.oncePerRound && doneThisTurn(worldId, activityId)) partial.repeat = true;
    await postRoll(i, partial, { worldId, actorId: actor?.actorId ?? null, secret, components: fameButton(worldId, kingdom, partial, secret) });
  }

  async function rollEvent(i, worldId, kingdom) {
    const actor = rollerOf(i, worldId);
    const picked = pickEvent(worldId, kingdom, i.options.getString('event'));
    const skill = i.options.getString('skill');
    const role = leaderOf(i, kingdom, actor);
    let p;
    try {
      p = eventRoll(kingdom, picked.event.id, skill, { stage: picked.stage, leader: role, modifier: i.options.getInteger('modifier') ?? 0, rng });
    } catch (err) {
      if (err.message === 'bad-skill') throw new UserError(`${eventTitle(picked.event)} doesn't use that skill at this stage. Pick one from the list.`);
      if (err.message === 'bad-stage') throw new UserError("That event's stage isn't synced. Ask the GM to open the world.");
      throw err;
    }
    const partial = {
      ...p,
      baseMod: p.mod - p.modifier,
      ongoing: picked.ongoing,
      ...(picked.settlementSceneId ? { settlementSceneId: picked.settlementSceneId } : {}),
      // an event check doesn't count as one of the leader's activities
      ...(role ? { label: `${p.label} · ${leaderText(kingdom, role)}`, leader: role, leaderName: kingdom.leaders?.[role]?.name ?? null } : {}),
    };
    await postRoll(i, partial, { worldId, actorId: actor?.actorId ?? null, secret: !!i.options.getBoolean('secret') });
  }

  async function command(i) {
    const worldId = worldFor(i);
    const kingdom = kingdomOf(worldId);
    const sub = i.options.getSubcommand();
    if (sub === 'status') {
      // anyone in a linked channel
      const fields = [{ name: 'Not applied by Discord', value: notAppliedText(kingdom), inline: false }];
      await i.reply({ embeds: [{ title: `👑 ${kingdom.name ?? 'Kingdom'}`, description: statusLines(kingdom).join('\n'), color: 0x5865f2, fields }] });
      return;
    }
    if (sub === 'turn') {
      await i.reply({ content: 'Reposting the turn tracker.', flags: ephemeral });
      return updateTracker(worldId, i.channelId, { repost: true });
    }
    if (sub === 'roll' || sub === 'eventroll') {
      await (sub === 'roll' ? rollActivity : rollEvent)(i, worldId, kingdom);
      return updateTracker(worldId, i.channelId);
    }
    const step = TURN_STEPS[sub];
    if (!step) throw new UserError('Unknown kingdom command.');
    if (!isGm(i.user.id, worldId)) fail('not-gm');
    let partial = step(kingdom, rng);
    // No dice to show: the card lists what the step will do.
    if (partial.rule === 'info' && !partial.publicResult) partial = { ...partial, publicResult: partial.effects.map((e) => e.label).join(' · ') || 'Nothing to do' };
    await postRoll(i, partial, { worldId, actorId: null });
    await updateTracker(worldId, i.channelId);
  }

  function kingdomRollOf(id) {
    const roll = store.getRoll(id);
    if (!roll || !String(roll.kind ?? '').startsWith('kingdom')) throw new UserError('That roll no longer exists.');
    if (roll.rerolled) throw new UserError("This roll was rerolled; apply the new roll's effects.");
    return roll;
  }

  /**
   * Queue the effects at `indices` for Foundry and mark them queued with their rolled labels;
   * `marks` sets other effects' states (an option's "notChosen" / "chosen").
   * The states are claimed before anything is queued, so a double click finds them sent; if queueing
   * fails, the effects not queued get their old states back (all of them, marks too, when none was).
   */
  async function queueEffects(i, roll, indices, marks = {}) {
    const kingdom = kingdomOf(roll.worldId);
    const effects = effectsOf(roll);
    const before = effects.map((_, idx) => roll.effectStates?.[idx] ?? null);
    const states = effects.map((_, idx) => marks[idx] ?? before[idx]);
    const ops = {};
    for (const idx of indices) {
      let done;
      try {
        done = effectOps(effects[idx], kingdom, rng);
      } catch (err) {
        if (err.message === 'manual-effect') throw new UserError('That effect has to be applied in Foundry.');
        throw err;
      }
      ops[idx] = done.ops;
      states[idx] = { state: 'queued', label: done.label };
    }
    await store.updateRoll(roll.id, { effectStates: states }); // claim first: blocks double clicks
    const sent = [];
    try {
      for (const idx of indices) {
        await store.addAction({ worldId: roll.worldId, type: 'kingdom', rollId: roll.id, effectIndex: idx, ops: ops[idx] });
        sent.push(idx);
      }
    } catch (err) {
      const rollback = sent.length ? states.map((st, idx) => (indices.includes(idx) && !sent.includes(idx) ? before[idx] : st)) : before;
      await store.updateRoll(roll.id, { effectStates: rollback });
      throw err;
    }
    const updated = store.getRoll(roll.id);
    const content = !indices.length ? 'Option chosen — apply it in Foundry.' : indices.length > 1 ? `${indices.length} effects queued — Foundry applies them within a minute while the world is open in your GM browser.` : QUEUED;
    await i.reply({ content, flags: ephemeral });
    await refreshGmDms(updated);
  }

  function rollOfKind(id, kind) {
    const roll = store.getRoll(id);
    if (!roll || roll.kind !== kind) throw new UserError('That roll no longer exists.');
    return roll;
  }

  /** Queue one event op (add / next stage / resolve) and show it on the GM DM. */
  async function queueEventStep(i, roll, step, op) {
    await store.addAction({ worldId: roll.worldId, type: 'kingdom', rollId: roll.id, eventStep: step, ops: [op] });
    const updated = await store.updateRoll(roll.id, { eventSteps: { ...(roll.eventSteps ?? {}), [step]: { state: 'queued' } } });
    await i.reply({ content: QUEUED, flags: ephemeral });
    await refreshGmDms(updated);
  }

  /** The event check's event, still ongoing at the stage it was rolled for. */
  function ongoingFor(roll) {
    const kingdom = kingdomOf(roll.worldId);
    const entry = ongoingEventsOf(roll.worldId, kingdom).find((o) => sameEvent(o, { id: roll.eventId, settlementSceneId: roll.settlementSceneId }));
    if (!entry) throw new UserError(STALE_EVENT);
    if ((entry.stage ?? 0) !== roll.stage) throw new UserError(`The event is at stage ${(entry.stage ?? 0) + 1} now; roll a new event check.`);
    return entry;
  }

  const sceneOf = (roll) => (roll.settlementSceneId ? { settlementSceneId: roll.settlementSceneId } : {});

  const buttons = {
    async kapply(i, id, extra) {
      const roll = kingdomRollOf(id);
      if (!isGm(i.user.id, roll.worldId)) fail('not-gm');
      const idx = Number(extra);
      const effects = effectsOf(roll);
      const effect = effects[idx];
      if (!effect) throw new UserError('That effect no longer exists.');
      if (effect.choice) {
        const chosen = chosenOption(effects, roll.effectStates, effect.choice.group);
        if (chosen === null) throw new UserError('Pick one of the options.');
        if (chosen !== effect.choice.option) throw new UserError(ANOTHER_OPTION);
      }
      if (manualEffect(effect)) throw new UserError('That effect has to be applied in Foundry.');
      if (sentToFoundry(roll.effectStates?.[idx])) throw new UserError('Already sent to Foundry.');
      await queueEffects(i, roll, [idx]);
    },

    async kapplyall(i, id) {
      const roll = kingdomRollOf(id);
      if (!isGm(i.user.id, roll.worldId)) fail('not-gm');
      // choice groups are left to their option buttons, costs and maybe-choices to their own Apply buttons
      const todo = applicableEffects(effectsOf(roll), roll.effectStates, { skipCosts: true, skipMaybeChoice: true });
      if (!todo.length) throw new UserError('Nothing left to apply.');
      await queueEffects(i, roll, todo);
    },

    /**
     * Pick option `<group>.<option>` of a choice group: queue its effects, mark the other options not chosen.
     * Once one is picked, the others are refused.
     */
    async kopt(i, id, extra) {
      const roll = kingdomRollOf(id);
      if (!isGm(i.user.id, roll.worldId)) fail('not-gm');
      const [group, option] = String(extra ?? '').split('.').map(Number);
      const effects = effectsOf(roll);
      const members = effects.map((effect, idx) => ({ effect, idx })).filter(({ effect }) => effect.choice && effect.choice.group === group);
      if (!members.some(({ effect }) => effect.choice.option === option)) throw new UserError('That option no longer exists.');
      const chosen = chosenOption(effects, roll.effectStates, group);
      if (chosen !== null) throw new UserError(chosen === option ? 'Already sent to Foundry.' : ANOTHER_OPTION);
      const marks = {};
      const todo = [];
      for (const { effect, idx } of members) {
        if (effect.choice.option !== option) marks[idx] = { state: 'notChosen', label: effect.label };
        else if (manualEffect(effect)) marks[idx] = { state: 'chosen', label: effect.label };
        else todo.push(idx);
      }
      await queueEffects(i, roll, todo, marks);
    },

    /** Add the event /kingdom event rolled to the ongoing events (continuous and settlement events). */
    async kevadd(i, id) {
      const roll = rollOfKind(id, 'kingdom-event');
      if (!isGm(i.user.id, roll.worldId)) fail('not-gm');
      if (!roll.event || !(roll.event.continuous || roll.event.settlementTrait)) throw new UserError('That event is not continuous, so it is not added as an ongoing event.');
      if (sentToFoundry(roll.eventSteps?.add)) throw new UserError('Already sent to Foundry.');
      const sceneId = roll.event.settlementTrait ? kingdomOf(roll.worldId).settlement?.sceneId : null;
      await queueEventStep(i, roll, 'add', { op: 'addOngoingEvent', id: roll.event.id, ...(sceneId ? { settlementSceneId: sceneId } : {}) });
    },

    /** Ask the event's first-stage leader, in the channel the event was rolled in, to roll the event check. */
    async kevping(i, id) {
      const roll = rollOfKind(id, 'kingdom-event');
      if (!isGm(i.user.id, roll.worldId)) fail('not-gm');
      if (!roll.event) throw new UserError('That roll no longer exists.');
      const kingdom = kingdomOf(roll.worldId);
      const event = (kingdom.events ?? []).find((e) => e.id === roll.event.id) ?? roll.event;
      const stage = event.stages?.[0];
      const role = stage?.leader;
      if (!role) throw new UserError('This event names no leader to ping.');
      const holder = kingdom.leaders?.[role];
      const owner = holder && !holder.vacant ? snapshotOf(roll.worldId)?.actors?.find((a) => a.actorId === holder.actorId)?.ownerDiscordId : null;
      if (!owner) throw new UserError(`No linked player holds the ${roleLabel(role)} role.`);
      const skills = (stage.skills ?? []).map(roleLabel).join(' or ');
      await postMessage(roll.channelId, {
        content: `📜 <@${owner}>, **${eventTitle(event)}** needs a check from the ${roleLabel(role)}${holder.name ? ` (${holder.name})` : ''}: \`/kingdom eventroll\`${skills ? ` with ${skills}` : ''}.`,
        allowedMentions: { users: [owner] },
        ...(roll.messageId ? { reply: { messageReference: roll.messageId, failIfNotExists: false } } : {}),
      });
      await i.reply({ content: `Pinged the ${roleLabel(role)}.`, flags: ephemeral });
    },

    async kevstage(i, id) {
      const roll = rollOfKind(id, 'kingdom-eventcheck');
      if (!isGm(i.user.id, roll.worldId)) fail('not-gm');
      if (sentToFoundry(roll.eventSteps?.stage) || sentToFoundry(roll.eventSteps?.resolve)) throw new UserError('Already sent to Foundry.');
      if (!eventCheckSteps(roll).next) throw new UserError('This event has no further stage.');
      ongoingFor(roll);
      await queueEventStep(i, roll, 'stage', { op: 'setEventStage', id: roll.eventId, stage: roll.stage + 1, ...sceneOf(roll) });
    },

    async kevresolve(i, id) {
      const roll = rollOfKind(id, 'kingdom-eventcheck');
      if (!isGm(i.user.id, roll.worldId)) fail('not-gm');
      if (sentToFoundry(roll.eventSteps?.resolve) || sentToFoundry(roll.eventSteps?.stage)) throw new UserError('Already sent to Foundry.');
      if (!eventCheckSteps(roll).resolve) throw new UserError("This result doesn't resolve the event.");
      ongoingFor(roll);
      await queueEventStep(i, roll, 'resolve', { op: 'resolveEvent', id: roll.eventId, ...sceneOf(roll) });
    },

    /** Spend 1 Fame to reroll a kingdom check; the new result is the one that counts. */
    async kfame(i, id) {
      const old = store.getRoll(id);
      if (!old || old.kind !== 'kingdom') throw new UserError('That roll no longer exists.');
      const owner = snapshotOf(old.worldId)?.actors?.find((a) => a.actorId === old.actorId)?.ownerDiscordId;
      if (old.discordId !== i.user.id && owner !== i.user.id && !isGm(i.user.id, old.worldId)) throw new UserError('Only the person who rolled this (or a GM) can reroll it.');
      if (old.fortune) throw new UserError(`${old.label} is a fortune activity, so it can't be rerolled.`);
      if (old.rerollOf) throw new UserError("A reroll can't be rerolled.");
      if (old.rerolled) throw new UserError('This roll was already rerolled.');
      // the activity's costs (the first effects) don't count: they stay paid on the new roll
      const costCount = (old.costs ?? []).length;
      if ((old.effectStates ?? []).slice(costCount).some(sentToFoundry)) throw new UserError('Its effects were already sent to Foundry, so it can no longer be rerolled.');
      const kingdom = kingdomOf(old.worldId);
      if (!(kingdom.activities ?? []).some((a) => a.id === old.activityId)) throw new UserError("That activity isn't synced anymore.");
      if (!(fameLeft(old.worldId, kingdom) > 0)) throw new UserError('The kingdom has no Fame left.');

      await store.updateRoll(id, { rerolled: true }); // claim first: blocks double clicks
      await store.addAction({ worldId: old.worldId, type: 'kingdom', rollId: id, ops: [{ path: 'fame.now', delta: -1 }] });
      const fresh = withLeader(activityPartial(kingdom, old.activityId, old.skill, { modifier: old.modifier ?? 0, groupIndex: old.groupIndex ?? null, leader: old.leader ?? null }), old.worldId, kingdom, old.leader ?? null, old.leaderRoll ?? null);
      // Same DC as before (preset, from the group, or set by the GM), judged again.
      const { dc: _dc, presetDc: _preset, degree: _degree, outcome: _outcome, success: _success, ...base } = fresh;
      const partial =
        old.dc === null || old.dc === undefined
          ? { ...base, needs: 'dc' }
          : { ...base, dc: old.dc, needs: null, ...(old.presetDc ? { presetDc: true } : {}), ...judge(base, old.dc) };
      const paid = (old.effectStates ?? []).slice(0, costCount);
      const carry = paid.some(Boolean) && (partial.costs ?? []).length === costCount ? { effectStates: paid } : {};
      await postRoll(i, { ...partial, rerollOf: id, rerollLabel: 'Fame', ...(old.repeat ? { repeat: true } : {}), ...carry }, { worldId: old.worldId, actorId: old.actorId ?? null });
      try {
        await i.message?.edit({ components: [] });
      } catch (err) {
        log.warn?.('[squire] could not remove Fame reroll button', err?.message);
      }
      await refreshGmDms(store.getRoll(id));
      await updateTracker(old.worldId, i.channelId);
    },
  };

  /**
   * Lists for the /kingdom check form: activities with a check (by phase), the skills for the picked
   * activity or event, the negotiation groups, the events to roll, the filled leader roles.
   */
  function formData(worldId, draft) {
    const kingdom = kingdomOf(worldId);
    const activities = (kingdom.activities ?? []).filter(hasCheck).map((a) => ({ value: a.id, label: a.title, phase: a.phase ?? 'other', needsGroup: a.dc === 'negotiation' || a.dc === 'negotiationOrControl' }));
    const events = eventChoices(worldId, kingdom).map((c) => ({ value: c.value, label: c.name }));
    let skills = [];
    if (draft.view === 'eventroll') {
      const entry = eventEntries(worldId, kingdom).find((e) => eventValue(e) === draft.event);
      skills = entry ? eventSkillChoices(kingdom, entry.event.id, entry.stage) : [];
    } else if (draft.activity) skills = skillChoices(kingdom, draft.activity);
    const groups = (kingdom.groups ?? []).map((g, idx) => ({ value: String(idx), label: String(g.name) }));
    const leaders = LEADER_ORDER.filter((r) => kingdom.leaders?.[r] && !kingdom.leaders[r].vacant).map((r) => ({ value: r, label: leaderText(kingdom, r) }));
    return {
      kingdomName: kingdom.name ?? 'Kingdom',
      activities,
      events,
      skills: skills.map((s) => ({ value: s.value, label: s.name })),
      groups,
      leaders,
      leaderName: draft.leader ? leaderText(kingdom, draft.leader) : null,
    };
  }

  return {
    command,
    buttons,
    formData,

    /** Choices for a /kingdom option, or null when the option isn't a kingdom one. */
    autocomplete(i, focused) {
      if (!['activity', 'skill', 'group', 'leader', 'event'].includes(focused.name)) return null;
      const worldId = worldFor(i, { optional: true });
      const kingdom = snapshotOf(worldId)?.kingdom;
      if (!kingdom) return [];
      if (focused.name === 'event') return eventChoices(worldId, kingdom, focused.value);
      if (focused.name === 'skill' && i.options.getSubcommand() === 'eventroll') {
        const entry = eventEntries(worldId, kingdom).find((e) => eventValue(e) === i.options.getString('event'));
        return entry ? eventSkillChoices(kingdom, entry.event.id, entry.stage) : [];
      }
      if (focused.name === 'activity') return activityChoices({ ...kingdom, activities: (kingdom.activities ?? []).filter(hasCheck) }, focused.value);
      if (focused.name === 'skill') return skillChoices(kingdom, i.options.getString('activity'));
      if (focused.name === 'leader') return LEADER_ORDER.filter((r) => kingdom.leaders?.[r] && !kingdom.leaders[r].vacant).map((r) => ({ name: leaderText(kingdom, r).slice(0, 100), value: r }));
      return (kingdom.groups ?? []).map((g, idx) => ({ name: String(g.name).slice(0, 100), value: String(idx) }));
    },

    /** Foundry finished a kingdom action: mark its effect applied/failed on the GM DM. */
    async onAction(a) {
      if (a.eventStep) {
        const roll = store.getRoll(a.rollId);
        if (!roll) return;
        const eventSteps = { ...(roll.eventSteps ?? {}), [a.eventStep]: { state: a.state, error: a.error ?? null } };
        await refreshGmDms(await store.updateRoll(a.rollId, { eventSteps }));
        return;
      }
      if (a.effectIndex === undefined || a.effectIndex === null) return; // e.g. a Fame spend
      const roll = store.getRoll(a.rollId);
      if (!roll) return;
      const mark = async (r) => {
        const states = [...(r.effectStates ?? [])];
        states[a.effectIndex] = { ...(states[a.effectIndex] ?? {}), state: a.state, error: a.error ?? null };
        await refreshGmDms(await store.updateRoll(r.id, { effectStates: states }));
      };
      await mark(roll);
      // a cost paid before a Fame reroll shows on the reroll too (kfame carried its state over)
      if (roll.rerolled && a.effectIndex < (roll.costs ?? []).length) {
        const reroll = store.rollsFor(roll.worldId).find((r) => r.rerollOf === roll.id);
        if (reroll?.effectStates?.[a.effectIndex]) await mark(reroll);
      }
    },
  };
}
