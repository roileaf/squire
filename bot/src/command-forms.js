// Forms for the slash commands (no options): pop-ups for /r, /target and /hero, and private form
// messages for /roll and /kingdom. A form's picks become the command's option values, so the command
// code runs as if the options had been typed.
import { groupsOf } from './request-form.js';
import { penalty } from './rules.js';
import { secretCheck } from './skill-actions.js';

export const MODE_LABELS = { advantage: 'Advantage', disadvantage: 'Disadvantage', edge: 'Edge', bane: 'Bane', 'double-edge': 'Double Edge', 'double-bane': 'Double Bane' };

const cut = (s, n = 100) => String(s).slice(0, n);
const row = (...components) => ({ type: 1, components });
const select = (custom_id, placeholder, options, extra = {}) => ({ type: 3, custom_id, placeholder: cut(placeholder, 150), options, ...extra });
const button = (custom_id, label, style, { disabled = false, emoji } = {}) => ({ type: 2, style, label, custom_id, disabled, ...(emoji ? { emoji: { name: emoji } } : {}) });
/** A modal field: a label with a text input or a menu inside. */
const field = (label, component, description) => ({ type: 18, label: cut(label, 45), ...(description ? { description: cut(description, 100) } : {}), component });
const text = (custom_id, { value, ...extra } = {}) => ({ type: 4, custom_id, style: 1, required: false, ...extra, ...(value !== undefined && value !== null && value !== '' ? { value: String(value) } : {}) });
const choice = (label, value, current) => ({ label: cut(label), value, ...(value === current ? { default: true } : {}) });
const yesNo = (custom_id, yesLabel, on) => select(custom_id, yesLabel, [choice('No', 'no', on ? 'yes' : 'no'), choice(yesLabel, 'yes', on ? 'yes' : 'no')]);

// --- /r, /target, /hero: one pop-up each ---

export function diceModal() {
  return {
    title: 'Roll dice',
    custom_id: 'dr:fdice',
    components: [
      field('Dice formula', text('formula', { required: true, max_length: 100, placeholder: '2d6+3, 4d6kh3, 1d20+5' })),
      field('Who sees the result', yesNo('secret', 'Only the GM (secret)', false)),
    ],
  };
}

/** `targets`: the scene's creatures [{ tokenId, name, offGuard }]; `current`: the thread's target token id. */
export function targetModal(targets, current = null) {
  return {
    title: 'Target',
    custom_id: 'dr:ftarget',
    components: [
      field(
        'Creature attacks here are against',
        select('target', 'Pick a creature', [
          choice('No target (clear it)', 'clear', current ?? 'clear'),
          ...targets.slice(0, 24).map((t) => choice(`${t.name}${t.offGuard ? ' (off-guard)' : ''}`, t.tokenId, current)),
        ]),
      ),
      field('Off-guard', yesNo('offguard', 'Off-guard (flanked, can\'t see…)', false), 'Treat it as off-guard'),
    ],
  };
}

/** `players`: linked PCs [{ discordId, name }]. */
export function heroModal(players) {
  const amounts = [
    ['Give 1', '1'],
    ['Give 2', '2'],
    ['Give 3', '3'],
    ['Take 1 away', '-1'],
    ['Take 2 away', '-2'],
    ['Take 3 away', '-3'],
  ];
  return {
    title: 'Hero Points',
    custom_id: 'dr:fhero',
    components: [
      field('Who', select('player', 'Pick a character', players.slice(0, 25).map((p) => choice(p.name, p.discordId)))),
      field('How many', select('amount', 'Give 1', amounts.map(([l, v]) => choice(l, v, '1')))),
    ],
  };
}

/** A pop-up's answers: text boxes and menus (first value). */
export const modalValue = (i, name) => {
  try {
    const v = i.fields.getStringSelectValues?.(name);
    if (v !== undefined) return Array.isArray(v) ? v[0] ?? null : v;
  } catch {
    /* not a menu */
  }
  try {
    return i.fields.getTextInputValue(name);
  } catch {
    return null;
  }
};

// --- /roll ---

export function newRollDraft({ id, userId, worldId, gm, actor = null }) {
  return { id, type: 'roll', userId, worldId, gm, actor, group: null, key: null, mode: null, modePicked: false, variant: 0, target: null, modifier: 0, dc: null, initiative: false, secret: false };
}

/** Rolls that can be against a creature (or a PC, for a creature or a heal). */
export const targetable = (r) => !!r && (r.group === 'Attack' || !!r.skillAction || r.rule === 'damage' || String(r.key).startsWith('spell:'));

/** Options menu entries for a roll: its modes ("mode:edge") and attack variants ("variant:1"). */
function optionEntries(r) {
  const base = Number(r.mod) || 0;
  const modes = (r.modes ?? []).map((m) => ({ label: MODE_LABELS[m] ?? m, value: `mode:${m}` }));
  const variants = r.variants?.length
    ? [{ label: `Normal (${penalty(base)})`, value: 'variant:0' }, ...r.variants.map((v, idx) => ({ label: `${v.label} (${penalty(Number(v.mod) - base)}) → ${penalty(Number(v.mod))}`, value: `variant:${idx + 1}` }))]
    : [];
  return { modes, variants };
}

/** What the roll form says the roll will be: "Strike (Longsword) · MAP 2 · vs Goblin · +2". */
function rollSummary(draft, r, targets, auto) {
  if (!r) return '—';
  const variant = draft.variant > 0 ? r.variants?.[draft.variant - 1]?.label : null;
  const target = draft.target ? targets.find((t) => t.value === draft.target)?.label : null;
  const mode = effectiveMode(draft, auto);
  const autoText = !draft.modePicked && auto ? ` (${auto.reason})` : '';
  return [
    r.label,
    variant,
    mode ? `${MODE_LABELS[mode] ?? mode}${autoText}` : autoText ? `Normal${autoText}` : null,
    target ? `vs ${target}` : null,
    draft.modifier ? penalty(draft.modifier) : null,
    draft.dc !== null && draft.dc !== undefined ? `DC ${draft.dc}` : null,
    draft.initiative ? 'as initiative' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The roll's mode: the player's pick, or else the one conditions give (`auto`, 5e). */
const effectiveMode = (draft, auto) => (draft.modePicked ? draft.mode : auto?.mode ?? null);

/** The Recent entry of the roll form's "Kind of roll" menu. */
export const RECENT = '__recent';

/** The GM's "who rolls" step: characters and scene creatures in two menus of up to 25 each. */
function whoRollsPayload(id, actors) {
  const pcs = actors.filter((o) => !String(o.value).startsWith('npc:'));
  const creatures = actors.filter((o) => String(o.value).startsWith('npc:'));
  const lines = ['**🎲 Roll**', 'Who rolls? Pick a character, or a creature on the scene.'];
  if (pcs.length > 25) lines.push('Only the first 25 characters fit in the list.');
  if (creatures.length > 25) lines.push('Only the first 25 creatures on the scene fit in the list.');
  const rows = [];
  if (pcs.length) rows.push(row(select(`${id}:actor`, 'A character', pcs.slice(0, 25).map((o) => choice(o.label, o.value)))));
  if (creatures.length) rows.push(row(select(`${id}:creature`, 'A creature on the scene', creatures.slice(0, 25).map((o) => choice(o.label, o.value)))));
  rows.push(row(button(`${id}:cancel`, 'Cancel', 4)));
  return { content: lines.join('\n'), components: rows };
}

/** The "Kind of roll" entries, the one shown (Recent first, until another is picked), and its rolls. */
export function shownRollChoices(draft, { rollables, recent = [] }) {
  const r = rollables.find((x) => x.key === draft.key);
  const recentRolls = recent.map((k) => rollables.find((x) => x.key === k)).filter(Boolean).slice(0, 5);
  const groups = [...(recentRolls.length ? [RECENT] : []), ...groupsOf(rollables)].slice(0, 25);
  const onRecent = recentRolls.length && (!r || recentRolls.includes(r));
  const group = groups.includes(draft.group) ? draft.group : onRecent ? RECENT : r ? r.group ?? 'Other' : groups[0];
  return { groups, group, inGroup: group === RECENT ? recentRolls : rollables.filter((x) => (x.group ?? 'Other') === group) };
}

/**
 * The /roll form. `data`: actorName, actors (GM's choices of who rolls: [{ value, label }]),
 * rollables (the roller's rolls), targets (for the picked roll: [{ value, label }]),
 * recent (keys of the roller's last rolls with this character, newest first).
 */
export function rollFormPayload(draft, { actorName = null, actors = [], rollables = [], targets = [], recent = [], auto = null }) {
  const id = `dr:f:${draft.id}`;
  if (draft.gm && !draft.actor) return whoRollsPayload(id, actors);
  const r = rollables.find((x) => x.key === draft.key);
  // A secret check (Sense Motive, Lie) is rolled secretly anyway: the toggle shows that and can't turn it off.
  const alwaysSecret = !!r && secretCheck(r.key);
  const lines = ['**🎲 Roll**', `Rolling as: ${actorName ?? '—'}`, `Roll: ${rollSummary(draft, r, targets, auto)}${draft.secret || alwaysSecret ? ' 🤫' : ''}`];
  const rows = [];
  if (!rollables.length) lines.push('No rolls are synced for this character yet. The GM may need to open Foundry so it can sync.');
  else {
    const { groups, group, inGroup } = shownRollChoices(draft, { rollables, recent });
    const groupLabel = (g) => (g === RECENT ? '⭐ Recent (your last rolls)' : g);
    rows.push(row(select(`${id}:group`, 'Kind of roll', groups.map((g) => choice(groupLabel(g), g, group)))));
    if (inGroup.length > 25) lines.push(`Only the first 25 ${group} rolls fit in the list.`);
    const keyLabel = (x) => (group === RECENT && (x.group ?? 'Other') !== x.label ? `${x.label} (${x.group ?? 'Other'})` : x.label);
    rows.push(row(select(`${id}:key`, `${group === RECENT ? 'Recent' : group}: pick a roll`, inGroup.slice(0, 25).map((x) => choice(keyLabel(x), x.key, draft.key)))));
    if (r) {
      const { modes, variants } = optionEntries(r);
      if (modes.length || variants.length) {
        const mode = effectiveMode(draft, auto);
        const picked = [mode ? `mode:${mode}` : null, draft.variant > 0 ? `variant:${draft.variant}` : null];
        const options = [...variants, ...modes].slice(0, 25).map((o) => ({ ...o, label: cut(o.label), ...(picked.includes(o.value) ? { default: true } : {}) }));
        const hint = [variants.length ? 'MAP' : null, modes.length ? modes.map((m) => m.label).slice(0, 2).join(', ') : null].filter(Boolean).join(' / ');
        rows.push(row(select(`${id}:opts`, `Options: ${hint}`, options, { min_values: 0, max_values: (modes.length ? 1 : 0) + (variants.length ? 1 : 0) })));
      }
      if (targets.length) {
        rows.push(row(select(`${id}:target`, 'Target (optional)', [choice('No target', '-', draft.target ?? '-'), ...targets.slice(0, 24).map((t) => choice(t.label, t.value, draft.target))])));
      }
    }
  }
  rows.push(
    row(
      button(`${id}:go`, 'Roll', 3, { disabled: !r, emoji: '🎲' }),
      button(`${id}:more`, draft.gm ? 'Modifier / DC…' : 'Modifier…', 2, { disabled: !r }),
      alwaysSecret
        ? button(`${id}:secret`, 'Secret: Always', 3, { disabled: true })
        : button(`${id}:secret`, `Secret: ${draft.secret ? 'On' : 'Off'}`, draft.secret ? 3 : 2),
      ...(draft.gm ? [button(`${id}:actor`, 'Change roller', 2)] : []),
      button(`${id}:cancel`, 'Cancel', 4),
    ),
  );
  return { content: lines.join('\n'), components: rows.slice(0, 5) };
}

/** The roll form's "Modifier…" pop-up: modifier, and for GMs a DC; initiative. */
export function rollMoreModal(draft) {
  return {
    title: 'Roll options',
    custom_id: `dr:fm:${draft.id}`,
    components: [
      field('Modifier', text('modifier', { max_length: 3, placeholder: 'e.g. 2 or -1', value: draft.modifier || '' }), 'Extra situational bonus or penalty'),
      ...(draft.gm ? [field('DC', text('dc', { max_length: 2, placeholder: 'Judge the roll against this DC', value: draft.dc ?? '' }))] : []),
      field('Initiative', yesNo('initiative', 'Use as initiative', draft.initiative), 'Sets it in the Foundry combat tracker'),
    ],
  };
}

/** A modifier box: "", "2", "+2", "-1" (−20…20). Returns a number, or null when it isn't one. */
export function readModifier(raw) {
  const s = String(raw ?? '').trim().replace('−', '-');
  if (!s) return 0;
  if (!/^[+-]?\d{1,2}$/.test(s)) return null;
  const n = Number(s);
  return n >= -20 && n <= 20 ? n : null;
}

/** The roll form's picks as /roll option values. */
export function rollValues(draft) {
  const [kind, ref] = String(draft.actor ?? 'me').split(/:(.*)/);
  return {
    what: draft.key,
    ...(kind === 'pc' ? { pc: ref } : kind === 'npc' ? { npc: ref } : {}),
    // A picked mode, or a picked normal roll ("none"); unpicked, /roll applies the conditions' mode.
    ...(draft.modePicked ? { mode: draft.mode ?? 'none' } : draft.mode ? { mode: draft.mode } : {}),
    ...(draft.variant > 0 ? { variant: String(draft.variant) } : {}),
    ...(draft.modifier ? { modifier: draft.modifier } : {}),
    ...(draft.target ? { target: draft.target } : {}),
    ...(draft.initiative ? { initiative: true } : {}),
    ...(draft.dc !== null && draft.dc !== undefined ? { dc: draft.dc } : {}),
    secret: !!draft.secret,
  };
}

// --- /kingdom ---

export function newKingdomDraft({ id, userId, worldId, gm }) {
  return { id, type: 'kingdom', userId, worldId, gm, view: 'hub', phase: null, activity: null, skill: null, group: null, event: null, leader: null, modifier: 0, secret: false };
}

const PHASE_NAMES = { leadership: 'Leadership', region: 'Region', civic: 'Civic', commerce: 'Commerce', army: 'Army', upkeep: 'Upkeep', event: 'Event' };
export const phaseName = (p) => PHASE_NAMES[p] ?? (p ? String(p)[0].toUpperCase() + String(p).slice(1) : 'Other');

/** The /kingdom menu: buttons for each step (the GM's on a second row). */
export function kingdomHubPayload(draft, { kingdomName = 'Kingdom' } = {}) {
  const id = `dr:f:${draft.id}`;
  const rows = [
    row(
      button(`${id}:sub:status`, 'Status', 2, { emoji: '👑' }),
      button(`${id}:view:roll`, 'Activity check', 1, { emoji: '🎲' }),
      button(`${id}:view:eventroll`, 'Event check', 1, { emoji: '⚡' }),
      button(`${id}:sub:turn`, 'Turn tracker', 2),
      button(`${id}:cancel`, 'Cancel', 4),
    ),
  ];
  if (draft.gm) {
    rows.push(
      row(
        button(`${id}:sub:collect`, 'Collect', 2),
        button(`${id}:sub:upkeep`, 'Upkeep', 2),
        button(`${id}:sub:event`, 'Event', 2),
        button(`${id}:sub:endturn`, 'End turn', 4),
      ),
    );
  }
  return { content: `**👑 ${kingdomName}**\nWhat do you want to do?${draft.gm ? ' (Second row: GM turn steps.)' : ''}`, components: rows };
}

/**
 * An activity or event check. `data`: activities [{ value, label, phase, needsGroup }] (with a check),
 * skills [{ value, label }] for the picked activity/event, groups [{ value, label }], events [{ value, label }],
 * leaderName (who rolls, as shown).
 */
export function kingdomCheckPayload(draft, { activities = [], skills = [], groups = [], events = [], leaderName = null }) {
  const id = `dr:f:${draft.id}`;
  const rows = [];
  const event = draft.view === 'eventroll';
  const lines = [`**${event ? '⚡ Event check' : '🎲 Activity check'}**`];
  let picked = null;
  if (event) {
    picked = events.find((e) => e.value === draft.event);
    lines.push(`Event: ${picked?.label ?? '—'}`);
    if (!events.length) lines.push('No event to roll for this turn.');
    else rows.push(row(select(`${id}:event`, 'Which event?', events.slice(0, 25).map((e) => choice(e.label, e.value, draft.event)))));
  } else {
    const phases = [...new Set(activities.map((a) => a.phase))];
    picked = activities.find((a) => a.value === draft.activity);
    const phase = phases.includes(draft.phase) ? draft.phase : picked?.phase ?? phases[0];
    lines.push(`Activity: ${picked?.label ?? '—'}`);
    if (!activities.length) lines.push('No kingdom activities are synced.');
    else {
      if (phases.length > 1) rows.push(row(select(`${id}:phase`, 'Phase', phases.slice(0, 25).map((p) => choice(phaseName(p), p, phase)))));
      rows.push(row(select(`${id}:activity`, `${phaseName(phase)} activity`, activities.filter((a) => a.phase === phase).slice(0, 25).map((a) => choice(a.label, a.value, draft.activity)))));
    }
  }
  const skill = skills.find((s) => s.value === draft.skill);
  if (picked) {
    lines.push(`Skill: ${skill?.label ?? '—'}`);
    if (skills.length) rows.push(row(select(`${id}:skill`, 'Kingdom skill', skills.slice(0, 25).map((s) => choice(s.label, s.value, draft.skill)))));
    else lines.push(event ? "The kingdom can't use any skill for this event's stage." : "The kingdom can't use any skill for this activity.");
  }
  const group = groups.find((g) => g.value === draft.group);
  if (!event && picked?.needsGroup) {
    lines.push(`Group: ${group?.label ?? '—'}`);
    if (groups.length) rows.push(row(select(`${id}:group`, 'The group you negotiate with', groups.slice(0, 25).map((g) => choice(g.label, g.value, draft.group)))));
  }
  lines.push(`Leader: ${leaderName ?? 'the role your character holds'}${draft.modifier ? ` · Modifier ${penalty(draft.modifier)}` : ''}${draft.secret ? ' · 🤫 Secret' : ''}`);
  const ready = !!picked && !!skill && (event || !picked.needsGroup || !!group);
  rows.push(
    row(
      button(`${id}:go`, 'Roll', 3, { disabled: !ready, emoji: '🎲' }),
      button(`${id}:more`, 'Leader / modifier…', 2),
      button(`${id}:secret`, `Secret: ${draft.secret ? 'On' : 'Off'}`, draft.secret ? 3 : 2),
      button(`${id}:back`, 'Back', 2),
    ),
  );
  return { content: lines.join('\n'), components: rows.slice(0, 5) };
}

/** The check's "Leader / modifier…" pop-up. `leaders`: [{ value, label }] (filled roles). */
export function kingdomMoreModal(draft, leaders) {
  return {
    title: 'Check options',
    custom_id: `dr:fm:${draft.id}`,
    components: [
      field('Leader', select('leader', 'The role your character holds', [choice('The role my character holds', '-', draft.leader ?? '-'), ...leaders.slice(0, 24).map((l) => choice(l.label, l.value, draft.leader))])),
      field('Modifier', text('modifier', { max_length: 3, placeholder: 'e.g. 2 or -1', value: draft.modifier || '' }), 'Extra situational bonus or penalty'),
    ],
  };
}

/** The check form's picks as /kingdom option values. */
export function kingdomValues(draft) {
  const common = { ...(draft.leader ? { leader: draft.leader } : {}), ...(draft.modifier ? { modifier: draft.modifier } : {}), secret: !!draft.secret };
  if (draft.view === 'eventroll') return { __sub: 'eventroll', event: draft.event, skill: draft.skill, ...common };
  return { __sub: 'roll', activity: draft.activity, skill: draft.skill, ...(draft.group !== null && draft.group !== undefined ? { group: draft.group } : {}), ...common };
}
