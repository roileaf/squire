// A character in a few plain lines, for the assistant when it is asked outside Foundry. No biography and no notes.

const MAX_CHARS = 6000;
const LINE_CHARS = 1400;
const GEAR = new Set(['weapon', 'armor', 'shield', 'equipment', 'consumable', 'treasure', 'backpack', 'ammo', 'tool', 'loot', 'container']);

const plain = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v);
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Level, health, conditions, languages, gear, spells and feats of an actor; '' when there is nothing to tell. */
export function sheetText(actor) {
  const sys = actor?.system ?? {};
  const items = [...(actor?.items ?? [])];
  const named = (...types) => items.filter((i) => types.includes(i.type)).map((i) => i.name);
  const level = plain(sys.details?.level);
  const hp = sys.attributes?.hp;
  const withNumber = (item, n) => (n != null && n !== '' ? `${item.name} ${n}` : item.name);
  const lists = [
    ['Conditions', items.filter((i) => i.type === 'condition').map((i) => withNumber(i, plain(i.system?.value)))],
    ['Languages', [...(sys.details?.languages?.value ?? sys.traits?.languages?.value ?? [])]],
    ['Gear', items.filter((i) => GEAR.has(i.type)).map((i) => (i.system?.quantity > 1 ? `${i.name} x${i.system.quantity}` : i.name))],
    ['Spells', items.filter((i) => i.type === 'spell').map((i) => {
      const rank = i.system?.location?.heightenedLevel ?? plain(i.system?.level);
      return rank != null ? `${i.name} (${rank})` : i.name;
    })],
    ['Feats and features', named('feat', 'action')],
  ];
  const lines = [
    [level != null ? `Level ${level}` : '', ...named('ancestry', 'race'), ...named('class')].filter(Boolean).join(', '),
    hp?.value != null ? `HP ${hp.value}${hp.max != null ? `/${hp.max}` : ''}${hp.temp ? `, ${hp.temp} temporary` : ''}` : '',
    ...lists.map(([title, list]) => (list.length ? cut(`${title}: ${list.join(', ')}`, LINE_CHARS) : '')),
  ];
  return cut(lines.filter(Boolean).join('\n'), MAX_CHARS);
}
