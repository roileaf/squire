import { DiceError, rollFormula, splitNote } from './dice.js';
import { typedRolls } from './typed-rolls.js';
import { resolveActor, findRollable, listRollables, previewChoices, rollablesOf, snapshotAgeDays } from './actors.js';
import { rollRollable, damagePartial, judge, penalty, readModifier, saveMultiplier } from './rules.js';
import { skillAction, actionEffect, defenseKey, secretCheck } from './skill-actions.js';
import { createPrivateCards } from './private-cards.js';
import { autoMode } from './advantage.js';
import { publicRollEmbed, gmDmEmbed, gmButtons, dcButtons, revealText, targetLabel } from './embeds.js';
import { createKingdomHandlers } from './kingdom-handlers.js';
import { createMapHandlers } from './map-handlers.js';
import { newDraft, formPayload, shownRolls, pickRolls, dcModal, readDcs, modifierModal, readModifiers, isFiltered, playersShown, coveredByTarget, openKeys, measureOf } from './request-form.js';
import { searchEntries, resultsPayload, searchModal, entryEmbed, SEARCH_MENU, SHARE_BUTTON } from './search.js';
import { diceModal, targetModal, heroModal, modalValue, newRollDraft, shownRollChoices, rollFormPayload, rollMoreModal, rollValues, targetable, newKingdomDraft, kingdomHubPayload, kingdomCheckPayload, kingdomMoreModal, kingdomValues } from './command-forms.js';

export const EPHEMERAL = 64; // MessageFlags.Ephemeral

const SECRET_TEXT = '🤫 Rolled secretly; the GM has the result.';
const MODE_LABELS = { advantage: 'Advantage', disadvantage: 'Disadvantage', edge: 'Edge', bane: 'Bane', 'double-edge': 'Double Edge', 'double-bane': 'Double Bane' };
const ERRORS = {
  'no-worlds': 'No character data yet — your GM needs to open Foundry once with the Squire module enabled.',
  'no-snapshot': 'No character data yet — your GM needs to open Foundry once with the Squire module enabled.',
  'not-gm': 'Only GMs can do that.',
  'unknown-pc': "That PC isn't in this campaign's synced data.",
  'bad-mode': "That option doesn't apply to this roll.",
  'no-damage': 'That roll has no damage formula.',
  channel: "Rolling isn't enabled in this channel.",
};

class UserError extends Error {}

const button = (custom_id, label, style = 1, emoji) => ({ type: 2, style, label, custom_id, ...(emoji ? { emoji: { name: emoji } } : {}) });
const row = (...buttons) => ({ type: 1, components: buttons });

const NO_SEARCH = "Nothing to search yet for this campaign. The GM uploads the compendiums from Foundry: **Game Settings → Squire → Searchable compendiums**.";
const SEARCH_GONE = "That entry isn't searchable anymore. Run /search again.";

export function createHandlers({ store, search = null, maps = null, gmIds, allowedChannels = null, rng = Math.random, client, log = console, memberLookupMs = 1500, now = Date.now }) {
  const snapshotOf = (worldId) => (worldId ? store.getSnapshot(worldId) : null);
  /** Who runs a campaign: the GMs named in its Foundry setup, or the bot's own list when it names none. */
  function gmsOf(worldId) {
    const own = snapshotOf(worldId)?.gmDiscordIds;
    const ids = (Array.isArray(own) ? own : []).filter((id) => /^\d{17,20}$/.test(id));
    return ids.length ? new Set(ids) : gmIds;
  }
  /** Always asked about one campaign (null: a channel without one). Forgetting which must not pass as "any". */
  function isGm(userId, worldId) {
    if (worldId === undefined) throw new Error('isGm needs a campaign');
    return gmsOf(worldId).has(userId);
  }
  /** Secret results, and outcomes of rolls that need a DC, go to a GM in the channel, only they can see them (the campaign can turn it off: DMs). */
  const cards = createPrivateCards({ ephemeral: EPHEMERAL, now });
  const secretInChannel = (worldId) => snapshotOf(worldId)?.secretInChannel !== false;
  const cardInChannel = (roll) => (roll.secret || !!roll.needs) && secretInChannel(roll.worldId);
  /** A stored roll, for a button only its campaign's GMs may use. */
  function rollForGm(i, id) {
    const roll = store.getRoll(id);
    if (!roll) throw new UserError('That roll no longer exists.');
    if (!isGm(i.user.id, roll.worldId ?? null)) fail('not-gm');
    return roll;
  }
  /** A scene creature presented like an actor, so the GM can roll for it ("npc:<tokenId>"). */
  const creatureActor = (worldId, tokenId) => {
    const t = snapshotOf(worldId)?.targets?.find((x) => x.tokenId === tokenId);
    return t ? { actorId: `npc:${t.tokenId}`, name: t.name, img: t.img, rollables: t.rollables ?? [], statuses: t.statuses ?? [], npc: true } : null;
  };
  const actorById = (worldId, actorId) =>
    String(actorId ?? '').startsWith('npc:')
      ? creatureActor(worldId, String(actorId).slice(4))
      : snapshotOf(worldId)?.actors?.find((a) => a.actorId === actorId) ?? null;
  const userName = (i) => i.user.displayName ?? i.user.globalName ?? i.user.username;
  const messageUrl = (roll) => (roll.messageId ? `https://discord.com/channels/${roll.guildId}/${roll.channelId}/${roll.messageId}` : null);
  const linkChannel = (i) => i.channel?.parentId ?? i.channelId;

  function fail(code, i) {
    if (code === 'not-linked') throw new UserError(`You're not linked to a character in this campaign. Ask your GM to link Discord ID \`${i.user.id}\`.`);
    if (code === 'not-linked-channel') {
      throw new UserError(`This channel isn't linked to a campaign. The GM can add channel ID \`${linkChannel(i)}\` in Foundry's Squire setup.`);
    }
    throw new UserError(ERRORS[code] ?? 'Something went wrong.');
  }

  /** Resolve the campaign for this interaction's channel. */
  function worldFor(i, { optional = false } = {}) {
    const res = store.worldForChannel(i.channelId, i.channel?.parentId);
    if (res.error) {
      if (optional) return null;
      fail(res.error, i);
    }
    return res.worldId;
  }

  /** `what` is "key", or "actorId::key" when a GM picked a roll from the all-PCs list. */
  function splitWhat(what) {
    const s = String(what ?? '');
    const at = s.indexOf('::');
    return at > 0 ? { pc: s.slice(0, at), key: s.slice(at + 2) } : { pc: null, key: s };
  }

  function actorFor(i, worldId, { allowPc = true, pc = null } = {}) {
    const pcActorId = allowPc ? i.options.getString('pc') || pc : null;
    const res = resolveActor(snapshotOf(worldId), i.user.id, { gmIds: gmsOf(worldId), pcActorId: pcActorId || undefined });
    if (res.error) fail(res.error, i);
    return res.actor;
  }

  function rollableFor(i, actor, key) {
    if (!rollablesOf(actor).length) throw new UserError('No rolls are synced for this character yet — the GM may need to open Foundry so it can sync.');
    const rollable = findRollable(actor, key);
    if (!rollable) throw new UserError("Your character doesn't have that roll. Pick one from the list.");
    return rollable;
  }

  function attempt(fn) {
    try {
      return fn();
    } catch (err) {
      if (err instanceof DiceError) throw new UserError(`Bad formula: ${err.message}`);
      if (ERRORS[err.message]) fail(err.message);
      throw err;
    }
  }

  function dmPayload(roll) {
    const actor = actorById(roll.worldId, roll.actorId);
    const campaign = snapshotOf(roll.worldId)?.worldTitle;
    return { embeds: [gmDmEmbed(roll, actor, messageUrl(roll), { campaign })], components: gmButtons(roll) };
  }

  async function sendDm(userId, payload) {
    const user = await client.users.fetch(userId);
    const msg = await user.send(payload);
    return { userId, channelId: msg.channelId, messageId: msg.id };
  }

  /** Show a GM a result: privately in the channel through `door` (see private-cards.js), else by DM. */
  async function sendToGm(what, userId, payload, door) {
    if (door) {
      try {
        return await cards.show(what, userId, door, payload);
      } catch (err) {
        log.warn?.(`[squire] private result refused, sending a DM: ${err?.message ?? err}`);
      }
    }
    return sendDm(userId, payload);
  }

  /** Bring a sent result up to date. Returns where it is now (a private card can move to a DM). */
  async function refreshForGm(what, sent, payload) {
    if (sent.private) return (await cards.update(what, sent, payload)) ?? sendDm(sent.userId, payload);
    const channel = await client.channels.fetch(sent.channelId);
    await channel.messages.edit(sent.messageId, payload);
    return sent;
  }

  /** Refresh every GM's copy; returns the new list when one moved, else null. */
  async function refreshAll(what, sent = [], payload) {
    const results = await Promise.allSettled(sent.map((s) => refreshForGm(what, s, payload)));
    const next = results.map((r, idx) => (r.status === 'fulfilled' ? r.value : sent[idx]));
    return next.some((s, idx) => s !== sent[idx]) ? next : null;
  }

  /** `own`: a GM who already has the result in front of them (its entry). GMs who got it earlier keep theirs. */
  async function sendGmDms(roll, own = null) {
    const payload = dmPayload(roll);
    const inChannel = cardInChannel(roll);
    const gmDms = [...(own ? [own] : []), ...(roll.gmDms ?? []).filter((s) => s.userId !== own?.userId)];
    const has = new Set(gmDms.map((s) => s.userId));
    // A reroll: the GM who judged the first roll has just been in the channel.
    const door = (userId) => cards.requestDoor(roll.requestId, userId) ?? (roll.rerollOf ? cards.clickDoor(userId, roll.channelId) : null);
    const results = await Promise.allSettled(
      [...gmsOf(roll.worldId)]
        .filter((userId) => !has.has(userId))
        .map((userId) => sendToGm(`roll:${roll.id}`, userId, payload, inChannel ? door(userId) : null)),
    );
    for (const r of results) {
      if (r.status === 'fulfilled') gmDms.push(r.value);
      else log.warn?.(`[squire] GM DM failed: ${r.reason?.message ?? r.reason}`);
    }
    await store.updateRoll(roll.id, { gmDms });
  }

  async function refreshGmDms(roll) {
    const moved = await refreshAll(`roll:${roll.id}`, roll.gmDms, dmPayload(roll));
    if (moved) await store.updateRoll(roll.id, { gmDms: moved });
  }

  /** The reply to a secret roll. Returns the roller's own copy of the result if they're a GM and got it here. */
  async function replySecret(i, roll, comps) {
    const own = isGm(i.user.id, roll.worldId ?? null) && secretInChannel(roll.worldId);
    if (own && !comps.length) return cards.reply(`roll:${roll.id}`, i, dmPayload(roll));
    await i.reply({ content: SECRET_TEXT, flags: EPHEMERAL, ...(comps.length ? { components: comps } : {}) });
    // The reply has a menu of its own (who's in the area), so the result is a second message.
    return own ? cards.showNow(`roll:${roll.id}`, i, dmPayload(roll)).catch(() => null) : null;
  }

  /** Secret-check skill actions (Sense Motive, Lie) are always rolled secretly, whatever was asked. */
  const secretAction = (rollable) => !!skillAction(rollable?.skillAction)?.secret;

  /** A message's rows with these buttons added, next to its own when there is room. */
  function withButtons(rows, buttons) {
    if (!buttons.length) return rows;
    const at = rows.findIndex((r) => r.components.every((c) => c.type === 2) && r.components.length + buttons.length <= 5);
    return at < 0 ? [...rows, row(...buttons)] : rows.map((r, idx) => (idx === at ? row(...r.components, ...buttons) : r));
  }

  /** Whether a button or pop-up came from the roll's own message in the channel, not from a GM's card. */
  const onRollCard = (i, roll) => !!roll.askedOnCard && !!i.message && i.message.id === roll.messageId;
  const cardRowsOf = (roll) => (roll.rerolled ? [] : roll.cardRows ?? []);

  /** Store a roll, post it (public or secret), DM GMs when relevant. */
  async function postRoll(i, partial, { worldId, actorId, secret = false, components = () => [], dmGms = true } = {}) {
    // The GM set the DC up front and the roll is public: show the outcome at once (never the DC).
    const preJudged = !secret && partial.presetDc && partial.outcome !== undefined && partial.outcome !== null;
    if (preJudged) partial = { ...partial, revealed: true, publicResult: partial.publicResult ?? partial.outcome };
    const roll = await store.addRoll({
      ...partial,
      worldId,
      actorId,
      secret,
      discordId: i.user.id,
      userName: userName(i),
      guildId: i.guildId,
      channelId: i.channelId,
    });
    let own = null;
    if (secret) {
      own = await replySecret(i, roll, components(roll.id));
    } else {
      const actor = actorById(worldId, actorId);
      const embed = publicRollEmbed(roll, actor, actor ? snapshotAgeDays(snapshotOf(worldId)) : null, { userName: roll.userName });
      const comps = components(roll.id);
      // It waits for a DC: the GM sets it right here, and hears the outcome then. Nothing to send them before.
      const ask = dmGms && cardInChannel(roll) ? dcButtons(roll) : [];
      const rows = withButtons(comps, ask);
      await i.reply({ embeds: [embed], ...(rows.length ? { components: rows } : {}) });
      const msg = await i.fetchReply();
      await store.updateRoll(roll.id, { messageId: msg.id, channelId: msg.channelId ?? roll.channelId, ...(ask.length ? { askedOnCard: true, cardRows: comps } : {}) });
      if (ask.length) return store.getRoll(roll.id);
    }
    // Nothing left for the GM to decide (no buttons) on a pre-judged public roll: no DM,
    // unless it repeats a once-per-turn kingdom activity (the GM DM says "already done this turn").
    const skipDm = preJudged && !roll.repeat && !(roll.leaderRoll > 1) && !gmButtons(store.getRoll(roll.id)).length;
    if ((dmGms || secret) && !skipDm) {
      // A GM's own public roll that needed a DC: everyone has the roll, they get the card with its outcome.
      if (!secret && cardInChannel(roll) && isGm(i.user.id, worldId ?? null)) {
        own = await cards.showNow(`roll:${roll.id}`, i, dmPayload(store.getRoll(roll.id))).catch(() => null);
      }
      await sendGmDms(store.getRoll(roll.id), own);
    }
    return store.getRoll(roll.id);
  }

  /** The standing target for this thread (or its parent channel) in this world, if any. */
  function targetFor(i, worldId) {
    const targets = snapshotOf(worldId)?.targets ?? [];
    // A target picked on the roll itself wins over the thread's standing target.
    const picked = i.options.getString?.('target');
    if (picked?.startsWith('pc:')) {
      // A creature attacking / affecting a PC.
      const pc = snapshotOf(worldId)?.actors?.find((a) => a.actorId === picked.slice(3));
      if (!pc) throw new UserError("That character isn't in this campaign's synced data.");
      return { token: { tokenId: null, actorId: pc.actorId, name: pc.name, ac: pc.ac, defenseDC: pc.defenseDC, offGuard: false, weaknesses: [], statuses: pc.statuses ?? [], rollables: pc.rollables ?? [] }, pickedByRoller: true, isPc: true };
    }
    if (picked) {
      const token = targets.find((x) => x.tokenId === picked);
      if (!token) throw new UserError("That creature isn't on the synced scene. Pick one from the list.");
      return { token, forcedOffGuard: false, pickedByRoller: true };
    }
    const t = store.getChannelTarget(i.channelId) ?? store.getChannelTarget(i.channel?.parentId);
    if (!t || t.worldId !== worldId) return null;
    const token = targets.find((x) => x.tokenId === t.tokenId);
    return token ? { token, forcedOffGuard: !!t.offGuard } : null;
  }

  /**
   * Judge an attack against the thread's target: its AC (−2 when the GM marked it off-guard and
   * Foundry didn't already), and pre-pick the damage situation (off-guard or normal).
   */
  function againstTarget(partial, rollable, target) {
    if (!target || partial.needs !== 'dc') return partial;
    // Skill action (Trip, Demoralize, …): against the target's save or Perception DC.
    const action = skillAction(rollable.skillAction);
    if (action) {
      const who = target.token;
      const where = target.isPc ? { targetActorId: who.actorId } : { targetTokenId: who.tokenId, targetSceneId: who.sceneId ?? null };
      const stat = findRollable(who, defenseKey(action));
      const out = { ...partial, targetName: who.name, ...where };
      if (!stat) return out; // no synced defense: the GM sets the DC
      const dc = 10 + (Number(stat.mod) || 0);
      return { ...out, dc, ...judge(partial, dc) };
    }
    // A creature's save against a PC's effect uses that PC's spell/class DC.
    if (target.isPc && partial.group === 'Save' && Number.isFinite(target.token.defenseDC)) {
      const dc = target.token.defenseDC;
      return { ...partial, dc, ...judge(partial, dc), targetName: target.token.name, targetActorId: target.token.actorId };
    }
    if (partial.group !== 'Attack' || !Number.isFinite(Number(target.token.ac))) return partial;
    const { token, forcedOffGuard, pickedByRoller } = target;
    const offGuard = token.offGuard || forcedOffGuard;
    const ac = Number(token.ac) - (forcedOffGuard && !token.offGuard ? 2 : 0);
    const variants = rollable.damageVariants ?? [];
    const offGuardIdx = variants.findIndex((v) => v.kind === 'off-guard');
    let damageChoice;
    if (offGuard && offGuardIdx >= 0) damageChoice = offGuardIdx;
    // GM-set target that isn't off-guard: normal damage. Player-picked: keep the menu (they may be flanking).
    else if (!offGuard && !pickedByRoller && variants.every((v) => v.kind === 'off-guard')) damageChoice = 'base';
    return {
      ...partial,
      dc: ac,
      ...judge(partial, ac),
      targetName: token.name,
      targetTokenId: token.tokenId,
      targetSceneId: token.sceneId ?? null,
      ...(token.actorId ? { targetActorId: token.actorId } : {}),
      targetOffGuard: offGuard,
      targetWeaknesses: token.weaknesses ?? [],
      ...(damageChoice !== undefined ? { damageChoice } : {}),
    };
  }

  /**
   * Hero Points the PC can still spend: the synced value minus spends Foundry hasn't applied yet,
   * or applied after the last sync. null when the system/PC has no Hero Points.
   */
  function heroPointsLeft(worldId, actor) {
    const value = actor?.heroPoints?.value;
    if (!Number.isFinite(value)) return null;
    const syncedAt = Date.parse(snapshotOf(worldId)?.syncedAt ?? 0);
    // Each action changes the value by its delta (a reroll spends one: no delta = −1).
    const change = store
      .actionsFor(worldId, 'heroPoint', actor.actorId)
      .filter((a) => a.state === 'pending' || (a.state === 'applied' && Date.parse(a.appliedAt) > syncedAt))
      .reduce((sum, a) => sum + (a.delta ?? -1), 0);
    const max = Number(actor.heroPoints.max) || Infinity;
    return Math.min(max, Math.max(0, value + change));
  }

  /** A creature on the synced scene as a roll target (from a /request or the GM's pick), or null. */
  function sceneTarget(worldId, tokenId) {
    const token = tokenId ? (snapshotOf(worldId)?.targets ?? []).find((x) => x.tokenId === tokenId) : null;
    return token ? { token, forcedOffGuard: false } : null;
  }

  /**
   * Roll a /request: judged against its DC if the GM set one, otherwise against its target creature
   * (an attack vs its AC, a skill action vs its save/Perception DC), otherwise left for the GM.
   */
  function requestPartial(request, rollable, index = 0, actor = null) {
    const auto = autoMode(rollable, actor, sceneTarget(request.worldId, request.targetTokenId)?.token);
    let partial = withDamageFlags(attempt(() => rollRollable(rollable, { mode: auto?.mode ?? undefined, modifier: request.modifiers?.[index] ?? 0, rng })), rollable);
    if (auto) partial = { ...partial, modeReason: auto.reason };
    const dc = request.dcs?.[index] ?? request.dc;
    if (dc !== null && dc !== undefined && partial.needs === 'dc') return { ...partial, dc, presetDc: true, ...judge(partial, dc) };
    // Draw Steel test: the GM picked easy/medium/hard in the form.
    if (typeof dc === 'string' && partial.needs === 'difficulty') return { ...partial, difficulty: dc, presetDc: true, ...judge(partial, dc) };
    return withTargetOptions(againstTarget(partial, rollable, sceneTarget(request.worldId, request.targetTokenId)), rollable, request.worldId);
  }

  /** A skill action rolled without a target: the scene's creatures, for the GM to pick one (its DC). */
  function withTargetOptions(partial, rollable, worldId) {
    if (!rollable.skillAction || partial.needs !== 'dc' || partial.targetName || partial.outcome) return partial;
    const count = new Map();
    const options = (snapshotOf(worldId)?.targets ?? []).slice(0, 25).map((t) => {
      const n = (count.get(t.name) ?? 0) + 1;
      count.set(t.name, n);
      return { label: `${t.name}${n > 1 ? ` (${n})` : ''}`.slice(0, 100), value: t.tokenId };
    });
    return options.length ? { ...partial, targetOptions: options } : partial;
  }

  /** The GM picked the creature a skill action was against: its DC judges the roll. */
  async function pickTarget(i, id) {
    const roll = rollForGm(i, id);
    if (roll.outcome) throw new UserError('That roll was already judged.');
    const target = sceneTarget(roll.worldId, i.values?.[0]);
    if (!target) throw new UserError("That creature isn't on the synced scene any more.");
    const out = againstTarget(roll, { skillAction: roll.skillAction }, target);
    const fields = { targetName: out.targetName, targetTokenId: out.targetTokenId ?? null, targetSceneId: out.targetSceneId ?? null, targetOptions: null };
    if (out.dc === undefined || out.dc === null) {
      await i.deferReply({ flags: EPHEMERAL });
      const updated = await store.updateRoll(id, fields);
      await i.editReply({ content: `${out.targetName} has no synced defense for this. Use Set DC.` });
      await refreshGmDms(updated);
      return;
    }
    await applyJudgement(i, roll, out.dc, { ...fields, dc: out.dc });
  }

  /** "Hero Point" (PF2e) or "Inspiration" (5e). */
  const heroLabel = (actor) => actor?.heroPoints?.label ?? 'Hero Point';

  /** "Reroll (Hero Point)" under a d20 check/attack card, when the PC has a Hero Point to spend. */
  function heroButton(worldId, actor, partial, secret) {
    if (secret || partial.natural === undefined || !(heroPointsLeft(worldId, actor) > 0)) return () => [];
    return (id) => [row(button(`dr:hero:${id}`, `Reroll (${heroLabel(actor)})`, 2, '🦸'))];
  }

  /** GM summary for a group request: one line per member, filled in as they roll. */
  function groupSummaryPayload(request) {
    const snap = snapshotOf(request.worldId);
    const keys = keysOf(request);
    const icon = (r) => (r.outcome ? (r.degree >= 2 ? '✅' : '❌') : '🎲');
    const result = (r) => `${r.total}${r.outcome ? ` · ${r.outcome}` : ''}${r.natural === 20 || r.natural === 1 ? ` (nat ${r.natural})` : ''}`;
    const lines = request.members.map((m) => {
      const actor = snap?.actors?.find((a) => a.actorId === m.actorId);
      const name = actor?.name ?? m.actorId;
      const rolls = rollsOf(m, 'rollId');
      if (keys.length > 1 && !request.pickOne) {
        // Every roll they have: done ones with their result, the rest waiting.
        const parts = keys.flatMap((k, idx) => {
          const r = rolls[idx] > 0 ? store.getRoll(rolls[idx]) : null;
          if (r) return [`${icon(r)} ${r.label} ${result(r)}`];
          return findRollable(actor, k) ? [`⏳ ${request.labels?.[idx] ?? k}`] : [];
        });
        return `${name}: ${parts.join(' · ')}`;
      }
      const id = Object.values(rolls).find((x) => x > 0);
      const r = id ? store.getRoll(id) : null;
      if (!r) return `⏳ ${name}`;
      const picked = keys.length > 1 ? `${r.label} ` : '';
      return `${icon(r)} ${name} — ${picked}${result(r)}`;
    });
    const dcs = keys.map((k, idx) => request.dcs?.[idx] ?? request.dc);
    // "DC 15", "AC 18", "Difficulty 14" (Daggerheart), "Difficulty: Hard" (Draw Steel).
    const setText = (d, idx) => {
      if (typeof d === 'string') return `Difficulty: ${d[0].toUpperCase()}${d.slice(1)}`;
      const m = request.measures?.[idx];
      return `${m === 'AC' || m === 'Difficulty' ? m : 'DC'} ${d}`;
    };
    const dcText = keys.length === 1 || dcs.every((d) => d === dcs[0])
      ? (dcs[0] !== null && dcs[0] !== undefined ? setText(dcs[0], 0) : null)
      : dcs.map((d, idx) => (d !== null && d !== undefined ? `${request.labels?.[idx] ?? keys[idx]} ${setText(d, idx)}` : null)).filter(Boolean).join(', ') || null;
    return {
      embeds: [
        {
          title: `🎲 Group check: ${request.label}`,
          description: lines.join('\n'),
          color: 0x5865f2,
          footer: { text: [snap?.worldTitle, dcText].filter(Boolean).join(' · ') },
        },
      ],
      components: [],
    };
  }

  async function sendGroupSummary(request) {
    const payload = groupSummaryPayload(request);
    const gmDms = [];
    const inChannel = request.secret && secretInChannel(request.worldId);
    for (const userId of gmsOf(request.worldId)) {
      try {
        gmDms.push(await sendToGm(`request:${request.id}`, userId, payload, inChannel ? cards.requestDoor(request.id, userId) : null));
      } catch (err) {
        log.warn?.(`[squire] group summary DM failed: ${err.message}`);
      }
    }
    return store.updateRequest(request.id, { gmDms });
  }

  async function refreshGroupSummary(request) {
    const moved = await refreshAll(`request:${request.id}`, request.gmDms, groupSummaryPayload(request));
    if (moved) await store.updateRequest(request.id, { gmDms: moved });
  }

  const keysOf = (request) => (request.keys?.length ? request.keys : [request.key]);
  /** Which of a request's rolls were rolled ({index: rollId}); older requests kept one id in `legacy`. */
  const rollsOf = (holder, legacy) => holder.rolls ?? (holder[legacy] ? { 0: holder[legacy] } : {});
  const pickOneOf = (request) => keysOf(request).length === 1 || !!request.pickOne;

  /** Done with a request: one roll (pick one), or every roll the character has. */
  function doneRolling(request, rolls, actor) {
    if (!Object.keys(rolls).length) return false;
    if (pickOneOf(request)) return true;
    return keysOf(request).every((k, idx) => rolls[idx] || !findRollable(actor, k));
  }

  /** "Roll X" buttons for a request: one per roll (`dr:req:<id>:<index>`), or the single `dr:req:<id>`. */
  function requestButtons(id, labels) {
    if (labels.length === 1) return [row(button(`dr:req:${id}`, `Roll ${labels[0]}`, 3, '🎲'))];
    return [row(...labels.map((l, idx) => button(`dr:req:${id}:${idx}`, `Roll ${l}`.slice(0, 80), 3, '🎲')))];
  }

  const rollList = (labels, pickOne) =>
    labels.length === 1 ? `**${labels[0]}**` : pickOne ? `one of **${labels.join('** or **')}**` : `**${labels.join('** and **')}**`;

  /** The roll the player picked from a request (the button's index), checked against their character. */
  function pickedRollable(request, actor, index) {
    const keys = keysOf(request);
    if (keys.length === 1) return findRollable(actor, keys[0]) ?? fail('unknown-pc');
    const key = keys[Number(index)];
    if (index === undefined || !key) throw new UserError('Pick one of the rolls.');
    const rollable = findRollable(actor, key);
    if (!rollable || rollable.rule === 'info') throw new UserError(`${actor.name} doesn't have that roll. Pick another.`);
    return rollable;
  }

  /**
   * Store and post a request. `post(payload)` posts the public message and returns it. Everyone: every
   * linked PC that has (one of) the roll(s) is pinged, and the GMs get a summary DM.
   */
  async function sendRequest(i, worldId, spec, post) {
    const keys = spec.slots.map((sl) => sl.key);
    const base = {
      worldId,
      gmDiscordId: i.user.id,
      key: keys[0],
      keys,
      pickOne: spec.pickOne,
      dc: spec.dc ?? null,
      dcs: spec.slots.map((sl) => sl.dc ?? null),
      measures: spec.slots.map((sl) => sl.measure ?? null),
      modifiers: spec.slots.map((sl) => sl.modifier ?? 0),
      targetTokenId: spec.targetTokenId ?? null,
      secret: !!spec.secret,
      guildId: i.guildId,
      channelId: i.channelId,
    };
    // "Athletics (−2)"
    const withModifiers = (labels, shown = () => true) => labels.map((l, idx) => (base.modifiers[idx] && shown(keys[idx]) ? `${l} (${penalty(base.modifiers[idx])})` : l));
    // A secret roll's card doesn't show the player the modifier, so neither does its request.
    const told = (labels) => withModifiers(labels, (k) => !base.secret && !secretCheck(k));
    if (spec.everyone) {
      const actors = (snapshotOf(worldId)?.actors ?? []).filter(
        (a) => a.ownerDiscordId && (!spec.onlyIds || spec.onlyIds.includes(a.ownerDiscordId)) && keys.some((k) => findRollable(a, k)),
      );
      if (!actors.length) throw new UserError(keys.length > 1 ? 'Nobody in this campaign has any of those rolls.' : 'Nobody in this campaign has that roll.');
      const labels = keys.map((k) => actors.map((a) => findRollable(a, k)).find(Boolean)?.label ?? k);
      const request = await store.addRequest({
        ...base,
        group: true,
        members: actors.map((a) => ({ discordId: a.ownerDiscordId, actorId: a.actorId, rolls: {} })),
        labels,
        label: withModifiers(labels).join(spec.pickOne ? ' or ' : ' and '),
      });
      const msg = await post({
        content: `🎲 ${actors.map((a) => `<@${a.ownerDiscordId}>`).join(' ')} — everyone roll ${rollList(told(labels), spec.pickOne)}`,
        components: requestButtons(request.id, labels),
        allowedMentions: { users: actors.map((a) => a.ownerDiscordId) },
      });
      cards.noteRequest(request.id, i);
      await store.updateRequest(request.id, { messageId: msg?.id });
      await sendGroupSummary(store.getRequest(request.id));
      return;
    }
    if (!spec.playerId) throw new UserError('Pick a player, or use everyone:True for the whole party.');
    const res = resolveActor(snapshotOf(worldId), spec.playerId);
    if (res.error === 'not-linked') throw new UserError(`<@${spec.playerId}> isn't linked to a character in this campaign.`);
    if (res.error) fail(res.error, i);
    const rollables = keys.map((k) => findRollable(res.actor, k));
    if (rollables.some((r) => !r || r.rule === 'info')) throw new UserError(`${res.actor.name} doesn't have ${rollables.length > 1 ? 'all of those rolls' : 'that roll'}.`);
    const labels = rollables.map((r) => r.label);
    const request = await store.addRequest({ ...base, targetDiscordId: spec.playerId, actorId: res.actor.actorId, labels, rolls: {} });
    const msg = await post({
      content: `🎲 <@${spec.playerId}>, roll ${rollList(told(labels), spec.pickOne)}`,
      components: requestButtons(request.id, labels),
      allowedMentions: { users: [spec.playerId] },
    });
    cards.noteRequest(request.id, i);
    await store.updateRequest(request.id, { messageId: msg?.id });
  }

  // ---- The /request form ----

  const drafts = new Map(); // id -> draft (in memory: a form outlives no restart)
  let nextDraftId = 1;

  function draftFor(i, id) {
    const draft = drafts.get(id);
    if (!draft) throw new UserError('This form expired. Run /request again.');
    if (!isGm(i.user.id, draft.worldId)) fail('not-gm');
    return draft;
  }

  /** The form's lists: linked PCs, the picked player's rolls (or everyone's), the scene's creatures. */
  function formData(draft) {
    const snap = snapshotOf(draft.worldId);
    const linked = (snap?.actors ?? []).filter((a) => a.ownerDiscordId);
    const pool = isFiltered(draft) ? linked.filter((a) => draft.here.includes(a.ownerDiscordId)) : linked;
    const usable = (a) => rollablesOf(a).filter((r) => r.rule !== 'info' && String(r.key).length <= 100);
    let rollables = [];
    if (draft.playerId === '*') {
      const seen = new Map();
      for (const a of pool) for (const r of usable(a)) if (!seen.has(r.key)) seen.set(r.key, r);
      rollables = [...seen.values()];
    } else if (draft.playerId) {
      const actor = linked.find((a) => a.ownerDiscordId === draft.playerId);
      rollables = actor ? usable(actor) : [];
    }
    return { players: linked.map((a) => ({ discordId: a.ownerDiscordId, name: a.name })), rollables, targets: snap?.targets ?? [] };
  }

  const renderForm = (draft) => formPayload(draft, formData(draft));

  /**
   * Discord ids of the linked players in this thread/channel: who rolled here, plus a thread's members
   * (or, in a channel, who can see it). Lookups Discord refuses are skipped.
   */
  async function playersHere(i, worldId) {
    const linked = (snapshotOf(worldId)?.actors ?? []).filter((a) => a.ownerDiscordId);
    const here = new Set();
    const rolledHere = new Set(store.rollsFor(worldId).filter((r) => r.channelId === i.channelId && r.actorId).map((r) => r.actorId));
    for (const a of linked) if (rolledHere.has(a.actorId)) here.add(a.ownerDiscordId);
    const ch = i.channel;
    // Discord drops a reply that comes after 3 s, so slow lookups are cut off: whoever answered in time counts.
    let timer;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(resolve, memberLookupMs);
    });
    const lookups = Promise.all(
      linked.map(async (a) => {
        try {
          if (ch?.isThread?.()) {
            if (await ch.members.fetch({ member: a.ownerDiscordId })) here.add(a.ownerDiscordId);
          } else if (ch?.permissionsFor && i.guild?.members) {
            const member = await i.guild.members.fetch(a.ownerDiscordId);
            if (ch.permissionsFor(member)?.has?.('ViewChannel')) here.add(a.ownerDiscordId);
          }
        } catch {
          // not a member of the thread, or Discord won't say: leave it to the roll history
        }
      }),
    );
    await Promise.race([lookups, deadline]);
    clearTimeout(timer);
    const ids = linked.map((a) => a.ownerDiscordId).filter((id) => here.has(id));
    return ids.length < linked.length ? ids : null; // everyone is here: no need to filter
  }

  async function openRequestForm(i, worldId) {
    const here = await playersHere(i, worldId);
    const draft = newDraft({ id: nextDraftId++, worldId, gmId: i.user.id, here });
    // Only one player listed: nothing to choose, so they're picked already (the GM can still change it).
    const shown = playersShown(draft, formData(draft).players);
    if (shown.length === 1) draft.playerId = shown[0].discordId;
    pickOnlyRoll(draft, { opened: true });
    drafts.set(draft.id, draft);
    if (drafts.size > 50) drafts.delete(drafts.keys().next().value);
    await i.reply({ ...renderForm(draft), flags: EPHEMERAL });
  }

  /** Set the form's rolls, remembering each one's label, category and what the GM sets for it. */
  function setRolls(draft, rollables, keys) {
    for (const k of keys) {
      const r = rollables.find((x) => x.key === k);
      draft.labels[k] ??= r?.label ?? k;
      (draft.groups ??= {})[k] ??= r?.group;
      draft.measures ??= {};
      if (!(k in draft.measures)) draft.measures[k] = measureOf(r);
    }
    draft.keys = keys;
  }

  /**
   * The category shown has one roll: nothing to choose, so it's picked (unless the request is full).
   * `opened`: the GM didn't choose this category, the form opened on it. That pick is only a
   * suggestion (draft.suggested): it goes away when they choose another category.
   */
  function pickOnlyRoll(draft, { opened = false } = {}) {
    const { rollables } = formData(draft);
    const { inGroup } = shownRolls(draft, rollables);
    if (inGroup.length !== 1 || (opened && draft.keys.length)) return;
    const [{ key }] = inGroup;
    if (draft.keys.includes(key)) return;
    const { keys, error } = pickRolls(draft, rollables, [key]);
    if (error) return;
    setRolls(draft, rollables, keys);
    if (opened) draft.suggested = key;
  }

  /** Take back a roll the form picked by itself when it opened. */
  function dropSuggested(draft) {
    draft.keys = draft.keys.filter((k) => k !== draft.suggested);
    draft.suggested = null;
  }

  async function onFormSelect(i, id, field) {
    const draft = draftFor(i, id);
    const value = i.values?.[0];
    if (field === 'player' && (value === '+all' || value === '+here')) {
      draft.showAll = value === '+all';
    } else if (field === 'player') {
      draft.playerId = value ?? null;
      dropSuggested(draft);
      // Keep only the rolls this player has.
      const { rollables } = formData(draft);
      draft.keys = draft.keys.filter((k) => rollables.some((r) => r.key === k));
      pickOnlyRoll(draft, { opened: true });
    } else if (field === 'group') {
      dropSuggested(draft);
      draft.group = value;
      pickOnlyRoll(draft);
    } else if (field === 'rolls') {
      const { rollables } = formData(draft);
      const { keys, error } = pickRolls(draft, rollables, i.values ?? []);
      if (error) throw new UserError(error);
      setRolls(draft, rollables, keys);
      draft.suggested = null;
    } else if (field === 'target') {
      draft.targetTokenId = value && value !== '-' ? value : null;
    }
    await i.update(renderForm(draft));
  }

  async function onFormButton(i, id, field) {
    const draft = draftFor(i, id);
    if (field === 'mods') {
      if (!draft.keys.length) throw new UserError('Pick a roll first.');
      await i.showModal(modifierModal(draft, (k) => draft.labels[k] ?? k));
      return;
    }
    if (field === 'dcs') {
      if (!draft.keys.length) throw new UserError('Pick a roll first.');
      if (!openKeys(draft, (k) => draft.groups?.[k]).length) throw new UserError('Nothing to set for these rolls: the target sets their AC/DC, or they have none.');
      await i.showModal(dcModal(draft, (k) => draft.labels[k] ?? k, (k) => draft.groups?.[k]));
      return;
    }
    if (field === 'pickone' || field === 'secret') {
      const prop = field === 'pickone' ? 'pickOne' : 'secret';
      draft[prop] = !draft[prop];
      await i.update(renderForm(draft));
      return;
    }
    if (field !== 'send') return;
    if (!draft.playerId || !draft.keys.length) throw new UserError('Pick a player and at least one roll.');
    if (draft.targetTokenId && !sceneTarget(draft.worldId, draft.targetTokenId)) throw new UserError("That creature isn't on the synced scene any more. Pick another target.");
    const spec = {
      everyone: draft.playerId === '*',
      playerId: draft.playerId === '*' ? null : draft.playerId,
      onlyIds: draft.playerId === '*' && isFiltered(draft) ? draft.here : null,
      // Rolls the target covers use its AC/DC, not one typed earlier.
      slots: draft.keys.map((k) => ({ key: k, measure: draft.measures?.[k] ?? null, dc: coveredByTarget(draft, (x) => draft.groups?.[x])(k) ? null : draft.dcs[k] ?? null, modifier: draft.modifiers[k] ?? 0 })),
      dc: null,
      pickOne: draft.pickOne && draft.keys.length > 1,
      secret: draft.secret,
      targetTokenId: draft.targetTokenId,
    };
    const here = secretInChannel(draft.worldId) && (draft.secret || draft.keys.some(secretCheck));
    await sendRequest(i, draft.worldId, spec, async (payload) => {
      await i.update({ content: `✅ Request sent.${here ? ' Secret results show up here for 15 minutes, and by DM after that.' : ''}`, components: [] });
      return i.followUp(payload);
    });
    drafts.delete(id);
  }

  async function onFormModal(i, id) {
    const draft = draftFor(i, id);
    const kindOf = (k) => draft.groups?.[k];
    const { dcs, error } = readDcs(draft, (n) => i.fields.getTextInputValue(n), kindOf);
    if (error) throw new UserError(error);
    // Keep DCs typed for rolls the target covers now (they come back if the target is cleared).
    draft.dcs = { ...Object.fromEntries(Object.entries(draft.dcs).filter(([k]) => coveredByTarget(draft, kindOf)(k))), ...dcs };
    if (draft.suggested in dcs) draft.suggested = null; // the GM set its DC: they want it
    await i.update(renderForm(draft));
  }

  async function onModifierModal(i, id) {
    const draft = draftFor(i, id);
    const { modifiers, error } = readModifiers(draft, (n) => i.fields.getTextInputValue(n));
    if (error) throw new UserError(error);
    draft.modifiers = modifiers;
    if (draft.suggested in modifiers) draft.suggested = null; // the GM set its modifier: they want it
    await i.update(renderForm(draft));
  }

  /** A member presses the group request button: roll for their PC, update the summary. */
  async function rollGroupMember(i, request, index) {
    const member = request.members.find((m) => m.discordId === i.user.id);
    if (!member) throw new UserError(isGm(i.user.id, request.worldId) ? 'Each player rolls their own in a group check.' : "You're not part of this group check.");
    const actor = actorById(request.worldId, member.actorId);
    if (!actor) fail('unknown-pc');
    const rolls = rollsOf(member, 'rollId');
    const idx = keysOf(request).length === 1 ? 0 : Number(index);
    if (pickOneOf(request) && Object.keys(rolls).length) throw new UserError('You already rolled this one.');
    if (rolls[idx]) throw new UserError('You already rolled that one.');
    const rollable = pickedRollable(request, actor, index);
    member.rolls = { ...rolls, [idx]: -1 }; // claim
    delete member.rollId;
    await store.updateRequest(request.id, { members: request.members });
    let partial = requestPartial(request, rollable, idx, actor);
    const secret = !!request.secret || secretAction(rollable);
    let roll;
    try {
      roll = await postRoll(i, { ...partial, requestId: request.id }, { worldId: request.worldId, actorId: actor.actorId, secret, dmGms: !!rollable.skillAction, components: heroButton(request.worldId, actor, partial, secret) });
    } catch (err) {
      delete member.rolls[idx];
      await store.updateRequest(request.id, { members: request.members });
      throw err;
    }
    member.rolls[idx] = roll.id;
    const updated = await store.updateRequest(request.id, { members: request.members });
    await refreshGroupSummary(updated);
    const allDone = updated.members.every((m) => {
      const r = rollsOf(m, 'rollId');
      return doneRolling(updated, r, actorById(updated.worldId, m.actorId)) && Object.values(r).every((x) => x > 0);
    });
    if (allDone) {
      try {
        await i.message?.edit({ components: [] });
      } catch (err) {
        log.warn?.('[squire] could not remove group request button', err?.message);
      }
    }
  }

  /**
   * "Who's in the area?" menu under a spell-save card: the scene's creatures (or the PCs, when a
   * creature casts), with the thread/roll target pre-selected.
   */
  function areaMenu(worldId, actor, target, rollable = {}) {
    const snap = snapshotOf(worldId);
    const raw = actor.npc
      ? (snap?.actors ?? []).map((a) => ({ name: a.name, value: `pc:${a.actorId}` }))
      : (snap?.targets ?? []).map((t) => ({ name: t.name, value: t.tokenId }));
    if (!raw.length) return () => [];
    // Tell apart creatures with the same name ("Goblin", "Goblin (2)").
    const count = new Map();
    const options = raw.slice(0, 25).map((c) => {
      const n = (count.get(c.name) ?? 0) + 1;
      count.set(c.name, n);
      const picked = !target?.isPc && target?.token?.tokenId === c.value;
      return { label: `${c.name}${n > 1 ? ` (${n})` : ''}`.slice(0, 100), value: c.value, ...(picked ? { default: true } : {}) };
    });
    // Grapple/shove: one creature.
    const placeholder = rollable.single ? `Who? (${String(rollable.label).replace(/ \(DC \d+\)$/, '')})` : "Who's in the area?";
    return (id) => [row({ type: 3, custom_id: `dr:area:${id}`, placeholder, min_values: 1, max_values: rollable.single ? 1 : options.length, options })];
  }

  /** The caster picked the creatures: roll each one's save against the spell DC (results go to the GM). */
  async function rollSaves(i, id) {
    const roll = store.getRoll(id);
    if (!roll?.save) throw new UserError('That spell roll no longer exists.');
    const caster = actorById(roll.worldId, roll.actorId);
    if (roll.discordId !== i.user.id && caster?.ownerDiscordId !== i.user.id && !isGm(i.user.id, roll.worldId)) {
      throw new UserError('Only the caster (or a GM) can pick the creatures.');
    }
    if (roll.saves) throw new UserError('Saves were already rolled for this spell.');
    const snap = snapshotOf(roll.worldId);
    const { dc } = roll.save;
    // Grapple/shove: the creature saves with whichever of its stats is better.
    const stats = roll.save.stats?.length ? roll.save.stats : [roll.save.stat];
    const statLabel = stats.map((s) => s[0].toUpperCase() + s.slice(1)).join(' or ');
    const bestSave = (who) =>
      stats
        .map((s) => findRollable(who, `save:${s}`))
        .filter(Boolean)
        .reduce((best, r) => (!best || (Number(r.mod) || 0) > (Number(best.mod) || 0) ? r : best), null);
    const names = new Map();
    for (const opt of i.message?.components?.[0]?.components?.[0]?.options ?? []) names.set(opt.value, opt.label);
    const saves = (i.values ?? []).map((value) => {
      let who;
      let entry;
      if (value.startsWith('pc:')) {
        who = snap?.actors?.find((a) => a.actorId === value.slice(3));
        entry = { actorId: who?.actorId };
      } else {
        who = snap?.targets?.find((t) => t.tokenId === value);
        entry = { tokenId: value, sceneId: who?.sceneId ?? null };
      }
      entry.name = names.get(value) ?? who?.name ?? value;
      if (!who) return { ...entry, error: 'no longer on the synced scene' };
      const saveRoll = bestSave(who);
      if (!saveRoll) return { ...entry, error: `no ${statLabel} save synced` };
      if (stats.length > 1) entry.stat = saveRoll.key.slice(5);
      const auto = autoMode(saveRoll, who);
      const p = attempt(() => rollRollable(saveRoll, { mode: auto?.mode ?? undefined, rng }));
      const { degree, outcome } = judge(p, dc);
      const multiplier = roll.total > 0 ? saveMultiplier(roll.save, degree) : null;
      const conditions = roll.outcomes ? roll.outcomes[degree]?.conditions ?? [] : undefined;
      return {
        ...entry,
        total: p.total,
        natural: p.natural,
        ...(p.mode ? { mode: p.mode, modeReason: auto.reason } : {}),
        degree,
        outcome,
        multiplier,
        damage: multiplier === null ? null : Math.floor(roll.total * multiplier),
        ...(conditions ? { conditions } : {}),
      };
    });
    const n = saves.length;
    const publicResult = `Saves rolled for ${n} creature${n === 1 ? '' : 's'} — the GM has the results`;
    const updated = await store.updateRoll(id, { saves, publicResult });
    if (roll.secret) await i.update({ content: `${SECRET_TEXT} ${publicResult}.`, components: [] });
    else await i.update({ embeds: [publicRollEmbed(updated, caster, snapshotAgeDays(snap), { userName: updated.userName })], components: [] });
    await refreshGmDms(updated);
  }

  /** Marks a roll as able to roll damage, so the GM DM can offer Damage/Critical after a hit. */
  const withDamageFlags = (partial, rollable) => ({
    ...partial,
    hasDamage: !!rollable.damage?.normal,
    hasCritical: !!rollable.damage?.critical,
    ...(rollable.skillAction ? { skillAction: rollable.skillAction } : {}),
  });


  function inAllowedChannel(i) {
    if (!allowedChannels) return true;
    return allowedChannels.has(i.channelId) || (i.channel?.parentId && allowedChannels.has(i.channel.parentId));
  }

  /** Post a message in a campaign channel (kingdom event pings). */
  async function postMessage(channelId, payload) {
    try {
      const channel = await client.channels.fetch(channelId);
      return await channel.send(payload);
    } catch (err) {
      if (err?.code === 50001 || err?.code === 50013) throw new UserError("I can't post in that channel — check the bot's channel permissions (see the bot README).");
      throw err;
    }
  }

  const mapUi = createMapHandlers({ store, maps, isGm, worldFor, snapshotOf, resolveActor, UserError, ephemeral: EPHEMERAL, client, log });
  const kingdom = createKingdomHandlers({ store, rng, isGm, worldFor, snapshotOf, resolveActor, postRoll, refreshGmDms, postMessage, fail, UserError, ephemeral: EPHEMERAL, client, log });


  // --- Command forms (/roll, /kingdom; pop-ups for /r, /target, /hero) ---

  /** Option values from a form, read the way a slash command's options are. */
  const optionsOf = (values) => ({
    getString: (n) => (values[n] === undefined || values[n] === null ? null : String(values[n])),
    getInteger: (n) => (values[n] === undefined || values[n] === null ? null : Number(values[n])),
    getBoolean: (n) => (values[n] === undefined || values[n] === null ? null : !!values[n]),
    getUser: (n) => (values[n] ? { id: String(values[n]) } : null),
    getSubcommand: () => values.__sub ?? null,
    getFocused: () => null,
  });

  /**
   * The interaction, seen as the command with these option values. `done`: the form was a message, so
   * its text becomes `done` and the command's reply is posted as a new message.
   */
  function asCommand(i, commandName, values, { done = null } = {}) {
    const w = Object.create(i);
    w.commandName = commandName;
    w.options = optionsOf(values);
    let closed = false;
    let last = null;
    const close = async () => {
      if (closed || !done) return;
      closed = true;
      await i.update({ content: done, components: [] });
    };
    w.reply = async (payload) => {
      if (!done) return i.reply(payload);
      await close();
      last = await i.followUp(payload);
      return last;
    };
    w.fetchReply = async () => (done ? last : i.fetchReply());
    w.followUp = (payload) => i.followUp(payload);
    w.deferReply = async (payload) => (done ? close() : i.deferReply(payload));
    w.editReply = (payload) => (done ? i.followUp(payload) : i.editReply(payload));
    w.update = (payload) => i.update(payload);
    w.showModal = (modal) => i.showModal(modal);
    return w;
  }

  const forms = new Map();
  let nextFormId = 1;
  function addForm(draft) {
    forms.set(draft.id, draft);
    if (forms.size > 100) forms.delete(forms.keys().next().value);
    return draft;
  }
  function formFor(i, id) {
    const draft = forms.get(id);
    if (!draft) throw new UserError('This form expired. Run the command again.');
    if (draft.userId !== i.user.id) throw new UserError('This form belongs to someone else.');
    return draft;
  }

  /** Who rolls in the /roll form: the roller's own PC ("me"), a PC ("pc:<id>") or a creature ("npc:<token>"). */
  function formActor(draft) {
    const [kind, ref] = String(draft.actor ?? 'me').split(/:(.*)/);
    if (kind === 'pc') return actorById(draft.worldId, ref);
    if (kind === 'npc') return creatureActor(draft.worldId, ref);
    return resolveActor(snapshotOf(draft.worldId), draft.userId).actor ?? null;
  }

  /** Keys of this user's last rolls with this character (newest first, no repeats). */
  function recentKeys(draft, actor) {
    const keys = [];
    const rolls = store.rollsFor(draft.worldId);
    for (let n = rolls.length - 1; n >= 0 && keys.length < 25; n--) {
      const roll = rolls[n];
      if (roll.discordId === draft.userId && roll.actorId === actor.actorId && roll.key && !keys.includes(roll.key)) keys.push(roll.key);
    }
    return keys;
  }

  function rollFormData(draft) {
    const snap = snapshotOf(draft.worldId);
    const actors = [];
    if (draft.gm) {
      const own = resolveActor(snap, draft.userId).actor;
      if (own) actors.push({ value: 'me', label: `${own.name} (yours)` });
      for (const a of snap?.actors ?? []) if (a.actorId !== own?.actorId) actors.push({ value: `pc:${a.actorId}`, label: a.name });
      for (const t of snap?.targets ?? []) actors.push({ value: `npc:${t.tokenId}`, label: `${t.name} (creature)` });
    }
    const actor = draft.actor || !draft.gm ? formActor(draft) : null;
    const rollables = actor ? rollablesOf(actor) : [];
    const r = rollables.find((x) => x.key === draft.key);
    let targets = [];
    if (targetable(r)) {
      const pcs = (snap?.actors ?? []).map((a) => ({ value: `pc:${a.actorId}`, label: a.name }));
      const creatures = (snap?.targets ?? []).map((t) => ({ value: t.tokenId, label: `${t.name}${t.offGuard ? ' (off-guard)' : ''}` }));
      targets = actor?.npc ? pcs : r.rule === 'damage' ? [...pcs, ...creatures] : creatures;
    }
    let targetToken = null;
    if (draft.target?.startsWith('pc:')) targetToken = (snap?.actors ?? []).find((a) => a.actorId === draft.target.slice(3)) ?? null;
    else if (draft.target) targetToken = (snap?.targets ?? []).find((t) => t.tokenId === draft.target) ?? null;
    const auto = r ? autoMode(r, actor, targetToken) : null;
    return { actorName: actor?.name ?? null, actors, rollables, targets, recent: actor ? recentKeys(draft, actor) : [], auto };
  }

  /** The /roll form's category has one roll: it's picked. draft.autoKey marks it as the form's pick, not the user's. */
  function pickOnlyRollChoice(draft) {
    const { inGroup } = shownRollChoices(draft, rollFormData(draft));
    if (inGroup.length !== 1 || inGroup[0].key === draft.key) return;
    pickRollKey(draft, inGroup[0].key);
    draft.autoKey = draft.key;
  }

  function pickRollKey(draft, key) {
    Object.assign(draft, { key, autoKey: null, mode: null, modePicked: false, variant: 0, target: null });
  }

  async function openRollForm(i) {
    const worldId = worldFor(i);
    const gm = isGm(i.user.id, worldId);
    if (!gm) actorFor(i, worldId, { allowPc: false }); // not linked: say so now
    const draft = addForm(newRollDraft({ id: nextFormId++, userId: i.user.id, worldId, gm, actor: gm ? null : 'me' }));
    pickOnlyRollChoice(draft);
    await i.reply({ ...rollFormPayload(draft, rollFormData(draft)), flags: EPHEMERAL });
  }

  async function openKingdomForm(i) {
    const worldId = worldFor(i);
    const draft = addForm(newKingdomDraft({ id: nextFormId++, userId: i.user.id, worldId, gm: isGm(i.user.id, worldId) }));
    await i.reply({ ...renderCommandForm(draft), flags: EPHEMERAL });
  }

  function renderCommandForm(draft) {
    if (draft.type === 'roll') return rollFormPayload(draft, rollFormData(draft));
    const data = kingdom.formData(draft.worldId, draft);
    return draft.view === 'hub' ? kingdomHubPayload(draft, data) : kingdomCheckPayload(draft, data);
  }

  async function onCommandFormSelect(i, id, field) {
    const draft = formFor(i, id);
    const values = i.values ?? [];
    const value = values[0] ?? null;
    if (draft.type === 'roll') {
      if (field === 'actor' || field === 'creature') {
        draft.actor = value;
        Object.assign(draft, { group: null, key: null, mode: null, modePicked: false, variant: 0, target: null, secret: String(value).startsWith('npc:') });
        pickOnlyRollChoice(draft);
      } else if (field === 'group') {
        // A roll the form picked goes away with its category; one the user picked stays.
        if (draft.autoKey && draft.autoKey === draft.key) pickRollKey(draft, null);
        draft.group = value;
        pickOnlyRollChoice(draft);
      } else if (field === 'key') {
        pickRollKey(draft, value);
      } else if (field === 'opts') {
        const mode = values.filter((v) => v.startsWith('mode:'));
        const variant = values.filter((v) => v.startsWith('variant:'));
        if (mode.length > 1 || variant.length > 1) throw new UserError('Pick one mode and one variant at most.');
        draft.mode = mode[0]?.slice(5) ?? null;
        draft.modePicked = true;
        draft.variant = Number(variant[0]?.slice(8)) || 0;
      } else if (field === 'target') {
        draft.target = value && value !== '-' ? value : null;
      }
    } else if (field === 'phase') {
      draft.phase = value;
    } else if (field === 'activity') {
      Object.assign(draft, { activity: value, skill: null, group: null });
    } else if (field === 'event') {
      Object.assign(draft, { event: value, skill: null });
    } else if (field === 'skill' || field === 'group') {
      draft[field] = value;
    }
    await i.update(renderCommandForm(draft));
  }

  async function onCommandFormButton(i, id, field, extra) {
    const draft = formFor(i, id);
    if (field === 'cancel') {
      forms.delete(id);
      await i.update({ content: 'Cancelled.', components: [] });
      return;
    }
    if (field === 'secret') {
      draft.secret = !draft.secret;
      await i.update(renderCommandForm(draft));
      return;
    }
    if (field === 'more') {
      await i.showModal(draft.type === 'roll' ? rollMoreModal(draft) : kingdomMoreModal(draft, kingdom.formData(draft.worldId, draft).leaders));
      return;
    }
    if (draft.type === 'roll') {
      if (field === 'actor') {
        if (!draft.gm) return;
        draft.actor = null;
        await i.update(renderCommandForm(draft));
        return;
      }
      if (field !== 'go') return;
      if (!draft.key) throw new UserError('Pick a roll first.');
      await commandHandlers.roll(asCommand(i, 'roll', rollValues(draft), { done: '🎲 Rolled.' }));
      forms.delete(id);
      return;
    }
    // /kingdom
    if (field === 'back') {
      Object.assign(draft, { view: 'hub', activity: null, skill: null, group: null, event: null });
      await i.update(renderCommandForm(draft));
      return;
    }
    if (field === 'view') {
      Object.assign(draft, { view: extra === 'eventroll' ? 'eventroll' : 'roll', activity: null, skill: null, group: null, event: null });
      await i.update(renderCommandForm(draft));
      return;
    }
    if (field === 'sub') {
      if (!['status', 'turn', 'collect', 'upkeep', 'event', 'endturn'].includes(extra)) return;
      await commandHandlers.kingdom(asCommand(i, 'kingdom', { __sub: extra }, { done: '👑 Done.' }));
      forms.delete(id);
      return;
    }
    if (field !== 'go') return;
    if (!draft.skill) throw new UserError('Pick a skill first.');
    await commandHandlers.kingdom(asCommand(i, 'kingdom', kingdomValues(draft), { done: '🎲 Rolled.' }));
    forms.delete(id);
  }

  /** A form's "Modifier…" pop-up was sent. */
  async function onCommandFormModal(i, id) {
    const draft = formFor(i, id);
    const modifier = readModifier(modalValue(i, 'modifier'));
    if (modifier === null) throw new UserError('Modifier must be a number from -20 to 20 (or empty).');
    draft.modifier = modifier;
    if (draft.type === 'roll') {
      if (draft.gm) {
        const raw = String(modalValue(i, 'dc') ?? '').trim();
        if (raw && !/^\d{1,2}$/.test(raw)) throw new UserError('DC must be a number from 0 to 99 (or empty).');
        draft.dc = raw ? Number(raw) : null;
      }
      draft.initiative = modalValue(i, 'initiative') === 'yes';
    } else {
      const leader = modalValue(i, 'leader');
      draft.leader = leader && leader !== '-' ? leader : null;
    }
    await i.update(renderCommandForm(draft));
  }

  // --- /search: compendium entries the GM uploaded from Foundry ---

  function searchableEntries(i) {
    const entries = search?.entries(worldFor(i)) ?? [];
    if (!entries.length) throw new UserError(NO_SEARCH);
    return entries;
  }

  function searchEntry(i, id) {
    const entry = search?.get(worldFor(i), id) ?? null;
    if (!entry) throw new UserError(SEARCH_GONE);
    return entry;
  }

  async function onSearchModal(i) {
    const query = String(modalValue(i, 'query') ?? '').trim();
    const matches = searchEntries(searchableEntries(i), query);
    if (!matches.length) throw new UserError(`Nothing matches **${query.slice(0, 100)}**. Try fewer or different words.`);
    await i.reply({ ...resultsPayload(query, matches, matches.length === 1 ? matches[0] : null), flags: EPHEMERAL });
  }

  async function onSearchPick(i) {
    const query = String(i.customId).slice(SEARCH_MENU.length);
    const picked = searchEntry(i, i.values?.[0]);
    await i.update(resultsPayload(query, searchEntries(searchableEntries(i), query), picked));
  }

  async function onSearchShare(i) {
    const entry = searchEntry(i, String(i.customId).slice(SHARE_BUTTON.length));
    await i.reply({ embeds: [{ ...entryEmbed(entry), author: { name: `Shared by ${userName(i)}` } }], allowedMentions: { parse: [] } });
  }

  /** /r, /target and /hero pop-ups were sent: run the command with their answers. */
  async function onCommandPopup(i, action) {
    if (action === 'fdice') {
      const formula = String(modalValue(i, 'formula') ?? '').trim();
      if (!formula) throw new UserError('Type a dice formula, e.g. 2d6+3.');
      return commandHandlers.r(asCommand(i, 'r', { formula, secret: modalValue(i, 'secret') === 'yes' }));
    }
    if (action === 'ftarget') {
      return commandHandlers.target(asCommand(i, 'target', { target: modalValue(i, 'target') ?? 'clear', offguard: modalValue(i, 'offguard') === 'yes' }));
    }
    if (action === 'fhero') {
      const player = modalValue(i, 'player');
      if (!player) throw new UserError('Pick a character.');
      return commandHandlers.hero(asCommand(i, 'hero', { player, amount: Number(modalValue(i, 'amount') ?? 1) || 1 }));
    }
  }

  const commandHandlers = {
    /** /kingdom with no subcommand opens the kingdom menu. */
    kingdom: (i) => (i.options.getSubcommand?.(false) ? kingdom.command(i) : openKingdomForm(i)),

    /** /roll has no options: it opens the roll form, whose Roll button runs this with its picks. */
    async roll(i) {
      if (!i.options.getString('what')) return openRollForm(i);
      const worldId = worldFor(i);
      const { pc, key } = splitWhat(i.options.getString('what'));
      const npcId = i.options.getString('npc');
      const gmDc = i.options.getInteger('dc');
      if ((npcId || (gmDc !== null && gmDc !== undefined)) && !isGm(i.user.id, worldId)) fail('not-gm');
      let actor;
      if (npcId) {
        actor = creatureActor(worldId, npcId);
        if (!actor) throw new UserError("That creature isn't on the synced scene. Pick one from the list.");
      } else {
        actor = actorFor(i, worldId, { pc });
      }
      const rollable = rollableFor(i, actor, key);
      if (rollable.rule === 'info') {
        await i.reply({ embeds: [{ author: { name: actor.name }, title: `ℹ️ ${rollable.label}`, description: `## ${rollable.mod}`, color: 0x5865f2 }] });
        return;
      }
      const target = targetFor(i, worldId);
      // No mode picked: the one conditions give (5e), if any. "none" is a picked normal roll.
      const modeOpt = i.options.getString('mode');
      const auto = modeOpt ? null : autoMode(rollable, actor, target?.token);
      const mode = auto ? auto.mode ?? undefined : ['', 'none'].includes(modeOpt) ? undefined : modeOpt ?? undefined;
      let partial = attempt(() =>
        rollRollable(rollable, {
          mode,
          variant: Number(i.options.getString('variant')) || 0,
          modifier: i.options.getInteger('modifier') ?? 0,
          rng,
        }),
      );
      if (auto) partial = { ...partial, modeReason: auto.reason };
      partial = againstTarget(withDamageFlags(partial, rollable), rollable, target);
      // Healing/damage-only rolls with a target: the GM can apply them in Foundry.
      if (rollable.rule === 'damage' && target) {
        partial = {
          ...partial,
          healing: /heal/i.test(rollable.label),
          targetName: target.token.name,
          ...(target.isPc ? { targetActorId: target.token.actorId } : { targetTokenId: target.token.tokenId, targetSceneId: target.token.sceneId ?? null }),
        };
      }
      // Recovery check: judged at once against DC 10 + dying; the result is public.
      let recoveryDelta = null;
      if (rollable.recovery) {
        const result = judge(partial, rollable.dc);
        recoveryDelta = [2, 1, -1, -2][result.degree];
        const { dying, max } = rollable.recovery;
        const next = Math.max(0, Math.min(max, dying + recoveryDelta));
        partial = { ...partial, dc: rollable.dc, ...result, needs: null, publicResult: `${result.outcome} — Dying ${dying} → ${next}${next === 0 ? ' (stable)' : next >= max ? ' (dead)' : ''}` };
      }
      if (gmDc !== null && gmDc !== undefined && partial.needs === 'dc') partial = { ...partial, dc: gmDc, presetDc: true, ...judge(partial, gmDc) };
      if (actor.npc) partial = { ...partial, npc: true };
      else partial = withTargetOptions(partial, rollable, worldId);
      // Initiative: no DC to set; the total goes to Foundry's combat tracker.
      const isInitiative = rollable.key === 'initiative' || !!i.options.getBoolean('initiative');
      if (isInitiative) partial = { ...partial, needs: null, initiative: true, label: rollable.key === 'initiative' ? partial.label : `${partial.label} (Initiative)` };
      // Creature rolls stay hidden unless the GM says secret:false.
      const secretOpt = i.options.getBoolean('secret');
      const secret = (actor.npc ? secretOpt !== false : !!secretOpt) || secretAction(rollable);
      const components = rollable.rule === 'spell-save' ? areaMenu(worldId, actor, target, rollable) : heroButton(worldId, actor, partial, secret);
      let roll = await postRoll(i, partial, { worldId, actorId: actor.actorId, secret, components });
      if (isInitiative) {
        await store.addAction({
          worldId,
          type: 'initiative',
          rollId: roll.id,
          actorId: actor.npc ? null : actor.actorId,
          tokenId: actor.npc ? actor.actorId.slice(4) : null,
          total: roll.total,
        });
        roll = await store.updateRoll(roll.id, { initiativeState: 'queued' });
        await refreshGmDms(roll);
      }
      // 5e death save: Foundry marks the success/failure on the sheet.
      if (rollable.rule === 'dnd5e-death-save' && !actor.npc) {
        await store.addAction({ worldId, type: 'deathSave', rollId: roll.id, actorId: actor.actorId, total: roll.total, natural: roll.natural });
        roll = await store.updateRoll(roll.id, { deathState: 'queued' });
        await refreshGmDms(roll);
      }
      if (recoveryDelta !== null) {
        await store.addAction({ worldId, type: 'recovery', rollId: roll.id, actorId: actor.actorId, delta: recoveryDelta });
        roll = await store.updateRoll(roll.id, { recoveryState: 'queued' });
        await refreshGmDms(roll);
      }
      if (roll.targetName && rollable.rule !== 'damage') {
        const asked = await autoAskDamage(roll);
        if (asked.damageAsked) await refreshGmDms(asked);
      }
    },

    async target(i) {
      const worldId = worldFor(i);
      if (!isGm(i.user.id, worldId)) fail('not-gm');
      const value = i.options.getString('target');
      if (!value) {
        const current = store.getChannelTarget?.(i.channelId);
        await i.showModal(targetModal(snapshotOf(worldId)?.targets ?? [], current?.worldId === worldId ? current.tokenId : null));
        return;
      }
      if (value === 'clear') {
        await store.setChannelTarget(i.channelId, null);
        await i.reply({ content: '🎯 Target cleared.' });
        return;
      }
      const token = (snapshotOf(worldId)?.targets ?? []).find((t) => t.tokenId === value);
      if (!token) throw new UserError("That creature isn't on the synced scene. Open the scene in Foundry so it syncs.");
      const offGuard = !!i.options.getBoolean('offguard');
      await store.setChannelTarget(i.channelId, { worldId, tokenId: token.tokenId, offGuard });
      await i.reply({ content: `🎯 Target: **${token.name}**${offGuard || token.offGuard ? ' (off-guard)' : ''}` });
    },

    /** GM gives (or takes away) Hero Points; Foundry applies it when the world is open. */
    async hero(i) {
      const worldId = worldFor(i);
      if (!isGm(i.user.id, worldId)) fail('not-gm');
      const player = i.options.getUser('player');
      if (!player) {
        const players = (snapshotOf(worldId)?.actors ?? []).filter((a) => a.ownerDiscordId && a.heroPoints).map((a) => ({ discordId: a.ownerDiscordId, name: a.name }));
        if (!players.length) throw new UserError('No linked character here has Hero Points.');
        await i.showModal(heroModal(players));
        return;
      }
      const res = resolveActor(snapshotOf(worldId), player?.id);
      if (res.error === 'not-linked') throw new UserError(`<@${player?.id}> isn't linked to a character in this campaign.`);
      if (res.error) fail(res.error, i);
      const actor = res.actor;
      const now = heroPointsLeft(worldId, actor);
      if (now === null) throw new UserError(`${actor.name} has no Hero Points in this system.`);
      const max = Number(actor.heroPoints.max) || Infinity;
      const amount = i.options.getInteger('amount') ?? 1;
      if (!amount) throw new UserError('Amount must not be 0.');
      const next = Math.min(max, Math.max(0, now + amount));
      const cap = Number.isFinite(max) ? `/${max}` : '';
      const label = heroLabel(actor);
      const single = label !== 'Hero Point'; // 5e Inspiration: have it or not
      if (next === now) throw new UserError(single ? `${actor.name} ${now ? 'already has' : "doesn't have"} ${label}.` : `${actor.name} already has ${now}${cap} Hero Points.`);
      await store.addAction({ worldId, type: 'heroPoint', actorId: actor.actorId, delta: next - now });
      const n = Math.abs(next - now);
      const what = single ? label : `${n === 1 ? 'a' : n} Hero Point${n === 1 ? '' : 's'}`;
      await i.reply({
        content: `🦸 **${actor.name}** ${next > now ? 'gets' : 'loses'} ${what} (${next}${cap})`,
        allowedMentions: { parse: [] },
      });
    },

    async r(i) {
      if (!i.options.getString('formula')) return i.showModal(diceModal());
      const worldId = worldFor(i, { optional: true });
      const { formula, note } = splitNote(i.options.getString('formula'));
      const r = attempt(() => rollFormula(formula, rng));
      const partial = { kind: 'free', rule: 'total', label: note || r.formula, formula: r.formula, terms: r.terms, total: r.total, needs: null };
      await postRoll(i, partial, { worldId, actorId: null, secret: !!i.options.getBoolean('secret'), dmGms: false });
    },

    /** /request has no options: it opens the request form. */
    async request(i) {
      const worldId = worldFor(i);
      if (!isGm(i.user.id, worldId)) fail('not-gm');
      await openRequestForm(i, worldId);
    },

    /** /search opens a pop-up; its text is looked up by onSearchModal. */
    search: (i) => i.showModal(searchModal()),

    /** /map posts the active scene with move buttons. */
    map: (i) => mapUi.command(i),

    async link(i) {
      const worldId = worldFor(i, { optional: true });
      const snap = snapshotOf(worldId);
      const res = resolveActor(snap, i.user.id);
      const campaign = snap ? ` (campaign: **${snap.worldTitle}**)` : " (this channel isn't linked to a campaign)";
      const pc = res.actor ? `You're linked to **${res.actor.name}**.` : "You're not linked to a character here yet — give your ID to your GM.";
      await i.reply({ content: `Your Discord ID is \`${i.user.id}\`. This channel's ID is \`${linkChannel(i)}\`${campaign}. ${pc}`, flags: EPHEMERAL });
    },
  };

  /** Remove the button from a GM's "roll damage" request once damage is rolled. */
  async function clearDamageRequest(source) {
    if (!source.damageAskMessageId) return;
    try {
      const channel = await client.channels.fetch(source.channelId);
      await channel.messages.edit(source.damageAskMessageId, { components: [] });
    } catch (err) {
      log.warn?.('[squire] could not remove damage request button', err?.message);
    }
  }

  /**
   * Roll damage for a stored attack. `variant`: undefined = not chosen yet (show the situation
   * menu if the attack has damage variants), null = normal damage, number = that variant.
   */
  async function rollDamage(i, id, critical, variant) {
    const source = store.getRoll(id);
    if (!source) throw new UserError('That roll no longer exists.');
    const owner = actorById(source.worldId, source.actorId)?.ownerDiscordId;
    if (source.discordId !== i.user.id && owner !== i.user.id && !isGm(i.user.id, source.worldId)) {
      throw new UserError('Only the person who rolled this (or a GM) can roll its damage.');
    }
    const rollable = findRollable(actorById(source.worldId, source.actorId), source.key);
    if (!rollable) fail('unknown-pc');
    if (variant === undefined && rollable.damageVariants?.length) {
      await i.reply({
        content: `Which situation for the ${critical ? 'critical ' : ''}damage?`,
        flags: EPHEMERAL,
        components: [
          row({
            type: 3,
            custom_id: `dr:dmgsel:${id}:${critical ? 'critical' : 'normal'}`,
            placeholder: 'Pick one',
            options: [{ label: 'Normal', value: 'base' }, ...rollable.damageVariants.map((v, idx) => ({ label: v.label.slice(0, 100), value: String(idx) }))],
          }),
        ],
      });
      return;
    }
    let partial = attempt(() => damagePartial(rollable, { critical, variant: variant ?? null, rng }));
    // Critical specialization (PF2e): shown on critical damage, with the condition it depends on.
    if (critical && rollable.critSpec?.length) {
      const kind = variant !== null && variant !== undefined ? rollable.damageVariants?.[variant]?.kind : null;
      const offGuard = kind === 'off-guard' || kind === 'both' || !!source.targetOffGuard;
      const prey = kind === 'hunted-prey' || kind === 'both';
      const lines = rollable.critSpec.map((c) => {
        const cond = c.when === 'off-guard' && !offGuard ? ' (if the target is off-guard)' : c.when === 'hunted-prey' && !prey ? ' (vs your hunted prey)' : '';
        return `${c.text}${cond}`;
      });
      partial = { ...partial, critSpecText: lines.join('\n') };
    }
    // Damage against a known target can be applied in Foundry from the GM DM.
    const hasTarget = !!(source.targetTokenId || source.targetActorId);
    if (hasTarget) {
      partial = {
        ...partial,
        targetName: source.targetName,
        targetTokenId: source.targetTokenId ?? null,
        targetActorId: source.targetActorId ?? null,
        targetSceneId: source.targetSceneId,
        targetWeaknesses: source.targetWeaknesses ?? [],
        targetOffGuard: source.targetOffGuard,
      };
    }
    const fromMenu = !!i.isStringSelectMenu?.();
    const fromPrivate = !!i.message?.flags?.has?.(EPHEMERAL);
    if (i.channelId === source.channelId && !fromMenu && !fromPrivate) {
      await postRoll(i, partial, { worldId: source.worldId, actorId: source.actorId, dmGms: hasTarget });
      await clearDamageRequest(source);
      return;
    }
    // From the private situation menu, a private result, or a GM DM: post the damage as a normal message where the
    // attack was rolled (replying to a private message would show "message could not be loaded").
    if (fromMenu) await i.update({ content: `Rolled ${critical ? 'critical ' : ''}damage.`, components: [] });
    else await i.reply({ content: `Rolling ${critical ? 'critical ' : ''}damage in the thread…`, flags: EPHEMERAL });
    const roll = await store.addRoll({
      ...partial,
      worldId: source.worldId,
      actorId: source.actorId,
      discordId: i.user.id,
      userName: userName(i),
      guildId: source.guildId,
      channelId: source.channelId,
    });
    const actor = actorById(source.worldId, source.actorId);
    try {
      const channel = await client.channels.fetch(source.channelId);
      const msg = await channel.send({ embeds: [publicRollEmbed(roll, actor, snapshotAgeDays(snapshotOf(source.worldId)), { userName: roll.userName })] });
      await store.updateRoll(roll.id, { messageId: msg.id });
      await clearDamageRequest(source);
      if (hasTarget) await sendGmDms(store.getRoll(roll.id));
    } catch (err) {
      if (err?.code === 50001 || err?.code === 50013) throw new UserError("I can't post in that channel — check the bot's channel permissions (see the bot README).");
      throw err;
    }
  }

  /** Post "@player, roll (critical) damage" with a button in the attack's channel. Returns the updated roll. */
  async function postDamageRequest(source, critical) {
    const owner = actorById(source.worldId, source.actorId)?.ownerDiscordId ?? source.discordId;
    const name = findRollable(actorById(source.worldId, source.actorId), source.key)?.label ?? source.label;
    let msg;
    try {
      const channel = await client.channels.fetch(source.channelId);
      msg = await channel.send({
        content: `${critical ? '💥' : '🩸'} <@${owner}>, roll ${critical ? 'critical damage' : 'damage'} for **${name}**`,
        components: [
          row(
            button(
              `dr:${critical ? 'crit' : 'dmg'}:${source.id}${source.damageChoice !== undefined ? `:${source.damageChoice}` : ''}`,
              critical ? 'Roll critical damage' : 'Roll damage',
              critical ? 4 : 1,
              critical ? '💥' : '🩸',
            ),
          ),
        ],
        reply: source.messageId ? { messageReference: source.messageId, failIfNotExists: false } : undefined,
        allowedMentions: { users: [owner] },
      });
    } catch (err) {
      if (err?.code === 50001 || err?.code === 50013) throw new UserError("I can't post in that channel — check the bot's channel permissions (see the bot README).");
      throw err;
    }
    return store.updateRoll(source.id, { damageAsked: true, damageAskMessageId: msg.id });
  }

  const parseChoice = (c) => (c === undefined || c === '' ? undefined : c === 'base' ? null : Number(c));

  /** A judged, non-secret hit asks for damage on its own: critical success → critical damage. */
  const shouldAutoAsk = (roll) => roll.hasDamage && roll.degree >= 2 && !roll.secret && !roll.damageAsked && !roll.npc;

  async function autoAskDamage(roll) {
    if (!shouldAutoAsk(roll)) return roll;
    try {
      return await postDamageRequest(roll, roll.degree === 3 && roll.hasCritical);
    } catch (err) {
      // Leave the manual "Ask for damage" button in the GM DM as a fallback.
      log.warn?.(`[squire] automatic damage request failed: ${err.message}`);
      return roll;
    }
  }

  async function applyJudgement(i, roll, value, fields) {
    if (onRollCard(i, roll)) return judgeOnCard(i, roll, value, fields);
    await i.deferReply({ flags: EPHEMERAL });
    const result = judge(roll, value);
    let updated = await store.updateRoll(roll.id, { ...fields, ...result });
    updated = await autoAskDamage(updated);
    const asked = updated.damageAsked ? ` — asked for ${updated.degree === 3 && updated.hasCritical ? 'critical ' : ''}damage` : '';
    await i.editReply({ content: `**${result.outcome}**${asked}` });
    await refreshGmDms(updated);
    if (!roll.askedOnCard) return;
    // Judged from a GM's card: the roll in the channel has nothing to ask any more, and the other GMs hear of it.
    try {
      const channel = await client.channels.fetch(roll.channelId);
      await channel.messages.edit(roll.messageId, { components: cardRowsOf(store.getRoll(roll.id)) });
    } catch (err) {
      log.warn?.(`[squire] could not remove the Set DC button: ${err?.message ?? err}`);
    }
    await sendGmDms(store.getRoll(roll.id));
  }

  /** The DC was set on the roll in the channel: its button goes, and the GM gets the outcome in a message of their own. */
  async function judgeOnCard(i, roll, value, fields) {
    if (roll.outcome) throw new UserError('That roll already has a DC.');
    const result = judge(roll, value);
    const judgedRoll = await store.updateRoll(roll.id, { ...fields, ...result }); // claim before anything is sent
    await i.update({ components: cardRowsOf(judgedRoll) });
    await autoAskDamage(judgedRoll);
    const own = await cards.showNow(`roll:${roll.id}`, i, dmPayload(store.getRoll(roll.id))).catch(() => null);
    await refreshGmDms(store.getRoll(roll.id));
    await sendGmDms(store.getRoll(roll.id), own);
  }

  const buttonHandlers = {
    ...kingdom.buttons, // kapply, kapplyall, kopt, kfame, kevadd, kevping, kevstage, kevresolve

    // Optional 3rd part: a pre-picked damage situation ("base" or a variant index) from a target.
    dmg: (i, id, choice) => rollDamage(i, id, false, parseChoice(choice)),
    crit: (i, id, choice) => rollDamage(i, id, true, parseChoice(choice)),

    /** Spend a Hero Point to reroll a check; the new result is the one that counts. */
    async hero(i, id) {
      const old = store.getRoll(id);
      if (!old) throw new UserError('That roll no longer exists.');
      const actor = actorById(old.worldId, old.actorId);
      if (old.discordId !== i.user.id && actor?.ownerDiscordId !== i.user.id && !isGm(i.user.id, old.worldId)) {
        throw new UserError('Only the person who rolled this (or a GM) can reroll it.');
      }
      if (old.rerollOf) throw new UserError("A reroll can't be rerolled.");
      if (old.rerolled) throw new UserError('This roll was already rerolled.');
      if (old.damageAsked) throw new UserError('Damage was already requested for this attack, so it can no longer be rerolled.');
      const rollable = findRollable(actor, old.key);
      if (!actor || !rollable) fail('unknown-pc');
      if (!(heroPointsLeft(old.worldId, actor) > 0)) throw new UserError(`${actor.name} has no ${heroLabel(actor)} left.`);

      await store.updateRoll(id, { rerolled: true }); // claim first: blocks double clicks
      await store.addAction({ worldId: old.worldId, type: 'heroPoint', actorId: actor.actorId, rollId: id });
      let partial = attempt(() => rollRollable(rollable, { mode: old.mode, variant: old.variant ?? 0, modifier: old.modifier ?? 0, rng }));
      partial = { ...withDamageFlags(partial, rollable), rerollOf: id, rerollLabel: heroLabel(actor), ...(old.modeReason ? { modeReason: old.modeReason } : {}), ...(old.requestId !== undefined ? { requestId: old.requestId } : {}) };
      // Same DC/AC/target as before, judged again.
      if (old.outcome && old.needs === 'dc' && old.dc !== undefined && old.dc !== null) {
        partial = { ...partial, dc: old.dc, ...judge(partial, old.dc) };
        for (const k of ['presetDc', 'targetName', 'targetTokenId', 'targetSceneId', 'targetActorId', 'targetOffGuard', 'targetWeaknesses', 'damageChoice']) if (old[k] !== undefined) partial[k] = old[k];
      }
      const group = old.requestId !== undefined ? store.getRequest(old.requestId) : null;
      const inGroup = !!group?.group;
      const roll = await postRoll(i, partial, { worldId: old.worldId, actorId: actor.actorId, dmGms: !inGroup });
      // A group check's summary follows the reroll.
      if (inGroup) {
        const member = group.members.find((m) => Object.values(rollsOf(m, 'rollId')).includes(id));
        if (member) {
          const rolls = rollsOf(member, 'rollId');
          member.rolls = Object.fromEntries(Object.entries(rolls).map(([k, v]) => [k, v === id ? roll.id : v]));
          delete member.rollId;
          await refreshGroupSummary(await store.updateRequest(group.id, { members: group.members }));
        }
      }
      try {
        await i.message?.edit({ components: [] });
      } catch (err) {
        log.warn?.('[squire] could not remove reroll button', err?.message);
      }
      await refreshGmDms(store.getRoll(id));
      const asked = await autoAskDamage(roll);
      if (asked.damageAsked) await refreshGmDms(asked);
    },

    /** GM applies a damage roll to its target in Foundry (queued; the module carries it out). */
    async apply(i, id, how) {
      const roll = rollForGm(i, id);
      if (!roll?.targetTokenId && !roll?.targetActorId) throw new UserError('That damage has no target to apply it to.');
      if (roll.applyState && roll.applyState !== 'failed') throw new UserError('Already sent to Foundry.');
      const multiplier = how === 'half' ? 0.5 : how === 'double' ? 2 : 1;
      await store.addAction({
        worldId: roll.worldId,
        type: 'applyDamage',
        rollId: roll.id,
        tokenId: roll.targetTokenId ?? null,
        actorId: roll.targetActorId ?? null,
        sceneId: roll.targetSceneId ?? null,
        multiplier,
        // Healing is applied as PF2e "healing" damage, which restores HP.
        parts: roll.healing
          ? [{ total: roll.total, type: 'healing' }]
          : roll.parts?.length
            ? roll.parts.map(({ total, type }) => ({ total, type }))
            : [{ total: roll.total, type: '' }],
      });
      const updated = await store.updateRoll(id, { applyState: 'queued', applyMultiplier: multiplier, applyError: null });
      await i.reply({ content: 'Queued — Foundry applies it within a minute while the world is open in your GM browser.', flags: EPHEMERAL });
      await refreshGmDms(updated);
    },

    /** GM applies a skill action's conditions (Prone, Frightened 2, …) in Foundry. */
    async cond(i, id) {
      const roll = rollForGm(i, id);
      const effect = roll && actionEffect(roll);
      const conditions = effect?.target ?? effect?.self;
      if (!conditions?.length) throw new UserError('That roll has no condition to apply.');
      if (roll.conditionState && roll.conditionState !== 'failed') throw new UserError('Already sent to Foundry.');
      let who;
      if (effect.target) {
        if (!roll.targetTokenId && !roll.targetActorId) throw new UserError('That roll has no target.');
        who = { tokenId: roll.targetTokenId ?? null, actorId: roll.targetActorId ?? null, sceneId: roll.targetSceneId ?? null };
      } else if (String(roll.actorId ?? '').startsWith('npc:')) {
        const tokenId = roll.actorId.slice(4);
        who = { tokenId, actorId: null, sceneId: snapshotOf(roll.worldId)?.targets?.find((t) => t.tokenId === tokenId)?.sceneId ?? null };
      } else {
        if (!roll.actorId) throw new UserError('That roll has no character.');
        who = { tokenId: null, actorId: roll.actorId, sceneId: null };
      }
      await store.addAction({ worldId: roll.worldId, type: 'condition', rollId: roll.id, ...who, conditions });
      const updated = await store.updateRoll(id, { conditionState: 'queued', conditionError: null });
      await i.reply({ content: 'Queued — Foundry applies it within a minute while the world is open in your GM browser.', flags: EPHEMERAL });
      await refreshGmDms(updated);
    },

    /** GM applies each creature's conditions from a spell's saves (Frightened 2, Fleeing, …). */
    async condall(i, id) {
      const roll = rollForGm(i, id);
      if (!roll?.saves) throw new UserError('No saves were rolled for that spell yet.');
      const saves = roll.saves.map((s) => ({ ...s }));
      const todo = saves.map((s, idx) => [s, idx]).filter(([s]) => s.conditions?.length && (!s.conditionState || s.conditionState === 'failed'));
      if (!todo.length) throw new UserError('No conditions left to apply.');
      for (const [s, idx] of todo) {
        await store.addAction({
          worldId: roll.worldId,
          type: 'condition',
          rollId: roll.id,
          saveIndex: idx,
          tokenId: s.tokenId ?? null,
          actorId: s.actorId ?? null,
          sceneId: s.sceneId ?? null,
          conditions: s.conditions,
        });
        Object.assign(s, { conditionState: 'queued', conditionError: null });
      }
      const updated = await store.updateRoll(id, { saves });
      await i.reply({ content: `Queued for ${todo.length} — Foundry applies it within a minute while the world is open in your GM browser.`, flags: EPHEMERAL });
      await refreshGmDms(updated);
    },

    /** GM applies a basic-save spell's damage to every creature that failed or succeeded (its share each). */
    async applyall(i, id) {
      const roll = rollForGm(i, id);
      if (!roll?.saves) throw new UserError('No saves were rolled for that spell yet.');
      const saves = roll.saves.map((s) => ({ ...s }));
      const todo = saves.map((s, idx) => [s, idx]).filter(([s]) => s.damage > 0 && (!s.applyState || s.applyState === 'failed'));
      if (!todo.length) throw new UserError('Nothing left to apply.');
      for (const [s, idx] of todo) {
        await store.addAction({
          worldId: roll.worldId,
          type: 'applyDamage',
          rollId: roll.id,
          saveIndex: idx,
          tokenId: s.tokenId ?? null,
          actorId: s.actorId ?? null,
          sceneId: s.sceneId ?? null,
          multiplier: s.multiplier,
          parts: roll.parts?.length ? roll.parts.map(({ total, type }) => ({ total, type })) : [{ total: roll.total, type: '' }],
        });
        Object.assign(s, { applyState: 'queued', applyError: null });
      }
      const updated = await store.updateRoll(id, { saves });
      await i.reply({ content: `Queued for ${todo.length} — Foundry applies it within a minute while the world is open in your GM browser.`, flags: EPHEMERAL });
      await refreshGmDms(updated);
    },

    /** GM asks the player (in the roll's channel) to roll damage for a hit (manual: secret rolls, or a retry). */
    async askdmg(i, id, kind) {
      const source = rollForGm(i, id);
      if (!source.hasDamage) fail('no-damage');
      const critical = kind === 'critical';
      const owner = actorById(source.worldId, source.actorId)?.ownerDiscordId ?? source.discordId;
      await i.reply({ content: `Asked <@${owner}> to roll ${critical ? 'critical ' : ''}damage.`, flags: EPHEMERAL });
      const updated = await postDamageRequest(source, critical);
      await refreshGmDms(updated);
    },

    rqf: (i, id, field) => onFormButton(i, id, field),

    async req(i, id, index) {
      const request = store.getRequest(id);
      if (!request) throw new UserError('That request no longer exists.');
      if (request.group) return rollGroupMember(i, request, index);
      if (request.targetDiscordId !== i.user.id && !isGm(i.user.id, request.worldId)) throw new UserError('This roll is for someone else.');
      const actor = actorById(request.worldId, request.actorId);
      if (!actor) fail('unknown-pc');
      const rolls = rollsOf(request, 'rolledRollId');
      const idx = keysOf(request).length === 1 ? 0 : Number(index);
      if (pickOneOf(request) && Object.keys(rolls).length) throw new UserError('You already rolled this one.');
      if (rolls[idx]) throw new UserError('You already rolled that one.');
      const rollable = pickedRollable(request, actor, index);
      await store.updateRequest(id, { rolls: { ...rolls, [idx]: -1 } }); // claim before awaiting, blocks double clicks
      let roll;
      try {
        const partial = requestPartial(request, rollable, idx, actor);
        const secret = !!request.secret || secretAction(rollable);
        roll = await postRoll(i, { ...partial, requestId: request.id }, { worldId: request.worldId, actorId: actor.actorId, secret, components: heroButton(request.worldId, actor, partial, secret) });
      } catch (err) {
        await store.updateRequest(id, { rolls });
        throw err;
      }
      const done = { ...rolls, [idx]: roll.id };
      await store.updateRequest(id, { rolls: done });
      // Rolled all (or the one): no buttons left; otherwise only the rolls still to make.
      const left = doneRolling(request, done, actor) ? [] : requestButtons(id, request.labels ?? keysOf(request)).map((r) => ({ ...r, components: r.components.filter((b) => !(Number(b.custom_id.split(':')[3]) in done)) }));
      try {
        await i.message?.edit({ components: left });
      } catch (err) {
        log.warn?.('[squire] could not remove request button', err?.message);
      }
      if (request.concentration) await concentrationRolled(i, request, roll);
      // A /request with a DC is judged at once; a hit asks for damage right away.
      if (shouldAutoAsk(roll)) {
        const updated = await autoAskDamage(roll);
        if (updated.damageAsked) await refreshGmDms(updated);
      }
    },

    async setdc(i, id) {
      const roll = rollForGm(i, id);
      // The creatures on the scene are for the GM's eyes, so they pick one on a card of their own.
      if (onRollCard(i, roll) && (roll.outcome || roll.targetOptions?.length)) {
        const own = await cards.reply(`roll:${id}`, i, dmPayload(roll));
        await store.updateRoll(id, { gmDms: [own, ...(roll.gmDms ?? []).filter((s) => s.userId !== own.userId)] });
        return;
      }
      await i.showModal({
        title: `Set ${targetLabel(roll)}`,
        custom_id: `dr:dc:${id}`,
        components: [row({ type: 4, custom_id: 'dc', label: 'DC', style: 1, required: true, max_length: 2 })],
      });
    },

    async diff(i, id, level) {
      const roll = rollForGm(i, id);
      if (!['easy', 'medium', 'hard'].includes(level)) throw new UserError('Unknown difficulty.');
      await applyJudgement(i, roll, level, { difficulty: level });
    },

    async reveal(i, id) {
      const roll = rollForGm(i, id);
      if (roll.secret) throw new UserError("Secret rolls can't be revealed in the thread.");
      if (roll.kind === 'spell-save' && !roll.saves?.some((s) => s.outcome)) throw new UserError('No saves have been rolled yet.');
      if (!roll.outcome && roll.kind !== 'spell-save') throw new UserError(roll.needs === 'difficulty' ? 'Set a difficulty first.' : 'Set a DC first.');
      if (roll.revealed) throw new UserError('Already revealed.');
      await i.deferReply({ flags: EPHEMERAL });
      const updated = await store.updateRoll(id, { revealed: true }); // claim before posting
      try {
        const channel = await client.channels.fetch(roll.channelId);
        await channel.send({ content: revealText(roll), reply: { messageReference: roll.messageId, failIfNotExists: false } });
      } catch (err) {
        await store.updateRoll(id, { revealed: false });
        if (err?.code === 50001 || err?.code === 50013) {
          log.warn?.(`[squire] reveal blocked by permissions in channel ${roll.channelId}: ${err.message}`);
          throw new UserError(
            "I can't post in that channel. Give the bot View Channel, Send Messages, Send Messages in Threads and Read Message History there " +
              '(re-invite it with the link in the bot README, or edit the channel/role permissions). For a private thread, add the bot to the thread.',
          );
        }
        throw err;
      }
      await i.editReply({ content: `Posted: ${revealText(roll)}` });
      await refreshGmDms(updated);
    },
  };

  const REPLY_LIMIT_MS = 3000;
  const recentDelays = [];
  /**
   * Discord told the user it failed already: more than 3 s passed before this reached the bot (its connection
   * had stalled). Measured against the quickest of the last deliveries, so a PC clock that's off doesn't count.
   */
  function tooLate(i) {
    if (!i.createdTimestamp) return 0;
    recentDelays.push(Date.now() - i.createdTimestamp);
    if (recentDelays.length > 20) recentDelays.shift();
    const late = recentDelays.at(-1) - Math.min(...recentDelays);
    return late > REPLY_LIMIT_MS ? late : 0;
  }

  async function guard(i, fn) {
    // Doing it anyway would roll or change something nobody sees, and again when they retry.
    const late = tooLate(i);
    if (late) {
      log.warn?.(`[squire] ${new Date().toISOString()} ignored ${i.commandName ? `/${i.commandName}` : 'a button or form'}: it arrived ${Math.round(late / 1000)} s late`);
      return;
    }
    try {
      if (i.customId) cards.noteClick(i);
      await fn();
    } catch (err) {
      const content = err instanceof UserError ? err.message : 'Something went wrong.';
      if (!(err instanceof UserError)) log.error?.('[squire]', err);
      try {
        if (i.deferred && !i.replied) await i.editReply({ content });
        else if (i.replied) await i.followUp({ content, flags: EPHEMERAL });
        else await i.reply({ content, flags: EPHEMERAL });
      } catch (replyErr) {
        log.error?.('[squire] could not report error', replyErr);
      }
    }
  }

  function autocompleteActor(i, worldId) {
    const snap = snapshotOf(worldId);
    const npc = i.options.getString('npc');
    if (npc && isGm(i.user.id, worldId)) return creatureActor(worldId, npc);
    const pc = i.options.getString('pc') || splitWhat(i.options.getString('what')).pc;
    if (pc && isGm(i.user.id, worldId)) return actorById(worldId, pc);
    return resolveActor(snap, i.user.id).actor;
  }

  /** GM with no PC of their own and no pc option: every PC's rolls, as "Name · Group: Label". */
  function gmAllRolls(worldId) {
    return (snapshotOf(worldId)?.actors ?? []).flatMap((a) =>
      listRollables(a)
        .map((r) => ({ name: `${a.name} · ${r.name}`.slice(0, 100), value: `${a.actorId}::${r.key}` }))
        .filter((c) => c.value.length <= 100),
    );
  }

  /** Keep a concentration check on the damage roll it came from (its GM DM lists them). */
  async function setConcentrationCheck(rollId, index, fields) {
    const source = store.getRoll(rollId);
    if (!source) return null;
    const checks = (source.concentrationChecks ?? []).map((c) => ({ ...c }));
    if (index === null || index === undefined) checks.push(fields);
    else if (checks[index]) Object.assign(checks[index], fields);
    else return source;
    return store.updateRoll(rollId, { concentrationChecks: checks });
  }

  const concentrationRollable = (who) => findRollable(who, 'concentration') ?? findRollable(who, 'save:con');

  /**
   * 5e damage applied to a concentrating creature: it owes a concentration save. A PC's player gets a
   * button in the attack's channel; a creature's save is rolled at once. A failure ends it in Foundry.
   */
  async function concentrationCheck(a) {
    const source = store.getRoll(a.rollId);
    const { dc, spells = [] } = a.concentration;
    const on = spells.length ? spells.join(', ') : null;
    if (a.actorId) {
      const pc = actorById(source.worldId, a.actorId);
      const rollable = pc && concentrationRollable(pc);
      if (!pc?.ownerDiscordId || !rollable) return;
      const updated = await setConcentrationCheck(source.id, null, { name: pc.name, dc, spells, asked: true });
      const checkIndex = updated.concentrationChecks.length - 1;
      const request = await store.addRequest({
        worldId: source.worldId,
        gmDiscordId: null,
        key: rollable.key,
        keys: [rollable.key],
        pickOne: false,
        dc,
        dcs: [dc],
        measures: [null],
        targetTokenId: null,
        secret: false,
        guildId: source.guildId,
        channelId: source.channelId,
        targetDiscordId: pc.ownerDiscordId,
        actorId: pc.actorId,
        labels: [`Concentration (DC ${dc})`],
        rolls: {},
        concentration: { sourceRollId: source.id, checkIndex, spells },
      });
      try {
        const channel = await client.channels.fetch(source.channelId);
        const msg = await channel.send({
          content: `🧠 <@${pc.ownerDiscordId}>, **${pc.name}** took damage while concentrating${on ? ` on **${on}**` : ''}: roll a concentration save, **DC ${dc}**`,
          components: requestButtons(request.id, [`Concentration (DC ${dc})`]),
          allowedMentions: { users: [pc.ownerDiscordId] },
        });
        await store.updateRequest(request.id, { messageId: msg?.id });
      } catch (err) {
        log.warn?.('[squire] could not ask for a concentration save', err?.message);
      }
      await refreshGmDms(store.getRoll(source.id));
      return;
    }
    const creature = creatureActor(source.worldId, a.tokenId);
    const rollable = creature && concentrationRollable(creature);
    if (!rollable) {
      await refreshGmDms(await setConcentrationCheck(source.id, null, { name: creature?.name ?? 'A creature', dc, spells, error: 'no Con save synced' }));
      return;
    }
    const auto = autoMode(rollable, creature);
    const p = attempt(() => rollRollable(rollable, { mode: auto?.mode ?? undefined, rng }));
    const { outcome, success } = judge(p, dc);
    let updated = await setConcentrationCheck(source.id, null, { name: creature.name, dc, spells, total: p.total, natural: p.natural, outcome, ...(p.mode ? { mode: p.mode } : {}) });
    if (!success) {
      const checkIndex = updated.concentrationChecks.length - 1;
      await store.addAction({ worldId: source.worldId, type: 'endConcentration', rollId: source.id, checkIndex, tokenId: a.tokenId, sceneId: a.sceneId ?? null });
      updated = await setConcentrationCheck(source.id, checkIndex, { endState: 'queued' });
    }
    await refreshGmDms(updated);
  }

  /** A player rolled the concentration save a request asked for: a failure ends it in Foundry. */
  async function concentrationRolled(i, request, roll) {
    const { sourceRollId, checkIndex, spells = [] } = request.concentration;
    const failed = !roll.success;
    await setConcentrationCheck(sourceRollId, checkIndex, { asked: false, total: roll.total, natural: roll.natural, outcome: roll.outcome, ...(failed ? { endState: 'queued' } : {}) });
    if (failed) await store.addAction({ worldId: request.worldId, type: 'endConcentration', rollId: sourceRollId, checkIndex, actorId: request.actorId });
    const name = actorById(request.worldId, request.actorId)?.name ?? 'The character';
    const on = spells.length ? ` on ${spells.join(', ')}` : '';
    try {
      await i.followUp({ content: failed ? `💫 ${name} loses concentration${on}.` : `🧠 ${name} keeps concentrating${on}.` });
    } catch (err) {
      log.warn?.('[squire] could not post the concentration result', err?.message);
    }
    await refreshGmDms(store.getRoll(sourceRollId));
  }

  return {
    /** Foundry reported finished actions: update the affected rolls' GM DMs. */
    async onActionsDone(actions) {
      for (const a of actions ?? []) {
        if (!store.getRoll(a.rollId)) continue;
        if (a.type === 'kingdom') {
          await kingdom.onAction(a);
          continue;
        }
        if (a.type === 'applyDamage' && a.state === 'applied' && a.concentration) {
          try {
            await concentrationCheck(a);
          } catch (err) {
            log.warn?.('[squire] concentration check failed', err?.message);
          }
        }
        if (a.type === 'endConcentration') {
          await refreshGmDms(await setConcentrationCheck(a.rollId, a.checkIndex, { endState: a.state, endError: a.error ?? null }));
          continue;
        }
        let patch = null;
        if ((a.type === 'applyDamage' || a.type === 'condition') && a.saveIndex !== undefined && a.saveIndex !== null) {
          // One creature of a spell's saves: its damage or its conditions.
          const saves = (store.getRoll(a.rollId).saves ?? []).map((s) => ({ ...s }));
          const fields = a.type === 'condition' ? { conditionState: a.state, conditionError: a.error ?? null } : { applyState: a.state, applyError: a.error ?? null };
          if (saves[a.saveIndex]) Object.assign(saves[a.saveIndex], fields);
          await refreshGmDms(await store.updateRoll(a.rollId, { saves }));
          continue;
        }
        if (a.type === 'applyDamage') patch = { applyState: a.state, applyError: a.error ?? null };
        if (a.type === 'initiative') patch = { initiativeState: a.state, initiativeError: a.error ?? null };
        if (a.type === 'heal') patch = { applyState: a.state, applyError: a.error ?? null };
        if (a.type === 'deathSave') patch = { deathState: a.state, deathError: a.error ?? null };
        if (a.type === 'condition') patch = { conditionState: a.state, conditionError: a.error ?? null };
        if (a.type === 'recovery') patch = { recoveryState: a.state, recoveryError: a.error ?? null };
        if (!patch) continue;
        await refreshGmDms(await store.updateRoll(a.rollId, patch));
      }
    },

    /** A chat message: rolls the "/r …" lines pasted in it, as replies. No 3 s limit here, so late ones count. */
    async onMessage(m) {
      if (m.author?.bot || !m.guildId || !inAllowedChannel(m)) return;
      for (const formula of typedRolls(m.content)) {
        let sent = null;
        const send = async (payload) => {
          sent = await m.reply({ ...payload, allowedMentions: { parse: [], repliedUser: false } });
          return sent;
        };
        const i = { user: m.author, guildId: m.guildId, channelId: m.channelId, channel: m.channel, options: optionsOf({ formula }), reply: send, fetchReply: async () => sent };
        try {
          await commandHandlers.r(i).catch((err) => {
            if (!(err instanceof UserError)) throw err;
            return send({ content: err.message });
          });
        } catch (err) {
          log.error?.('[squire] pasted /r:', err?.message ?? err);
        }
      }
    },

    /** How far (ms) this PC's clock runs ahead of Discord's, so tooLate() works from the first command. */
    clockAhead: (ms) => recentDelays.push(ms),

    onCommand: (i) =>
      guard(i, async () => {
        const handler = commandHandlers[i.commandName];
        if (!handler) return;
        if (!inAllowedChannel(i)) fail('channel');
        await handler(i);
      }),

    onButton: (i) =>
      guard(i, async () => {
        if (String(i.customId).startsWith(SHARE_BUTTON)) return onSearchShare(i);
        const [prefix, action, id, extra, extra2] = String(i.customId).split(':');
        if (prefix === 'dr' && action === 'map') return mapUi.button(i, id);
        if (prefix === 'dr' && action === 'f') return onCommandFormButton(i, Number(id), extra, extra2);
        if (prefix !== 'dr' || !buttonHandlers[action]) return;
        await buttonHandlers[action](i, Number(id), extra);
      }),

    onSelect: (i) =>
      guard(i, async () => {
        if (String(i.customId).startsWith(SEARCH_MENU)) return onSearchPick(i);
        if (/^dr:map(gm|mine):/.test(String(i.customId))) return mapUi.panelSelect(i);
        if (i.customId === 'dr:mapsel') return mapUi.select(i);
        if (i.customId === 'dr:mapscene') return mapUi.sceneSelect(i);
        const [prefix, action, id, kind] = String(i.customId).split(':');
        if (prefix === 'dr' && action === 'area') return rollSaves(i, Number(id));
        if (prefix === 'dr' && action === 'tgt') return pickTarget(i, Number(id));
        if (prefix === 'dr' && action === 'rqf') return onFormSelect(i, Number(id), kind);
        if (prefix === 'dr' && action === 'f') return onCommandFormSelect(i, Number(id), kind);
        if (prefix !== 'dr' || action !== 'dmgsel') return;
        const value = i.values?.[0];
        await rollDamage(i, Number(id), kind === 'critical', value === 'base' || value === undefined ? null : Number(value));
      }),

    onModal: (i) =>
      guard(i, async () => {
        const [prefix, action, id] = String(i.customId).split(':');
        if (prefix === 'dr' && action === 'fsearch') return onSearchModal(i);
        if (prefix === 'dr' && action === 'mapgo') return mapUi.modal(i);
        if (prefix === 'dr' && action === 'rqfdc') return onFormModal(i, Number(id));
        if (prefix === 'dr' && action === 'rqfmod') return onModifierModal(i, Number(id));
        if (prefix === 'dr' && action === 'fm') return onCommandFormModal(i, Number(id));
        if (prefix === 'dr' && ['fdice', 'ftarget', 'fhero'].includes(action)) return onCommandPopup(i, action);
        if (prefix !== 'dr' || action !== 'dc') return;
        const roll = rollForGm(i, Number(id));
        const raw = String(i.fields.getTextInputValue('dc') ?? '').trim();
        if (!/^\d{1,2}$/.test(raw)) throw new UserError('DC must be a number from 0 to 99.');
        await applyJudgement(i, roll, Number(raw), { dc: Number(raw) });
      }),

    onAutocomplete: async (i) => {
      try {
        const focused = i.options.getFocused(true);
        const query = String(focused.value ?? '').toLowerCase();
        const worldId = worldFor(i, { optional: true });
        let choices = [];
        if (i.commandName === 'kingdom') {
          choices = kingdom.autocomplete(i, focused) ?? [];
        } else if (focused.name === 'pc') {
          if (isGm(i.user.id, worldId)) choices = (snapshotOf(worldId)?.actors ?? []).map((a) => ({ name: a.name, value: a.actorId }));
        } else if (focused.name === 'npc') {
          if (isGm(i.user.id, worldId)) choices = (snapshotOf(worldId)?.targets ?? []).map((t) => ({ name: t.name.slice(0, 100), value: t.tokenId }));
        } else if (focused.name === 'target' && i.commandName === 'roll' && i.options.getString('npc')) {
          // A creature rolling: its targets are the PCs.
          choices = (snapshotOf(worldId)?.actors ?? []).map((a) => ({ name: a.name.slice(0, 100), value: `pc:${a.actorId}` }));
        } else if (focused.name === 'target' && i.commandName === 'roll') {
          const creatures = (snapshotOf(worldId)?.targets ?? []).map((t) => ({ name: `${t.name}${t.offGuard ? ' (off-guard)' : ''}`.slice(0, 100), value: t.tokenId }));
          // Healing / damage-only rolls can also target PCs.
          const rollable = findRollable(autocompleteActor(i, worldId), splitWhat(i.options.getString('what')).key);
          const pcs = rollable?.rule === 'damage' ? (snapshotOf(worldId)?.actors ?? []).map((a) => ({ name: a.name.slice(0, 100), value: `pc:${a.actorId}` })) : [];
          choices = [...pcs, ...creatures];
        } else if (i.commandName === 'target') {
          if (isGm(i.user.id, worldId)) {
            choices = [
              { name: '— clear target —', value: 'clear' },
              ...(snapshotOf(worldId)?.targets ?? []).map((t) => ({ name: `${t.name}${t.offGuard ? ' (off-guard)' : ''}`.slice(0, 100), value: t.tokenId })),
            ];
          }
        } else {
          const actor = autocompleteActor(i, worldId);
          if (focused.name === 'what') {
            if (!actor && i.commandName === 'roll' && isGm(i.user.id, worldId)) choices = gmAllRolls(worldId);
            else choices = listRollables(actor).map((r) => ({ name: r.name, value: r.key }));
          } else {
            const rollable = findRollable(actor, splitWhat(i.options.getString('what')).key);
            if (focused.name === 'mode') {
              choices = (rollable?.modes ?? []).map((m) => ({ name: MODE_LABELS[m] ?? m, value: m }));
              if (rollable && !choices.length) {
                const hint = rollable.variants?.length ? 'No options for this roll — for MAP use the "variant" option' : 'No options for this roll';
                await i.respond([{ name: hint, value: 'none' }]);
                return;
              }
            }
            if (focused.name === 'variant' && rollable?.variants?.length) {
              const base = Number(rollable.mod) || 0;
              choices = [
                { name: `Normal (${penalty(base)})`, value: '0' },
                ...rollable.variants.map((v, idx) => ({ name: `${v.label} (${penalty(Number(v.mod) - base)}) → ${penalty(Number(v.mod))}`, value: String(idx + 1) })),
              ];
            }
          }
        }
        const matches = choices.filter((c) => c.name.toLowerCase().includes(query));
        // Nothing typed yet: show some of every kind of roll, not just the first 25.
        await i.respond((query ? matches : previewChoices(matches)).slice(0, 25));
      } catch (err) {
        log.error?.('[squire] autocomplete failed', err);
        try {
          await i.respond([]);
        } catch {
          /* interaction expired */
        }
      }
    },
  };
}
