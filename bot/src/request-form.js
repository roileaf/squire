import { penalty, readModifier } from './rules.js';
import { skillAction, defenseKey, secretCheck } from './skill-actions.js';
// The /request form: a private message with menus (player, category, rolls, target), toggles and Send.
// A draft holds what the GM picked so far; formPayload renders it.

export const MAX_ROLLS = 4;

/** `here`: Discord ids of the players in this thread/channel (null: unknown, list everyone). */
export function newDraft({ id, worldId, gmId, playerId = null, everyone = false, here = null }) {
  return { id, worldId, gmId, here: here?.length ? here : null, showAll: false, playerId: everyone ? '*' : playerId, keys: [], dcs: {}, modifiers: {}, labels: {}, group: null, targetTokenId: null, pickOne: false, secret: false };
}

const button = (custom_id, label, style, { disabled = false, emoji } = {}) => ({ type: 2, style, label, custom_id, disabled, ...(emoji ? { emoji: { name: emoji } } : {}) });
const row = (...components) => ({ type: 1, components });
const select = (custom_id, placeholder, options, extra = {}) => ({ type: 3, custom_id, placeholder, options, ...extra });
const cut = (s, n = 100) => String(s).slice(0, n);

const STAT_NAMES = { perception: 'Perception', 'save:fortitude': 'Fortitude', 'save:reflex': 'Reflex', 'save:will': 'Will', 'skill:athletics': 'Athletics', 'skill:deception': 'Deception' };

/** What the target gives a covered roll: "AC 18", "Will DC 23", or that the GM sets it (no synced defense). */
function targetNumber(token, key, attack) {
  if (attack) return Number.isFinite(Number(token.ac)) ? `AC ${token.ac}` : 'AC: not synced, you set it after the roll';
  const action = skillAction(String(key).replace(/^action:/, ''));
  if (!action) return 'DC';
  const stat = defenseKey(action);
  const name = STAT_NAMES[stat] ?? stat;
  const found = (token.rollables ?? []).find((r) => r.key === stat);
  return found ? `${name} DC ${10 + (Number(found.mod) || 0)}` : `${name} DC: not synced, you set it after the roll`;
}

/**
 * What the GM sets for a roll: 'AC' (attacks), 'DC', 'Difficulty' (Daggerheart, a number),
 * 'Level' (Draw Steel tests: easy, medium or hard), or null (nothing to set: abilities, flat checks…).
 */
export function measureOf(rollable) {
  const { rule, group } = rollable ?? {};
  if (rule === 'duality' || rule === 'duality-reaction') return 'Difficulty';
  if (rule === 'ds-tiers') return rollable.test ? 'Level' : null;
  if (rule === 'pf2e-degrees' || rule === 'pass-fail') return group === 'Attack' ? 'AC' : 'DC';
  return null;
}

/** A picked roll's measure (stored when picked; older drafts: AC for attacks, DC otherwise). */
const measure = (draft, kindOf) => (k) => (draft.measures && k in draft.measures ? draft.measures[k] : kindOf(k) === 'Attack' ? 'AC' : 'DC');
const isDifficulty = (m) => m === 'Difficulty' || m === 'Level';
const LEVELS = { e: 'easy', easy: 'easy', m: 'medium', medium: 'medium', h: 'hard', hard: 'hard' };
const levelName = (v) => String(v)[0].toUpperCase() + String(v).slice(1);
/** "(DC 15)", "(AC 18)", "(Difficulty 14)", "(Medium)". */
const setText = (m, v) => (m === 'Level' ? levelName(v) : `${m} ${v}`);

/** Rolls whose AC/DC comes from the form's target: attacks and skill actions (AC/DC systems), once a target is picked. */
export const coveredByTarget = (draft, kindOf) => (k) => !!draft.targetTokenId && ['Attack', 'Skill Action'].includes(kindOf(k)) && !isDifficulty(measure(draft, kindOf)(k));

/** The rolls the GM still sets a DC/AC/difficulty for (the pop-up's boxes, in order). */
export const openKeys = (draft, kindOf) => draft.keys.filter((k) => !coveredByTarget(draft, kindOf)(k) && measure(draft, kindOf)(k) !== null);

/** Listing only the players in this thread/channel (some are known and "Show all" is off). */
export const isFiltered = (draft) => !!draft.here && !draft.showAll;
export const playersShown = (draft, players) => (isFiltered(draft) ? players.filter((p) => draft.here.includes(p.discordId)) : players);

/** Groups ("Skill", "Save", …) in the order the rolls list them, with Skill Action right after Skill. */
export function groupsOf(rollables) {
  const groups = [...new Set(rollables.map((r) => r.group ?? 'Other'))];
  const at = groups.indexOf('Skill Action');
  if (at < 0 || !groups.includes('Skill')) return groups;
  groups.splice(at, 1);
  groups.splice(groups.indexOf('Skill') + 1, 0, 'Skill Action');
  return groups;
}

/** The category the form shows, and its rolls. */
export function shownRolls(draft, rollables) {
  const groups = groupsOf(rollables).slice(0, 25);
  const group = groups.includes(draft.group) ? draft.group : groups[0];
  return { groups, group, inGroup: rollables.filter((r) => (r.group ?? 'Other') === group) };
}

/**
 * The form message. `players`: [{ discordId, name }] linked PCs; `rollables`: the picked player's rolls
 * (or every PC's, for everyone); `targets`: the scene's creatures.
 */
export function formPayload(draft, { players, rollables, targets }) {
  const id = `dr:rqf:${draft.id}`;
  const label = (k) => draft.labels[k] ?? rollables.find((r) => r.key === k)?.label ?? k;
  const kind = (k) => draft.groups?.[k] ?? rollables.find((r) => r.key === k)?.group;
  const targetToken = targets.find((t) => t.tokenId === draft.targetTokenId);
  const target = targetToken?.name;
  // An attack is against AC. With a target, attacks and skill actions use its AC/DC (nothing to set).
  const covered = coveredByTarget(draft, kind);
  const meas = measure(draft, kind);
  const note = (k) => {
    const attack = kind(k) === 'Attack';
    const parts = [
      covered(k) ? target && `vs ${target}'s ${targetNumber(targetToken, k, attack)}` : draft.dcs[k] !== undefined && meas(k) && setText(meas(k), draft.dcs[k]),
      draft.modifiers[k] && penalty(draft.modifiers[k]),
    ].filter(Boolean);
    return parts.length ? ` (${parts.join(', ')})` : '';
  };
  const rollText = draft.keys.length ? draft.keys.map((k) => `${label(k)}${note(k)}`).join(' · ') : '—';
  const open = openKeys(draft, kind);
  const coveredKeys = draft.keys.filter(covered);
  const fromTarget = coveredKeys.some((k) => kind(k) === 'Attack') ? (coveredKeys.some((k) => kind(k) !== 'Attack') ? 'AC/DC' : 'AC') : 'DC';
  // Mixed: each box in the pop-up says what it sets.
  const setLabel = !open.length && coveredKeys.length ? `${fromTarget} from target` : setButtonLabel(open.map(meas));
  const filtered = isFiltered(draft);
  const everyone = filtered ? 'Everyone here' : 'Everyone';
  const who = draft.playerId === '*' ? everyone : players.find((p) => p.discordId === draft.playerId)?.name ?? '—';
  const lines = [
    '**🎲 New roll request**',
    `Player: ${who}`,
    `Rolls: ${rollText}${draft.keys.length > 1 ? (draft.pickOne ? ' (they roll one)' : ' (they roll each)') : ''}`,
    ...(target ? [`Target: ${target}`] : []),
    ...(draft.playerId ? [] : ['Pick a player first.']),
  ];

  const rows = [
    row(
      select(
        `${id}:player`,
        'Who rolls?',
        [
          { label: everyone, value: '*' },
          ...playersShown(draft, players).slice(0, 23).map((p) => ({ label: cut(p.name), value: p.discordId })),
          ...(draft.here ? [filtered ? { label: 'Show all players…', value: '+all' } : { label: 'Only players here', value: '+here' }] : []),
        ].map((o) => ({ ...o, ...(o.value === draft.playerId ? { default: true } : {}) })),
      ),
    ),
  ];
  if (draft.playerId && rollables.length) {
    const { groups, group, inGroup } = shownRolls(draft, rollables);
    rows.push(row(select(`${id}:group`, 'Kind of roll', groups.map((g) => ({ label: cut(g), value: g, ...(g === group ? { default: true } : {}) })))));
    if (inGroup.length > 25) lines.push(`Only the first 25 ${group} rolls fit in the list.`);
    const options = inGroup
      .slice(0, 25)
      .map((r) => ({ label: cut(r.label), value: r.key, ...(draft.keys.includes(r.key) ? { default: true } : {}) }));
    // One attack per request: a second strike would be its own request.
    const max = group === ATTACK ? 1 : Math.min(MAX_ROLLS, options.length);
    const hint = group === ATTACK ? 'Attack: pick one' : `${group}: pick rolls (up to ${MAX_ROLLS} in all)`;
    rows.push(row(select(`${id}:rolls`, hint, options, { min_values: 0, max_values: max })));
  }
  if (targets.length) {
    const opts = [{ label: 'No target', value: '-' }, ...targets.slice(0, 24).map((t) => ({ label: cut(t.name), value: t.tokenId }))];
    rows.push(row(select(`${id}:target`, 'Target creature (attacks and skill actions)', opts.map((o) => ({ ...o, ...(o.value === (draft.targetTokenId ?? '-') && draft.targetTokenId ? { default: true } : {}) })))));
  }
  const ready = !!draft.playerId && draft.keys.length > 0;
  // Only secret checks picked: they're rolled secretly anyway, so the toggle can't turn that off.
  const alwaysSecret = draft.keys.length > 0 && draft.keys.every(secretCheck);
  rows.push(
    row(
      button(`${id}:dcs`, setLabel, 1, { disabled: !open.length, emoji: '🎯' }),
      button(`${id}:mods`, 'Modifiers', 1, { disabled: !draft.keys.length, emoji: '➕' }),
      button(`${id}:pickone`, `Pick one: ${draft.pickOne ? 'On' : 'Off'}`, draft.pickOne ? 3 : 2, { disabled: draft.keys.length < 2 && !draft.pickOne }),
      alwaysSecret
        ? button(`${id}:secret`, 'Secret: Always', 3, { disabled: true })
        : button(`${id}:secret`, `Secret: ${draft.secret ? 'On' : 'Off'}`, draft.secret ? 3 : 2),
      button(`${id}:send`, 'Send', 3, { disabled: !ready, emoji: '🎲' }),
    ),
  );
  return { content: lines.join('\n'), components: rows.slice(0, 5) };
}

const ATTACK = 'Attack';

/** "Set AC", "Set difficulty" or "Set DCs", for what the open rolls need. */
function setButtonLabel(measures) {
  if (measures.length && measures.every((m) => m === 'AC')) return 'Set AC';
  if (measures.length && measures.every(isDifficulty)) return 'Set difficulty';
  return 'Set DCs';
}

/**
 * The rolls menu replaced its category's picks: keep the others, add these (in menu order).
 * Returns { keys }, or { error } for more than MAX_ROLLS rolls or more than one attack.
 */
export function pickRolls(draft, rollables, picked) {
  const group = (k) => rollables.find((r) => r.key === k)?.group ?? 'Other';
  const current = groupsOf(rollables).includes(draft.group) ? draft.group : groupsOf(rollables)[0];
  const kept = draft.keys.filter((k) => group(k) !== current);
  const keys = [...kept, ...picked.filter((k) => !kept.includes(k))];
  if (keys.filter((k) => group(k) === ATTACK).length > 1) return { error: 'A request can have one attack.' };
  if (keys.length > MAX_ROLLS) return { error: 'A request can have up to four rolls. Remove one first.' };
  return { keys };
}

/** The "Set DCs" pop-up: one box per roll (empty = none, or the target's). Attacks get an AC box, Daggerheart a Difficulty, Draw Steel easy/medium/hard. */
export function dcModal(draft, labelOf, kindOf = () => undefined) {
  const keys = openKeys(draft, kindOf);
  const meas = measure(draft, kindOf);
  const all = keys.map(meas);
  const title = all.every((m) => m === 'AC') ? 'Hidden AC' : all.every(isDifficulty) ? 'Hidden difficulty' : all.includes('AC') ? 'Hidden DC / AC' : 'Hidden DCs';
  return {
    title,
    custom_id: `dr:rqfdc:${draft.id}`,
    components: keys.map((k, idx) => {
      const level = meas(k) === 'Level';
      return row({
        type: 4,
        custom_id: `dc${idx}`,
        label: cut(`${level ? 'Difficulty' : meas(k)}: ${labelOf(k)}`, 45),
        style: 1,
        required: false,
        max_length: level ? 6 : 2,
        ...(level ? { placeholder: 'easy, medium or hard' } : {}),
        ...(draft.dcs[k] !== undefined ? { value: String(draft.dcs[k]) } : {}),
      });
    }),
  };
}

/** The "Modifiers" pop-up: a situational bonus or penalty per roll (empty = none). */
export function modifierModal(draft, labelOf) {
  return {
    title: 'Modifiers',
    custom_id: `dr:rqfmod:${draft.id}`,
    components: draft.keys.map((k, idx) =>
      row({
        type: 4,
        custom_id: `mod${idx}`,
        label: cut(labelOf(k), 45),
        style: 1,
        required: false,
        max_length: 3,
        placeholder: 'e.g. 2 or -1',
        ...(draft.modifiers[k] ? { value: String(draft.modifiers[k]) } : {}),
      }),
    ),
  };
}

/** The pop-up's answers as { key: modifier }, or an error message. */
export function readModifiers(draft, valueOf) {
  const modifiers = {};
  for (const [idx, k] of draft.keys.entries()) {
    const n = readModifier(valueOf(`mod${idx}`));
    if (n === null) return { error: 'Each modifier must be a number from -20 to 20 (or empty).' };
    if (n) modifiers[k] = n;
  }
  return { modifiers };
}

/** The pop-up's answers as { key: dc }, or an error message. */
export function readDcs(draft, valueOf, kindOf = () => undefined) {
  const dcs = {};
  const meas = measure(draft, kindOf);
  for (const [idx, k] of openKeys(draft, kindOf).entries()) {
    const raw = String(valueOf(`dc${idx}`) ?? '').trim();
    if (!raw) continue;
    if (meas(k) === 'Level') {
      const level = LEVELS[raw.toLowerCase()];
      if (!level) return { error: 'Difficulty must be easy, medium or hard (or empty).' };
      dcs[k] = level;
      continue;
    }
    if (!/^\d{1,2}$/.test(raw)) return { error: `Each ${meas(k) === 'Difficulty' ? 'Difficulty' : 'DC'} must be a number from 0 to 99 (or empty).` };
    dcs[k] = Number(raw);
  }
  return { dcs };
}
