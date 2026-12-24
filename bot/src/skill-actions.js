// PF2e skill actions rolled against a creature's DC (10 + its save or Perception modifier).
// effects[degree]: what happens on critical failure (0) … critical success (3). `target` conditions
// go on the creature, `self` conditions on the one who rolled. `secret`: PF2e secret checks; only the GM sees the result.

const prone = [{ slug: 'prone' }];
const none = { text: 'No effect' };

export const SKILL_ACTIONS = [
  {
    slug: 'demoralize',
    label: 'Demoralize',
    skill: 'intimidation',
    vs: 'will',
    effects: [none, none, { text: 'Frightened 1', target: [{ slug: 'frightened', value: 1 }] }, { text: 'Frightened 2', target: [{ slug: 'frightened', value: 2 }] }],
    note: 'Then temporarily immune to your Demoralize for 10 minutes',
  },
  {
    slug: 'feint',
    label: 'Feint',
    skill: 'deception',
    vs: 'perception',
    effects: [
      { text: "You're off-guard against its melee attacks until the end of your next turn", self: [{ slug: 'off-guard' }] },
      none,
      { text: 'Off-guard against your next melee attack this turn', target: [{ slug: 'off-guard' }] },
      { text: 'Off-guard against your melee attacks until the end of your next turn', target: [{ slug: 'off-guard' }] },
    ],
  },
  {
    slug: 'trip',
    label: 'Trip',
    skill: 'athletics',
    vs: 'reflex',
    attack: true,
    effects: [{ text: 'You fall prone', self: prone }, none, { text: 'Falls prone', target: prone }, { text: 'Falls prone and takes 1d6 bludgeoning damage', target: prone }],
  },
  {
    slug: 'grapple',
    label: 'Grapple',
    skill: 'athletics',
    vs: 'fortitude',
    attack: true,
    effects: [
      { text: 'It can grab you, or you fall prone' },
      { text: 'No effect (a grab you had ends)' },
      { text: 'Grabbed', target: [{ slug: 'grabbed' }] },
      { text: 'Restrained', target: [{ slug: 'restrained' }] },
    ],
  },
  {
    slug: 'shove',
    label: 'Shove',
    skill: 'athletics',
    vs: 'fortitude',
    attack: true,
    effects: [{ text: 'You fall prone', self: prone }, none, { text: 'Pushed back 5 feet (you can follow)' }, { text: 'Pushed back up to 10 feet (you can follow)' }],
  },
  {
    slug: 'reposition',
    label: 'Reposition',
    skill: 'athletics',
    vs: 'fortitude',
    attack: true,
    effects: [{ text: 'It can move you up to 5 feet' }, none, { text: 'Moved 5 feet' }, { text: 'Moved up to 10 feet' }],
  },
  {
    slug: 'disarm',
    label: 'Disarm',
    skill: 'athletics',
    vs: 'reflex',
    attack: true,
    effects: [
      { text: "You're off-guard until the start of your next turn", self: [{ slug: 'off-guard' }] },
      none,
      { text: '−2 to attacks and checks with the item until the start of your next turn' },
      { text: 'Drops the item' },
    ],
  },
  {
    slug: 'tumble-through',
    label: 'Tumble Through',
    skill: 'acrobatics',
    vs: 'reflex',
    effects: [{ text: 'Movement ends; you may fall prone' }, { text: 'Movement ends' }, { text: 'Move through its space (difficult terrain)' }, { text: 'Move through its space (difficult terrain)' }],
  },
  {
    slug: 'create-a-diversion',
    label: 'Create a Diversion',
    skill: 'deception',
    vs: 'perception',
    effects: [
      none,
      { text: "No effect; it's aware you tried to trick it" },
      { text: "Hidden from it until the end of your turn (or until you do something other than Step, Hide or Sneak); it's off-guard against your next attack" },
      { text: "Hidden from it until the end of your turn (or until you do something other than Step, Hide or Sneak); it's off-guard against your next attack" },
    ],
    note: 'Either way, it gets +4 against your Create a Diversion for 1 minute',
  },
  {
    slug: 'steal',
    label: 'Steal',
    skill: 'thievery',
    vs: 'perception',
    effects: [{ text: 'You fail and it notices' }, { text: 'You fail and it notices' }, { text: 'You take the item unnoticed' }, { text: 'You take the item unnoticed' }],
    note: 'The GM decides whether a creature in combat or on guard can be stolen from',
  },
  ...['athletics', 'acrobatics'].map((skill) => ({
    slug: `escape-${skill}`,
    label: 'Escape',
    skill,
    vs: 'athletics', // the grabber's Athletics DC (or the effect's escape DC: the GM sets it)
    attack: true,
    effects: [
      { text: "You don't get free and can't try to Escape again until your next turn" },
      { text: 'You stay grabbed or restrained' },
      { text: 'Free of grabbed, immobilized and restrained from that creature' },
      { text: 'Free of grabbed, immobilized and restrained from that creature, and you may Stride 5 feet' },
    ],
  })),
  {
    slug: 'lie',
    label: 'Lie',
    skill: 'deception',
    vs: 'perception',
    secret: true,
    effects: [
      { text: "It doesn't believe you, and gets +4 against your lies for the rest of the conversation" },
      { text: "It doesn't believe you, and gets +4 against your lies for the rest of the conversation" },
      { text: 'It believes you' },
      { text: 'It believes you' },
    ],
    note: 'Usually rolled against everyone listening',
  },
  {
    slug: 'sense-motive',
    label: 'Sense Motive',
    skill: 'perception',
    vs: 'deception',
    secret: true,
    effects: [
      { text: 'You get the wrong idea about its intentions' },
      { text: "If it's deceiving you, you believe what it wants you to; otherwise it seems to be behaving normally" },
      { text: "You can tell whether it's behaving normally, but not what it intends or what it lied about" },
      { text: 'You learn its true intentions and get a solid idea of any lies it told' },
    ],
    note: "Can't be tried again on the same creature for a while",
  },
  {
    slug: 'make-an-impression',
    label: 'Make an Impression',
    skill: 'diplomacy',
    vs: 'will',
    effects: [{ text: 'Its attitude worsens one step' }, none, { text: 'Its attitude improves one step' }, { text: 'Its attitude improves two steps' }],
    note: 'Takes at least 1 minute of conversation',
  },
  {
    slug: 'bon-mot',
    label: 'Bon Mot',
    skill: 'diplomacy',
    vs: 'will',
    feat: 'bon-mot',
    effects: [
      { text: 'You take a −2 status penalty to Perception and Will saves for 1 minute' },
      none,
      { text: 'It takes a −2 status penalty to Perception and Will saves for 1 minute' },
      { text: 'It takes a −3 status penalty to Perception and Will saves for 1 minute' },
    ],
    note: 'It can end the penalty early with a retort (Diplomacy vs your Will DC)',
  },
];

const SAVES = new Set(['fortitude', 'reflex', 'will']);
/** The target's rollable whose DC (10 + mod) the action is rolled against. */
export const defenseKey = (action) => (action.vs === 'perception' ? 'perception' : SAVES.has(action.vs) ? `save:${action.vs}` : `skill:${action.vs}`);

const BY_SLUG = new Map(SKILL_ACTIONS.map((a) => [a.slug, a]));
export const skillAction = (slug) => BY_SLUG.get(slug) ?? null;

/** Whether a rollable key ("action:sense-motive") is a PF2e secret check, always rolled secretly. */
export const secretCheck = (key) => String(key ?? '').startsWith('action:') && !!skillAction(String(key).slice(7))?.secret;

/** "frightened" + 2 → "Frightened 2" */
export const conditionName = ({ slug, value }) =>
  `${slug
    .split('-')
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('-')}${value ? ` ${value}` : ''}`;

/** The effect for a judged roll, or null. */
export function actionEffect(roll) {
  const action = skillAction(roll.skillAction);
  if (!action || roll.degree === undefined || roll.degree === null) return null;
  return action.effects[roll.degree] ?? null;
}

/** Skill action rollables for a PF2e actor, from its skill checks or Perception (attack actions get MAP; feat actions need the feat). */
export function skillActionRollables(rollables, actor = {}) {
  const out = [];
  const feats = new Set(actor?.feats ?? []);
  for (const action of SKILL_ACTIONS) {
    if (action.feat && !feats.has(action.feat)) continue;
    const key = action.skill === 'perception' ? 'perception' : `skill:${action.skill}`;
    const skill = rollables.find((r) => r.key === key && r.rule === 'pf2e-degrees');
    if (!skill) continue;
    const mod = Number(skill.mod) || 0;
    out.push({
      key: `action:${action.slug}`,
      label: `${action.label} (${skill.label})`,
      group: 'Skill Action',
      dice: 'd20',
      mod,
      rule: 'pf2e-degrees',
      modes: [],
      ...(action.attack ? { variants: [{ label: 'MAP 2', mod: mod - 5 }, { label: 'MAP 3', mod: mod - 10 }] } : {}),
      skillAction: action.slug,
    });
  }
  return out;
}
