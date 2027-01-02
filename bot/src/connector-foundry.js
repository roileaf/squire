import { normalize } from './search.js';

// What the bot already has from Foundry, for a question asked in Claude's apps: nobody has to have Foundry open.
// Journals are not on the bot, so they can't be in here.

const MAX_RULES = 5;
const RULE_CHARS = 1500;
const MAX_MODIFIERS = 50;

const stamp = (iso) => (iso ? `, as of ${String(iso).slice(0, 16).replace('T', ' ')} UTC` : '');
const signed = (n) => (n < 0 ? String(n) : `+${n}`);

function characterText(actor) {
  const hero = actor.heroPoints;
  const modifiers = (actor.rollables ?? []).filter((r) => Number.isFinite(r.mod)).slice(0, MAX_MODIFIERS);
  return [
    `### ${actor.name}`,
    [actor.ac != null && `AC ${actor.ac}`, hero && `${hero.label ?? 'Hero Points'} ${hero.value}/${hero.max}`].filter(Boolean).join(', '),
    actor.sheet,
    modifiers.length && `Modifiers: ${modifiers.map((r) => `${r.label} ${signed(r.mod)}`).join(', ')}`,
  ].filter(Boolean).join('\n');
}

function sceneText(scene) {
  const counts = new Map();
  for (const t of scene.tokens ?? []) {
    const name = t.gmName || t.name;
    if (name && name !== '?') counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const there = [...counts].map(([name, n]) => (n > 1 ? `${name} x${n}` : name)).join(', ');
  return there ? `${scene.name}\nOn the map: ${there}` : scene.name;
}

/** Entries the question names in full. One-word names ("Heal", "Door") are everyday words too often. */
function namedRules(entries, question) {
  const asked = ` ${normalize(question)} `;
  const found = [];
  for (const entry of entries ?? []) {
    if (!entry.text || !/[\s-]/.test(entry.name)) continue;
    const name = normalize(entry.name);
    if (name.includes(' ') && asked.includes(` ${name} `)) found.push(entry);
  }
  return found.sort((a, b) => b.name.length - a.name.length).slice(0, MAX_RULES);
}

/** The context of a question, as the assistant takes it; undefined when Foundry never synced. */
export function foundryContext({ snapshot, scene, entries, question }) {
  if (!snapshot) return undefined;
  const sections = [];
  if (snapshot.actors?.length) sections.push({ title: `Player characters (from Foundry${stamp(snapshot.syncedAt)})`, text: snapshot.actors.map(characterText).join('\n\n') });
  if (scene) sections.push({ title: `Scene (from Foundry${stamp(scene.syncedAt)})`, text: sceneText(scene) });
  const rules = namedRules(entries, question);
  if (rules.length) {
    sections.push({
      title: 'Rules named in the question',
      text: rules.map((e) => `${e.name}${e.type ? ` (${e.type})` : ''}\n${e.text.slice(0, RULE_CHARS)}`).join('\n\n'),
    });
  }
  return { world: { title: snapshot.worldTitle, system: snapshot.system }, sections };
}
