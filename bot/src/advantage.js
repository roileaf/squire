// D&D 5e: advantage/disadvantage that conditions give a roll, worked out before the roll so the
// /roll form can pre-pick it and the bot's own rolls (area saves, requests) use it.

const ATTACKER = { blinded: -1, frightened: -1, poisoned: -1, prone: -1, restrained: -1, invisible: 1 };
const TARGET = { blinded: 1, paralyzed: 1, petrified: 1, restrained: 1, stunned: 1, unconscious: 1, invisible: -1 };

const title = (s) => String(s).replace(/(^|[\s-])\w/g, (c) => c.toUpperCase());
const statusesOf = (who) => (Array.isArray(who?.statuses) ? who.statuses : []);

/**
 * The mode conditions give this roll: { mode: 'advantage' | 'disadvantage' | null, reason } or null
 * when nothing applies. `rollable.defaultMode` is what the system itself worked out for checks, saves
 * and initiative; attacks look at the attacker's and the target's conditions. Advantage and
 * disadvantage together cancel (mode null, with the reason saying so).
 */
export function autoMode(rollable, attacker = null, target = null) {
  if (!rollable || !(rollable.modes ?? []).includes('advantage')) return null;
  const adv = [];
  const dis = [];
  if (rollable.group === 'Attack') {
    for (const s of statusesOf(attacker)) {
      if (ATTACKER[s] === 1) adv.push(title(s));
      else if (ATTACKER[s] === -1) dis.push(title(s));
    }
    for (const s of statusesOf(target)) {
      const label = `target ${title(s)}`;
      if (s === 'prone') (rollable.range === 'ranged' ? dis : adv).push(label);
      else if (TARGET[s] === 1) adv.push(label);
      else if (TARGET[s] === -1) dis.push(label);
    }
  } else if (rollable.defaultMode === 'advantage' || rollable.defaultMode === 'disadvantage') {
    const from = statusesOf(attacker).map(title).join(', ') || 'effects on the sheet';
    (rollable.defaultMode === 'advantage' ? adv : dis).push(from);
  }
  if (!adv.length && !dis.length) return null;
  if (adv.length && dis.length) return { mode: null, reason: `advantage (${adv.join(', ')}) and disadvantage (${dis.join(', ')}) cancel` };
  return adv.length ? { mode: 'advantage', reason: adv.join(', ') } : { mode: 'disadvantage', reason: dis.join(', ') };
}
