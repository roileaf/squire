import { MODULE_ID, getSetting, setSetting, isPrimaryGM } from './settings.js';
import { botRequest, notifyOnce } from './api.js';
import { rollChatData, findExisting, outcomeHtml, rollFlags } from './lib/chat.js';
import { kingdomActor, kingdomFlag, kingdomApplyContext, KINGDOM_MODULE, KINGDOM_FLAG } from './adapters/pf2e-kingdom.js';
import { applyKingdomOps } from './lib/kingdom-apply.js';
import { scaleParts, damageRollFormula, dnd5eDamages, deathSaveUpdates } from './lib/actions.js';

const INTERVAL_MS = 20_000;
let running = false;

async function upsertMessage(roll) {
  const actor = roll.actorId ? game.actors.get(roll.actorId) : null;
  // Secret rolls are GM-only whispers, so the outcome can sit in the content.
  // Public cards leave DC/degree out; the render hook below shows them to GMs only.
  const { flavor, content } = rollChatData(roll, actor?.name ?? null, { showOutcome: !!roll.secret });
  const judged = roll.needs === 'dc' || roll.needs === 'difficulty';
  const flags = {
    [MODULE_ID]: {
      rollId: roll.id,
      group: roll.group ?? null,
      rule: roll.rule ?? null,
      dc: judged ? roll.dc ?? null : null,
      difficulty: roll.difficulty ?? null,
      outcome: roll.outcome ?? null,
      degree: roll.degree ?? null,
    },
  };
  const existing = findExisting(game.messages.contents, roll.id);
  if (existing) {
    await existing.update({ flavor, content, flags });
    return;
  }
  const data = {
    flavor,
    content,
    speaker: actor ? ChatMessage.getSpeaker({ actor }) : { alias: roll.userName ?? 'Discord' },
    flags,
  };
  if (roll.secret) {
    data.whisper = ChatMessage.getWhisperRecipients('GM').map((u) => u.id);
    data.blind = true;
  }
  await ChatMessage.create(data);
}

/** Pull rolls made in Discord into chat. Returns how many were imported or updated. */
export async function importRolls() {
  if (running) return 0;
  running = true;
  try {
    const after = getSetting('lastImportedId') ?? 0;
    const world = game.world.id;
    const { rolls } = await botRequest('GET', `/api/rolls?world=${encodeURIComponent(world)}&after=${after}`);
    if (!rolls?.length) return 0;
    for (const roll of rolls) await upsertMessage(roll);
    const upToId = Math.max(after, ...rolls.map((r) => r.id));
    await botRequest('POST', '/api/rolls/ack', { world, upToId, rolls: rolls.map((r) => ({ id: r.id, version: r.version ?? 0 })) });
    await setSetting('lastImportedId', upToId);
    return rolls.length;
  } finally {
    running = false;
  }
}

/** Apply a damage roll from Discord to its target token, with PF2e's weaknesses/resistances. */
async function applyDamageAction(a) {
  let actor;
  let token = null;
  if (a.actorId) {
    // A PC: apply to the character, through its token on the active scene when there is one.
    actor = game.actors.get(a.actorId);
    token = actor?.getActiveTokens?.(false, true)?.[0] ?? null;
    if (!actor) throw new Error('character not found');
  } else {
    const scene = game.scenes.get(a.sceneId) ?? game.scenes.active;
    token = scene?.tokens.get(a.tokenId) ?? null;
    actor = token?.actor;
    if (!actor) throw new Error('target token is no longer on its scene');
  }
  if (typeof actor.applyDamage !== 'function') throw new Error('this system cannot apply damage automatically');
  const parts = scaleParts(a.parts ?? [], a.multiplier ?? 1);
  if (game.system.id === 'dnd5e') {
    // 5e: typed damage descriptions; the system applies resistance, immunity, vulnerability, healing.
    const labels = Object.fromEntries(
      Object.entries({ ...CONFIG.DND5E.damageTypes, ...CONFIG.DND5E.healingTypes }).map(([key, v]) => [key, v?.label ?? key]),
    );
    const concentrating = actor.concentration?.effects?.size > 0;
    const hp = () => (actor.system.attributes.hp?.value ?? 0) + (actor.system.attributes.hp?.temp ?? 0);
    const before = hp();
    // The bot asks for the concentration save on Discord, so dnd5e's own chat prompt is skipped.
    const hook = concentrating
      ? Hooks.on('preUpdateActor', (doc, changes, options) => {
          if (doc.id === actor.id) options.dnd5e = { ...(options.dnd5e ?? {}), concentrationCheck: false };
        })
      : null;
    try {
      await actor.applyDamage(dnd5eDamages(parts, labels));
    } finally {
      if (hook !== null) Hooks.off('preUpdateActor', hook);
    }
    const taken = before - hp();
    if (!concentrating || taken <= 0) return undefined;
    const spells = [...(actor.concentration.items ?? [])].map((i) => i.name).filter(Boolean);
    return { concentration: { dc: actor.getConcentrationDC(taken), damage: taken, spells } };
  }
  const DamageRoll = CONFIG.Dice.rolls.find((r) => r.name === 'DamageRoll');
  if (!DamageRoll) throw new Error('this system cannot apply damage automatically');
  const roll = await new DamageRoll(damageRollFormula(parts)).evaluate();
  await actor.applyDamage({ damage: roll, token });
}

/** 5e death save from Discord: mark the success/failure (nat 20 revives at 1 HP). */
async function deathSaveAction(a) {
  const actor = game.actors.get(a.actorId);
  const death = actor?.system?.attributes?.death;
  if (!death) throw new Error('character has no death saves');
  if ((actor.system.attributes.hp?.value ?? 0) > 0) throw new Error('character is not at 0 HP');
  await actor.update(deathSaveUpdates(death, { total: a.total, natural: a.natural }));
}

/**
 * Give the target (a scene token or a PC) conditions from a skill action, e.g. Prone or Frightened 2.
 * A valued condition is raised to the value, never lowered.
 */
async function conditionAction(a) {
  let actor;
  if (a.actorId) actor = game.actors.get(a.actorId);
  else actor = (game.scenes.get(a.sceneId) ?? game.scenes.active)?.tokens.get(a.tokenId)?.actor;
  if (!actor) throw new Error(a.actorId ? 'character not found' : 'target token is no longer on its scene');
  if (game.system.id === 'dnd5e') {
    // 5e conditions are status effects (Grappled, Prone, …); turning one on twice keeps it on.
    for (const { slug } of a.conditions ?? []) await actor.toggleStatusEffect(slug, { active: true });
    return;
  }
  if (typeof actor.increaseCondition !== 'function') throw new Error('this system cannot apply conditions');
  for (const { slug, value } of a.conditions ?? []) {
    const existing = actor.itemTypes?.condition?.find((c) => c.slug === slug && !c.isLocked);
    if (!existing) await actor.increaseCondition(slug, value ? { value } : {});
    else if (value && (existing.value ?? 0) < value) await game.pf2e.ConditionManager.updateConditionValue(existing.id, actor, value);
  }
}

/** A failed 5e concentration save on Discord: end the creature's concentration. */
async function endConcentrationAction(a) {
  let actor;
  if (a.actorId) actor = game.actors.get(a.actorId);
  else actor = (game.scenes.get(a.sceneId) ?? game.scenes.active)?.tokens.get(a.tokenId)?.actor;
  if (!actor) throw new Error(a.actorId ? 'character not found' : 'target token is no longer on its scene');
  if (typeof actor.endConcentration !== 'function') throw new Error('this system has no concentration');
  await actor.endConcentration();
}

/** Change the PC's Hero Points: a reroll spends one (no delta), the GM's /hero gives or takes. */
async function heroPointAction(a) {
  const actor = game.actors.get(a.actorId);
  if (game.system.id === 'dnd5e') {
    // 5e Heroic Inspiration: you have it or you don't.
    if (!actor) throw new Error('character not found');
    const has = !!actor.system?.attributes?.inspiration;
    const next = has ? (a.delta ?? -1) >= 0 : (a.delta ?? -1) > 0;
    if (next !== has) await actor.update({ 'system.attributes.inspiration': next });
    return;
  }
  const hp = actor?.system?.resources?.heroPoints;
  if (!actor || !Number.isFinite(hp?.value)) throw new Error('character has no Hero Points');
  const max = Number.isFinite(hp.max) ? hp.max : Infinity;
  const next = Math.min(max, Math.max(0, hp.value + (a.delta ?? -1)));
  if (next !== hp.value) await actor.update({ 'system.resources.heroPoints.value': next });
}

/** Put a Discord initiative roll on the matching combatant in the active encounter. */
async function initiativeAction(a) {
  const combat = game.combats?.active ?? game.combat;
  if (!combat) throw new Error('no active encounter in Foundry');
  const combatant = a.tokenId ? combat.combatants.find((c) => c.tokenId === a.tokenId) : combat.combatants.find((c) => c.actorId === a.actorId);
  if (!combatant) throw new Error('not part of the active encounter');
  await combat.setInitiative(combatant.id, a.total);
}

/** Recovery check result: change the PC's dying value (PF2e wounded is handled by the system). */
async function recoveryAction(a) {
  const actor = game.actors.get(a.actorId);
  if (!actor) throw new Error('character not found');
  if (typeof actor.increaseCondition !== 'function') throw new Error('this system has no dying condition');
  for (let n = 0; n < Math.abs(a.delta ?? 0); n++) {
    if (a.delta < 0) await actor.decreaseCondition('dying');
    else await actor.increaseCondition('dying');
  }
}

/** Apply a kingdom turn's changes to the Kingmaker Tools sheet and tell the GMs what changed. */
async function kingdomAction(a) {
  const actor = kingdomActor();
  if (!actor) throw new Error('no kingdom found in Foundry');
  const flag = foundry.utils.deepClone(kingdomFlag(actor));
  // ruin thresholds (automateStats) and storage (realm size) as Kingmaker Tools derives them
  const { kingdom, notes } = applyKingdomOps(flag, a.ops ?? [], await kingdomApplyContext(flag));
  await actor.setFlag(KINGDOM_MODULE, KINGDOM_FLAG, kingdom);
  // The write is done: a failing chat note must not report the action as failed.
  try {
    const whisper = ChatMessage.getWhisperRecipients('GM').map((u) => u.id);
    for (const note of notes) await ChatMessage.create({ content: note, whisper, speaker: { alias: 'Kingdom' } });
  } catch (err) {
    console.warn('[squire] kingdom ruin note not posted:', err?.message ?? err);
  }
}

/** A token moved on Discord's /map. */
async function moveTokenAction(a) {
  const token = game.scenes.get(a.sceneId)?.tokens.get(a.tokenId);
  if (!token) throw new Error('token is no longer on its scene');
  await token.update({ x: a.x, y: a.y });
}

/** The GM switched scenes on Discord's /map: make that scene the active one. */
async function activateSceneAction(a) {
  const scene = game.scenes.get(a.sceneId);
  if (!scene) throw new Error('scene not found');
  if (!scene.active) await scene.activate();
}

const ACTIONS = { activateScene: activateSceneAction, moveToken: moveTokenAction, kingdom: kingdomAction, applyDamage: applyDamageAction, heroPoint: heroPointAction, initiative: initiativeAction, recovery: recoveryAction, condition: conditionAction, deathSave: deathSaveAction, endConcentration: endConcentrationAction };

/** Carry out what Discord queued (apply damage, spend Hero Points) and report back. */
export async function processActions() {
  const world = game.world.id;
  const { actions } = await botRequest('GET', `/api/actions?world=${encodeURIComponent(world)}`);
  if (!actions?.length) return 0;
  const results = [];
  for (const a of actions) {
    try {
      const run = ACTIONS[a.type];
      if (!run) throw new Error(`unknown action ${a.type}`);
      // An action may report back more than ok (applied 5e damage: a concentration save is due).
      const extra = await run(a);
      results.push({ id: a.id, ok: true, ...(extra && typeof extra === 'object' ? extra : {}) });
    } catch (err) {
      console.warn(`squire | action ${a.id} (${a.type}) failed`, err);
      results.push({ id: a.id, ok: false, error: err.message });
    }
  }
  await botRequest('POST', '/api/actions/ack', { world, results });
  return results.length;
}

let ticking = false;
async function tick() {
  if (ticking || !isPrimaryGM() || !getSetting('botUrl')) return;
  ticking = true;
  try {
    await processActions();
    if (getSetting('importRolls')) await importRolls();
  } catch (err) {
    notifyOnce(err.message);
  } finally {
    ticking = false;
  }
}

/** Show DC/degree on public Discord-roll cards to GMs only. */
export function initOutcomeForGMs() {
  Hooks.on('renderChatMessageHTML', (message, html) => {
    const f = rollFlags(message);
    if (!f || message.blind || !game.user.isGM) return;
    const card = html.querySelector('.squire-chat, .discord-roller-chat');
    // Cards imported before group/rule were stored: read the group from the card header.
    const group = f.group ?? card?.querySelector('.dr-kind')?.textContent?.trim();
    const outcome = outcomeHtml({ ...f, group }, { gmOnly: true });
    if (!outcome) return;
    if (!card || card.querySelector('.dr-outcome')) return;
    card.querySelector('.dr-total')?.insertAdjacentHTML('afterend', outcome);
  });
}

export function initImporter() {
  tick();
  setInterval(tick, INTERVAL_MS);
}
