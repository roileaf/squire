import { actionEffect, skillAction, conditionName } from './skill-actions.js';
import { DEGREE_KEYS, effectsOf, eventCheckSteps, manualEffect, possibleChoiceOf, choiceGroups, chosenOption, applicableEffects, effectTag } from './kingdom.js';

export { manualEffect };

const COLOR_NEUTRAL = 0x5865f2; // Discord blurple
const COLOR_PENDING = 0x4f545c; // grey: GM hasn't judged yet
const COLOR_SECRET = 0x9b59b6; // purple
const DEGREE_COLORS = [0xb3261e, 0xe8710a, 0x1e8e3e, 0x0b8043];
const DEGREE_ICONS = ['💀', '❌', '✅', '💥'];
const STALE_DAYS = 14;
const MODE_LABELS = {
  advantage: 'Advantage',
  disadvantage: 'Disadvantage',
  edge: 'Edge',
  bane: 'Bane',
  'double-edge': 'Double Edge',
  'double-bane': 'Double Bane',
};

const signedSpaced = (n) => (n < 0 ? `- ${Math.abs(n)}` : `+ ${n}`);
const judged = (roll) => roll.outcome !== undefined && roll.outcome !== null;
/** A kingdom check with degrees and outcome texts: an activity or an event check. */
const isKingdomCheck = (roll) => roll.kind === 'kingdom' || roll.kind === 'kingdom-eventcheck';

function diceList(results, kept) {
  return results.map((v, i) => (kept?.[i] === false ? `~~${v}~~` : String(v))).join(', ');
}

function modsText(roll, extraLabel) {
  let s = '';
  if (roll.baseMod) s += ` ${signedSpaced(roll.baseMod)}`;
  if (extraLabel) s += extraLabel;
  if (roll.modifier) s += ` ${signedSpaced(roll.modifier)} (situational)`;
  return s;
}

/** The dice part of a roll without the total, e.g. "1d20 [14] + 12". */
export function expression(roll) {
  if (roll.parts?.length) return roll.parts.map((p) => `${p.text}${p.type ? ` ${p.type}` : ''}`).join(' + ');
  if (roll.natural !== undefined && roll.d10s === undefined) {
    const head = roll.d20s ? `2d20 [${diceList(roll.d20s, roll.terms?.[0]?.kept)}]` : `1d20 [${roll.natural}]`;
    return head + modsText(roll);
  }
  if (roll.d10s) {
    const edge = roll.mode === 'edge' ? ' + 2 (edge)' : roll.mode === 'bane' ? ' - 2 (bane)' : '';
    return `2d10 [${roll.d10s.join(', ')}]${modsText(roll, edge)}`;
  }
  if (roll.hope !== undefined) {
    const d6 = roll.terms?.find((t) => t.type === 'dice' && t.faces === 6);
    const adv = d6 ? ` ${d6.sign < 0 ? '-' : '+'} 1d6 [${d6.results[0]}]` : '';
    return `Hope [${roll.hope}] + Fear [${roll.fear}]${adv}${modsText(roll)}`;
  }
  if (roll.text) return roll.text;
  return (roll.terms ?? [])
    .map((t, i) => {
      const text = t.type === 'number' ? String(t.value) : `${t.count}d${t.faces} [${diceList(t.results, t.kept)}]`;
      return i === 0 ? (t.sign < 0 ? `-${text}` : text) : `${t.sign < 0 ? '-' : '+'} ${text}`;
    })
    .join(' ');
}

/** Human-readable roll breakdown, e.g. "1d20 [14] + 12 = **26**". */
export function breakdown(roll) {
  return `${expression(roll)} = **${roll.total}**`;
}

function tags(roll) {
  const mode = roll.mode ? `${MODE_LABELS[roll.mode] ?? roll.mode}${roll.modeReason ? ` (${roll.modeReason})` : ''}` : roll.modeReason ? `Normal (${roll.modeReason})` : null;
  return [roll.variantLabel, mode, roll.targetName ? `vs ${roll.targetName}` : null, roll.rerollOf ? `🦸 ${roll.rerollLabel ?? 'Hero Point'} reroll` : null].filter(Boolean);
}

/** "Goblin (off-guard) · Weak: cold-iron 5" for the GM DM. */
function targetText(roll) {
  const weak = (roll.targetWeaknesses ?? []).map((w) => `${w.type} ${w.value}`).join(', ');
  return `${roll.targetName}${roll.targetOffGuard ? ' (off-guard)' : ''}${weak ? ` · Weak: ${weak}` : ''}`;
}

function resultIcon(text) {
  if (/^Tier/.test(text)) return '🏅';
  if (/with Hope/.test(text)) return '🌕';
  if (/with Fear/.test(text)) return '🌑';
  if (/Critical|Natural 20/.test(text)) return '💥';
  if (/Regain/.test(text)) return '💖';
  if (/Natural 1|Two failures/.test(text)) return '💀';
  if (/^(Miss|Failure)/.test(text)) return '❌';
  if (/^Success/.test(text)) return '✅';
  return '🎲';
}

/** A judged kingdom check's outcome with its text: "✅ **Success** — Unrest decreases by 1." */
function kingdomOutcomeLine(roll) {
  const text = roll.outcomes?.[DEGREE_KEYS[roll.degree]]?.text;
  return `${DEGREE_ICONS[roll.degree] ?? '🎲'} **${roll.outcome}**${text ? ` — ${text}` : ''}`;
}

/** `gm`: the GM DM, which sees a kingdom outcome before it is revealed. */
function body(roll, { gm = false } = {}) {
  const line = [expression(roll), ...tags(roll)].filter(Boolean).join(' · ');
  let result = roll.publicResult ? `\n${resultIcon(roll.publicResult)} **${roll.publicResult}**` : '';
  if (isKingdomCheck(roll) && judged(roll) && (gm || roll.revealed)) {
    result = roll.publicResult === roll.outcome ? `\n${kingdomOutcomeLine(roll)}` : `${result}\n${kingdomOutcomeLine(roll)}`;
  }
  const critSpec = roll.critSpecText ? roll.critSpecText.split('\n').map((t) => `\n⚔️ **Critical specialization:** ${t}`).join('') : '';
  const head = roll.total === null || roll.total === undefined ? '' : `## ${roll.total}\n`;
  // kingdom turn steps: the parts Discord couldn't count
  const notes = roll.notes?.length ? `\n-# Not counted: ${roll.notes.join('; ')}` : '';
  return `${head}${line ? `-# ${line}` : ''}${result}${critSpec}${notes}`.trim();
}

const SHARE = { 2: 'double', 1: 'full', 0.5: '½', 0: 'none' };
const APPLY_ICONS = { queued: ' ⏳', applied: ' ✅' };

/** GM-only lines for a spell's saves: "❌ Goblin: 18 · Failure → full (24) ✅". */
function savesText(roll) {
  if (!roll.saves) return '⏳ Waiting for the caster to pick creatures';
  return roll.saves
    .map((s) => {
      if (s.error) return `⚠️ ${s.name}: ${s.error}`;
      const nat = s.natural === 20 || s.natural === 1 ? ` (nat ${s.natural})` : '';
      const share = s.multiplier !== null && s.multiplier !== undefined ? ` → ${SHARE[s.multiplier]}${s.damage ? ` (${s.damage})` : ''}` : '';
      const applied = s.applyState === 'failed' ? ` ⚠️ ${s.applyError ?? 'failed'}` : APPLY_ICONS[s.applyState] ?? '';
      const conds = s.conditions?.length ? ` · ${s.conditions.map(conditionName).join(', ')}` : '';
      const condState = s.conditionState === 'failed' ? ` ⚠️ ${s.conditionError ?? 'failed'}` : APPLY_ICONS[s.conditionState] ?? '';
      const stat = s.stat && roll.save?.stats?.length > 1 ? ` (${s.stat[0].toUpperCase()}${s.stat.slice(1)})` : '';
      return `${DEGREE_ICONS[s.degree] ?? '🎲'} ${s.name}: ${s.total}${stat}${nat} · ${s.outcome}${share}${applied}${conds}${condState}`;
    })
    .join('\n');
}

/** GM-only lines for 5e concentration saves after damage: "❌ Goblin Shaman: 9 vs DC 10 · Failure → Bless ends ✅". */
export function concentrationText(roll) {
  return (roll.concentrationChecks ?? [])
    .map((c) => {
      const on = c.spells?.length ? c.spells.join(', ') : 'concentration';
      if (c.error) return `⚠️ ${c.name}: ${c.error}`;
      if (c.asked) return `⏳ ${c.name}: asked for a concentration save (DC ${c.dc}${c.spells?.length ? `, ${on}` : ''})`;
      const failed = c.outcome === 'Failure';
      const end = c.endState === 'failed' ? ` ⚠️ ${c.endError ?? 'failed'}` : APPLY_ICONS[c.endState] ?? '';
      return `${failed ? '❌' : '✅'} ${c.name}: ${c.total} vs DC ${c.dc} · ${c.outcome}${failed ? ` → ${on} ends${end}` : ''}`;
    })
    .join('\n');
}

const DEGREE_NAMES = ['Critical Failure', 'Failure', 'Success', 'Critical Success'];

/** The spell's outcome text per degree, best first, shown once under the saves. */
function outcomesText(roll) {
  return [3, 2, 1, 0]
    .filter((d) => roll.outcomes?.[d]?.text)
    .map((d) => `${DEGREE_ICONS[d]} **${DEGREE_NAMES[d]}:** ${roll.outcomes[d].text}`)
    .join('\n');
}

function titleIcon(roll) {
  if (roll.kind === 'damage' || roll.kind === 'critical') return '💥';
  if (roll.rule === 'duality' || roll.rule === 'duality-reaction') return '🌗';
  if (roll.group === 'Attack') return '🗡️';
  if (roll.group === 'Spell' || roll.group === 'Ability') return '✨';
  return '🎲';
}

function header(roll, actor, userName) {
  const author = { name: actor?.name ?? userName ?? 'Someone' };
  if (actor?.img && /^https?:\/\//.test(actor.img)) author.icon_url = actor.img;
  return { author, title: `${titleIcon(roll)} ${roll.label}` };
}

function footerText(ageDays) {
  if (ageDays > STALE_DAYS) return `⚠️ Stats are ${ageDays} days old — ask your GM to open Foundry`;
  if (ageDays === 0) return 'Stats synced today';
  return `Stats synced ${ageDays} ${ageDays === 1 ? 'day' : 'days'} ago`;
}

/** Public embed. Never includes a GM-set DC/difficulty or the judged outcome. */
export function publicRollEmbed(roll, actor, ageDays, { userName } = {}) {
  const embed = { ...header(roll, actor, userName ?? roll.userName), description: body(roll), color: COLOR_NEUTRAL };
  if (ageDays !== null && ageDays !== undefined) embed.footer = { text: footerText(ageDays) };
  if (roll.at) embed.timestamp = roll.at;
  return embed;
}

const isKingdom = (roll) => String(roll.kind ?? '').startsWith('kingdom');

const EFFECT_ICONS = { queued: '⏳', applied: '✅', failed: '⚠️' };
const POSSIBLE_CHOICE = '⚠️ Not split into options — check the outcome text: it may be a choice.';

/** "Cost (Mountains): lose 12 RP": the effect's tag, then its label. */
const tagged = (effect, label) => {
  const tag = effectTag(effect);
  return `${tag ? `${tag}: ` : ''}${label}`;
};

/** "⏳ lose 1 Unrest" per effect; the rolled label once queued. `overflow`: a maybe-choice with no button left. */
function effectLine(effect, state, overflow = false) {
  if (state?.state === 'notChosen') return `✖️ ~~${tagged(effect, effect.label ?? 'effect')}~~ (not chosen)`;
  if (manualEffect(effect) || overflow) return `✋ ${tagged(effect, effect.label ?? 'effect')} — apply in Foundry`;
  const label = state?.label ?? effect.label ?? 'effect';
  const error = state?.state === 'failed' ? `: ${state.error ?? 'failed'}` : '';
  return `${EFFECT_ICONS[state?.state] ?? '▫️'} ${tagged(effect, label)}${error}`;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const signed = (n) => (n < 0 ? `${n}` : `+${n}`);

/** "⏳ Moving to stage 2" / "✅ Moved to stage 2" / "⚠️ Couldn't …: error" for an event op sent to Foundry. */
function stepLine(state, texts) {
  if (!state?.state || !texts[state.state]) return '';
  return `${EFFECT_ICONS[state.state]} ${texts[state.state]}${state.state === 'failed' ? `: ${state.error ?? 'failed'}` : ''}`;
}

/** Stage, bonuses and the stage / resolve ops of an event check. */
function eventCheckText(roll) {
  const bonuses = [
    roll.structureBonus ? `structure bonus ${signed(roll.structureBonus)}` : null,
    roll.leaderBonus ? `${cap(roll.leader ?? 'leader')} bonus ${signed(roll.leaderBonus)}` : null,
  ].filter(Boolean);
  const next = roll.stage + 2;
  return [
    `Stage ${roll.stage + 1} of ${roll.stageCount}${roll.stageLeader ? ` (${cap(roll.stageLeader)})` : ''}${roll.ongoing ? '' : ' · not an ongoing event'}`,
    bonuses.length ? `Includes ${bonuses.join(', ')}.` : '',
    stepLine(roll.eventSteps?.stage, { queued: `Moving to stage ${next}`, applied: `Moved to stage ${next}`, failed: `Couldn't move to stage ${next}` }),
    stepLine(roll.eventSteps?.resolve, { queued: 'Resolving the event', applied: 'Event resolved', failed: "Couldn't resolve the event" }),
  ]
    .filter(Boolean)
    .join('\n');
}

function kingdomFields(roll) {
  const fields = [];
  if (isKingdomCheck(roll) && !roll.needs && roll.dc !== undefined && roll.dc !== null) fields.push({ name: 'DC', value: `**${roll.dc}**`, inline: true });
  if (roll.event) {
    const title = roll.event.name ?? roll.event.title ?? 'Event';
    const stage = roll.event.stages?.[0];
    const who = stage ? `\n-# ${stage.leader ? `${cap(stage.leader)}: ` : ''}${(stage.skills ?? []).map(cap).join(', ')}` : '';
    const add = stepLine(roll.eventSteps?.add, { queued: 'Adding as an ongoing event', applied: 'Added as an ongoing event', failed: "Couldn't add as an ongoing event" });
    const value = `${String(roll.event.text || '—').slice(0, 900)}${who}${add ? `\n${add}` : ''}`;
    fields.push({ name: `📜 ${title}`.slice(0, 256), value: value.slice(0, 1024), inline: false });
  }
  if (roll.kind === 'kingdom-eventcheck') fields.push({ name: '📜 Event', value: eventCheckText(roll).slice(0, 1024), inline: false });
  if (roll.kind === 'kingdom' && roll.settlement) {
    const bonus = roll.leaderBonus ? `; ${roll.leader} bonus ${roll.leaderBonus > 0 ? '+' : ''}${roll.leaderBonus}` : '';
    fields.push({ name: '🏘️ Settlement', value: `${roll.settlement}: structure bonuses included${bonus}.`.slice(0, 1024), inline: false });
  }
  const effects = effectsOf(roll);
  if (effects.length) {
    const { overflow } = kingdomLayout(roll);
    const lines = effects.map((e, idx) => effectLine(e, roll.effectStates?.[idx], overflow.has(idx)));
    // the note goes first so the 1024 cap never cuts it
    if (possibleChoiceOf(roll)) lines.unshift(POSSIBLE_CHOICE);
    fields.push({ name: 'Effects', value: lines.join('\n').slice(0, 1024), inline: false });
  }
  if (roll.repeat) fields.push({ name: '⚠️ Repeat', value: 'This activity was already done this turn.', inline: false });
  if (roll.leaderRoll > 1) {
    const who = `${roll.leader.charAt(0).toUpperCase()}${roll.leader.slice(1)}${roll.leaderName ? ` (${roll.leaderName})` : ''}`;
    fields.push({ name: '👑 Leader', value: `${who}: ${ordinal(roll.leaderRoll)} kingdom roll this turn.`, inline: false });
  }
  return fields;
}

// kingdom rows per message: with the first row and the event row a message stays within Discord's 5
const KINGDOM_ROWS = 3;
const applyButton = (roll, effects, idx) => button(`dr:kapply:${roll.id}:${idx}`, `Apply: ${tagged(effects[idx], effects[idx].label ?? 'effect')}`.slice(0, 80), 3, '👑');

/**
 * Kingdom button rows: one per undecided choice group (a button per option, at most 5; costs are group 0,
 * an outcome's "choose one" group 1), then Apply for the other pending effects (at most 4) plus Apply all,
 * then Apply for each maybeChoice alternative, 5 a row, in the rows left; `overflow` holds the alternatives
 * with no room left (listed as "apply in Foundry").
 */
function kingdomLayout(roll) {
  if (!isKingdom(roll)) return { rows: [], overflow: new Set() };
  const effects = effectsOf(roll);
  const states = roll.effectStates ?? [];
  const rows = [];
  for (const { group, options } of choiceGroups(effects)) {
    if (chosenOption(effects, states, group) !== null) continue;
    rows.push(options.slice(0, 5).map(({ option, idxs }) => {
      const label = tagged(effects[idxs[0]], idxs.map((n) => effects[n].label ?? 'effect').join(' + '));
      return button(`dr:kopt:${roll.id}:${group}.${option}`, label.slice(0, 80), 1, '🔀');
    }));
  }
  const pending = applicableEffects(effects, states);
  const plain = pending.filter((idx) => !effects[idx].maybeChoice);
  const maybe = pending.filter((idx) => effects[idx].maybeChoice);
  if (plain.length) {
    // Apply all skips costs and maybe-choices: shown only when it has something else to queue
    const all = applicableEffects(effects, states, { skipCosts: true, skipMaybeChoice: true }).length;
    rows.push([
      ...plain.slice(0, 4).map((idx) => applyButton(roll, effects, idx)),
      ...(all ? [button(`dr:kapplyall:${roll.id}`, 'Apply all', 4, '👑')] : []),
    ]);
  }
  const room = Math.max(0, KINGDOM_ROWS - rows.length) * 5;
  const shown = maybe.slice(0, room);
  for (let n = 0; n < shown.length; n += 5) rows.push(shown.slice(n, n + 5).map((idx) => applyButton(roll, effects, idx)));
  return { rows, overflow: new Set(maybe.slice(room)) };
}

const kingdomButtons = (roll) => kingdomLayout(roll).rows;

const stepSent = (state) => ['queued', 'applied'].includes(state?.state);

/** Event buttons: Ping / Add as ongoing event under /kingdom event, Next stage / Resolve under an event check. */
function eventButtons(roll) {
  const out = [];
  if (roll.kind === 'kingdom-event' && roll.event) {
    const leader = roll.event.stages?.[0]?.leader;
    if (leader) out.push(button(`dr:kevping:${roll.id}`, `Ping ${cap(leader)}`.slice(0, 80), 2, '📣'));
    if ((roll.event.continuous || roll.event.settlementTrait) && !stepSent(roll.eventSteps?.add)) out.push(button(`dr:kevadd:${roll.id}`, 'Add as ongoing event', 1, '📜'));
  }
  if (roll.kind === 'kingdom-eventcheck' && !stepSent(roll.eventSteps?.stage) && !stepSent(roll.eventSteps?.resolve)) {
    const steps = eventCheckSteps(roll);
    if (steps.next) out.push(button(`dr:kevstage:${roll.id}`, 'Next stage', 1, '⏭️'));
    if (steps.resolve) out.push(button(`dr:kevresolve:${roll.id}`, 'Resolve', 3, '🏁'));
  }
  return out;
}

/** Private embed for GMs, with DC/difficulty and outcome once judged. */
export function gmDmEmbed(roll, actor, messageUrl, { campaign } = {}) {
  const embed = {
    ...header(roll, actor, roll.userName),
    description: body(roll, { gm: true }),
    color: judged(roll) && roll.degree !== undefined ? DEGREE_COLORS[roll.degree] : roll.secret ? COLOR_SECRET : COLOR_PENDING,
    fields: [],
  };
  if (roll.needs === 'dc' || roll.needs === 'difficulty') {
    const isDiff = roll.needs === 'difficulty';
    const setValue = isDiff ? roll.difficulty : roll.dc;
    const label = isDiff ? 'Difficulty' : targetLabel(roll);
    embed.fields.push({
      name: label,
      value: setValue !== undefined && setValue !== null ? `**${isDiff ? setValue[0].toUpperCase() + setValue.slice(1) : setValue}**` : '❔ Not set',
      inline: true,
    });
    embed.fields.push({
      name: 'Outcome',
      value: judged(roll) ? `${DEGREE_ICONS[roll.degree] ?? '🎲'} **${roll.outcome}**` : `⏳ Waiting for ${isDiff ? 'difficulty' : label}`,
      inline: true,
    });
  }
  // Up to 25 creatures: too long for a field, so the lines go in the description.
  if (roll.kind === 'spell-save') {
    const outcomes = outcomesText(roll);
    embed.description = `${embed.description}\n\n**Saves (DC ${roll.save?.dc})**\n${savesText(roll)}${outcomes ? `\n\n**Outcomes**\n${outcomes}` : ''}`.trim().slice(0, 4096);
  }
  if (roll.targetName) embed.fields.push({ name: 'Target', value: targetText(roll), inline: false });
  if (roll.concentrationChecks?.length) embed.fields.push({ name: 'Concentration', value: concentrationText(roll).slice(0, 1024), inline: false });
  if (isKingdom(roll)) embed.fields.push(...kingdomFields(roll));
  const effect = actionEffect(roll);
  if (effect) {
    const note = skillAction(roll.skillAction)?.note;
    const status = { queued: '\n⏳ Queued for Foundry', applied: '\n✅ Applied in Foundry', failed: `\n⚠️ Couldn't apply: ${roll.conditionError ?? 'unknown error'}` }[roll.conditionState] ?? '';
    embed.fields.push({ name: 'Effect', value: `${effect.text}${note && roll.degree >= 2 ? ` · ${note}` : ''}${status}`, inline: false });
  }
  if (roll.recoveryState) {
    const status = { queued: '⏳ Dying change queued for Foundry', applied: '✅ Dying updated in Foundry', failed: `⚠️ Couldn't update dying: ${roll.recoveryError ?? 'unknown error'}` }[roll.recoveryState];
    if (status) embed.fields.push({ name: 'Recovery', value: status, inline: false });
  }
  if (roll.deathState) {
    const status = { queued: '⏳ Queued for the character sheet', applied: '✅ Marked on the character sheet', failed: `⚠️ Couldn't mark: ${roll.deathError ?? 'unknown error'}` }[roll.deathState];
    if (status) embed.fields.push({ name: 'Death save', value: status, inline: false });
  }
  if (roll.initiativeState) {
    const status = {
      queued: '⏳ Queued for the combat tracker — set when the world is open in your GM browser',
      applied: `✅ Set to ${roll.total} in the combat tracker`,
      failed: `⚠️ Couldn't set: ${roll.initiativeError ?? 'unknown error'}`,
    }[roll.initiativeState];
    if (status) embed.fields.push({ name: 'Initiative', value: status, inline: false });
  }
  if (roll.applyState) {
    const mult = roll.applyMultiplier === 0.5 ? ' (half)' : roll.applyMultiplier === 2 ? ' (double)' : '';
    const status = {
      queued: `⏳ Queued${mult} — applied when the world is open in your GM browser`,
      applied: `✅ Applied to ${roll.targetName}${mult}`,
      failed: `⚠️ Couldn't apply: ${roll.applyError ?? 'unknown error'}`,
    }[roll.applyState];
    if (status) embed.fields.push({ name: 'Foundry', value: status, inline: false });
  }
  const footer = [];
  if (campaign) footer.push(campaign);
  if (roll.secret) footer.push("🤫 Secret roll — the player didn't see this");
  if (roll.revealed) footer.push('📢 Outcome revealed in the thread');
  if (roll.rerolled) footer.push('🦸 Rerolled — see the new roll');
  if (roll.userName) footer.push(`rolled by ${roll.userName}`);
  if (footer.length) embed.footer = { text: footer.join(' · ') };
  if (messageUrl) embed.url = messageUrl;
  if (roll.at) embed.timestamp = roll.at;
  return embed;
}

const button = (custom_id, label, style, emoji) => ({ type: 2, style, label, custom_id, ...(emoji ? { emoji: { name: emoji } } : {}) });
const row = (...components) => ({ type: 1, components });

/** What the GM sets for a roll: AC for attacks, Difficulty for Daggerheart, otherwise DC. */
export function targetLabel(roll) {
  if (roll.rule === 'duality' || roll.rule === 'duality-reaction') return 'Difficulty';
  if (roll.group === 'Attack') return 'AC';
  return 'DC';
}

/** Buttons under a GM DM. */
/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th, 21st. */
export function ordinal(n) {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${teen ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** What judges a roll that waits for the GM: Set DC, or Easy / Medium / Hard. None once it's judged. */
export function dcButtons(roll) {
  if (judged(roll) || roll.rerolled) return [];
  if (roll.needs === 'dc') return [button(`dr:setdc:${roll.id}`, `Set ${targetLabel(roll)}`, 1, '🎯')];
  if (roll.needs !== 'difficulty') return [];
  return [button(`dr:diff:${roll.id}:easy`, 'Easy', 3), button(`dr:diff:${roll.id}:medium`, 'Medium', 1), button(`dr:diff:${roll.id}:hard`, 'Hard', 4)];
}

export function gmButtons(roll) {
  if (roll.rerolled) return []; // superseded by the Hero Point reroll
  const buttons = [];
  if (roll.needs === 'dc') buttons.push(...dcButtons(roll));
  if (judged(roll) && roll.hasDamage && roll.degree >= 2 && !roll.damageAsked) {
    // The outcome decides: a critical success asks for critical damage, any other hit for normal damage.
    const crit = roll.degree === 3 && roll.hasCritical;
    const choice = roll.damageChoice !== undefined ? `:${roll.damageChoice}` : '';
    if (roll.npc) {
      // The GM rolls a creature's damage directly.
      buttons.push(crit ? button(`dr:crit:${roll.id}${choice}`, 'Roll critical damage', 1, '💥') : button(`dr:dmg:${roll.id}${choice}`, 'Roll damage', 1, '🩸'));
    } else {
      buttons.push(crit ? button(`dr:askdmg:${roll.id}:critical`, 'Ask for critical damage', 1, '💥') : button(`dr:askdmg:${roll.id}:normal`, 'Ask for damage', 1, '🩸'));
    }
  }
  if (roll.needs === 'difficulty') buttons.push(...dcButtons(roll));
  if (judged(roll) && !roll.secret && !roll.revealed) buttons.push(button(`dr:reveal:${roll.id}`, 'Reveal outcome', 2, '📢'));
  const effect = actionEffect(roll);
  const conds = effect?.target ?? effect?.self;
  const canTarget = effect?.target ? !!(roll.targetTokenId || roll.targetActorId) : !!roll.actorId;
  if (conds?.length && canTarget && (!roll.conditionState || roll.conditionState === 'failed')) {
    const who = effect.target ? roll.targetName : 'the roller';
    buttons.push(button(`dr:cond:${roll.id}`, `Apply ${conds.map(conditionName).join(', ')} to ${who}`.slice(0, 80), 4, '🎯'));
  }
  if (roll.saves) {
    if (roll.saves.some((s) => s.damage > 0 && (!s.applyState || s.applyState === 'failed'))) buttons.push(button(`dr:applyall:${roll.id}`, 'Apply to all', 4, '🩸'));
    if (roll.saves.some((s) => s.conditions?.length && (!s.conditionState || s.conditionState === 'failed'))) buttons.push(button(`dr:condall:${roll.id}`, 'Apply conditions', 4, '🎯'));
    if (roll.saves.some((s) => s.outcome) && !roll.secret && !roll.revealed) buttons.push(button(`dr:reveal:${roll.id}`, 'Reveal outcomes', 2, '📢'));
  }
  const isDamage = roll.kind === 'damage' || roll.kind === 'critical' || roll.rule === 'damage';
  if (isDamage && (roll.targetTokenId || roll.targetActorId) && (!roll.applyState || roll.applyState === 'failed')) {
    if (roll.healing) {
      buttons.push(button(`dr:apply:${roll.id}:1`, `Apply healing ${roll.total}`, 3, '💚'));
    } else {
      buttons.push(
        button(`dr:apply:${roll.id}:1`, `Apply ${roll.total}`, 4, '🩸'),
        button(`dr:apply:${roll.id}:half`, `Half (${Math.floor(roll.total / 2)})`, 2),
        button(`dr:apply:${roll.id}:double`, `Double (${roll.total * 2})`, 2),
      );
    }
  }
  // Kingdom effects get their own rows (choice groups, then Apply): at most 3, so with the first row and
  // the event row a message stays within Discord's 5 rows.
  // A skill action without a target: the GM picks the creature, whose DC then judges it.
  const targetMenu = !judged(roll) && roll.targetOptions?.length
    ? [{ type: 3, custom_id: `dr:tgt:${roll.id}`, placeholder: 'Against which creature? (uses its DC)', options: roll.targetOptions }]
    : [];
  return [buttons, targetMenu, ...kingdomButtons(roll), eventButtons(roll)].filter((b) => b.length).slice(0, 5).map((b) => row(...b));
}

export function revealText(roll) {
  if (roll.saves) return `Saves: ${roll.saves.filter((s) => s.outcome).map((s) => `${s.name}: ${s.outcome}`).join(' · ')}`;
  const text = isKingdomCheck(roll) ? roll.outcomes?.[DEGREE_KEYS[roll.degree]]?.text : null;
  return `Outcome: ${roll.outcome}${text ? ` — ${text}` : ''}`;
}
