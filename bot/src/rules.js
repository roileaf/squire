import { rollFormula, evaluateExpression } from './dice.js';
import { degreeOf, DEGREE_LABELS } from './degree.js';
const DAMAGE_TOKEN = /\d*d\d+(?:k[hl]\d*)?|\d+|[+\-*()]|[a-z]+/gi;
const isWord = (tok) => /^[a-z]+$/i.test(tok) && !/^\d*d\d+/i.test(tok);

/**
 * Split a damage string into typed groups, e.g.
 * "2 * (1d8 + 1 + 1d4) + 1d10 piercing + 1d6 fire" → [{formula:"2*(1d8+1+1d4)+1d10", type:"piercing"}, {formula:"1d6", type:"fire"}].
 */
export function parseDamage(text) {
  const tokens = String(text ?? '').replace(/[{}\[\],]/g, ' ').match(DAMAGE_TOKEN) ?? [];
  const groups = [];
  let current = null;
  for (const tok of tokens) {
    if (isWord(tok)) {
      if (current) current.type = current.type ? `${current.type} ${tok}` : tok;
      continue;
    }
    // A "+" right after a type word joins two typed groups; it isn't part of either formula.
    if (current?.type && (tok === '+' || tok === '-')) {
      current = null;
      continue;
    }
    if (!current || current.type) {
      current = { formula: '', type: '' };
      groups.push(current);
    }
    current.formula += tok;
  }
  return groups.map((g) => ({ formula: g.formula.replace(/[+\-*]+$/, ''), type: g.type })).filter((g) => /\d/.test(g.formula));
}

export const RULES = new Set(['pf2e-degrees', 'flat', 'pass-fail', 'dnd5e-death-save', 'ds-tiers', 'duality', 'duality-reaction', 'damage', 'total', 'info', 'spell-save']);

/** PF2e basic save: share of the damage by degree (critical failure → double … critical success → none). */
export const basicSaveMultiplier = (degree) => [2, 1, 0.5, 0][degree];

/**
 * Share of a save spell's damage a creature takes: 5e (save.onSave) full on a failure and
 * half/none/full on a success; PF2e basic saves by degree; null when the spell doesn't say.
 */
export function saveMultiplier(save, degree) {
  if (save?.onSave) return degree >= 2 ? ({ half: 0.5, none: 0, full: 1 }[save.onSave] ?? 0.5) : 1;
  if (save?.basic) return basicSaveMultiplier(degree);
  return null;
}
export const MODES = new Set(['advantage', 'disadvantage', 'edge', 'bane', 'double-edge', 'double-bane']);

const D20_RULES = new Set(['pf2e-degrees', 'flat', 'pass-fail', 'dnd5e-death-save']);
const DUALITY_RULES = new Set(['duality', 'duality-reaction']);

const die = (faces, rng) => rollFormula(`1d${faces}`, rng).terms[0].results[0];
const num = (value) => ({ type: 'number', value: Math.abs(value), sign: value < 0 ? -1 : 1 });
const diceTerm = (faces, results, kept = results.map(() => true), sign = 1, extra = {}) => ({ type: 'dice', count: results.length, faces, results, kept, sign, ...extra });
const signed = (n) => (n < 0 ? `-${Math.abs(n)}` : `+${n}`);
/** Display form with a real minus sign, e.g. "−5" / "+2". */
export const penalty = (n) => (n < 0 ? `−${Math.abs(n)}` : `+${n}`);

/** A modifier box: "", "2", "+2", "-1" (−20…20). Returns a number, or null when it isn't one. */
export function readModifier(raw) {
  const s = String(raw ?? '').trim().replace('−', '-');
  if (!s) return 0;
  if (!/^[+-]?\d{1,2}$/.test(s)) return null;
  const n = Number(s);
  return n >= -20 && n <= 20 ? n : null;
}

function tierOf(total) {
  return total <= 11 ? 1 : total <= 16 ? 2 : 3;
}

/**
 * Roll a rollable from a snapshot.
 * @returns a roll partial ready to store (see plan Task 1 for fields).
 */
export function rollRollable(rollable, { mode, variant = 0, modifier = 0, rng = Math.random } = {}) {
  const { rule } = rollable;
  if (rule === 'info') throw new Error('info-rule');
  if (mode && !(rollable.modes ?? []).includes(mode)) throw new Error('bad-mode');

  const v = variant > 0 ? rollable.variants?.[variant - 1] : null;
  const baseMod = Number(v ? v.mod : rollable.mod) || 0;
  const extra = Number(modifier) || 0;
  const out = {
    key: rollable.key,
    label: rollable.label,
    group: rollable.group,
    rule,
    kind: 'roll',
    baseMod,
    modifier: extra,
    needs: null,
  };
  if (mode) out.mode = mode;
  if (v) {
    out.variant = variant;
    out.variantLabel = `${v.label} (${penalty(Number(v.mod) - (Number(rollable.mod) || 0))})`;
  }
  if (rollable.critOnNat) out.critOnNat = true;
  if (rollable.dc !== undefined) out.dc = rollable.dc;
  if (rollable.test) out.test = true;

  if (D20_RULES.has(rule)) {
    const two = mode === 'advantage' || mode === 'disadvantage';
    const d20s = two ? [die(20, rng), die(20, rng)] : [die(20, rng)];
    const natural = mode === 'advantage' ? Math.max(...d20s) : mode === 'disadvantage' ? Math.min(...d20s) : d20s[0];
    const kept = two ? d20s.map((x, i) => i === d20s.indexOf(natural)) : [true];
    const mods = baseMod + extra;
    Object.assign(out, {
      natural,
      total: natural + mods,
      formula: `${two ? `2d20${mode === 'advantage' ? 'kh1' : 'kl1'}` : '1d20'}${mods ? signed(mods) : ''}`,
      terms: [diceTerm(20, d20s, kept, 1, two ? { mod: mode === 'advantage' ? 'kh' : 'kl', modCount: 1 } : {}), num(mods)],
    });
    if (two) out.d20s = d20s;
    if (rule === 'pf2e-degrees') {
      out.needs = 'dc';
      if (natural === 20) out.publicResult = 'Natural 20!';
      else if (natural === 1) out.publicResult = 'Natural 1!';
    } else if (rule === 'flat') {
      out.publicResult = `${out.total >= rollable.dc ? 'Success' : 'Failure'} (DC ${rollable.dc})`;
    } else if (rule === 'pass-fail') {
      out.needs = 'dc';
      if (rollable.critOnNat && natural === 20) Object.assign(out, { critical: true, publicResult: 'Critical hit!' });
      else if (rollable.critOnNat && natural === 1) out.publicResult = 'Miss';
    } else if (rule === 'dnd5e-death-save') {
      out.publicResult = natural === 20 ? 'Regain 1 HP' : natural === 1 ? 'Two failures' : out.total >= 10 ? 'Success' : 'Failure';
    }
    return out;
  }

  if (rule === 'ds-tiers') {
    const d10s = [die(10, rng), die(10, rng)];
    const edge = mode === 'edge' ? 2 : mode === 'bane' ? -2 : 0;
    const mods = baseMod + extra + edge;
    const natural = d10s[0] + d10s[1];
    const total = natural + mods;
    let tier = natural >= 19 ? 3 : tierOf(total);
    if (natural < 19 && mode === 'double-edge') tier = Math.min(3, tier + 1);
    if (natural < 19 && mode === 'double-bane') tier = Math.max(1, tier - 1);
    const critical = natural >= 19;
    const text = rollable.tiers?.[tier - 1];
    Object.assign(out, {
      d10s,
      natural,
      total,
      tier,
      formula: `2d10${mods ? signed(mods) : ''}`,
      terms: [diceTerm(10, d10s), num(mods)],
      needs: rollable.test ? 'difficulty' : null,
      publicResult: `Tier ${tier}${critical ? ' · Critical' : ''}${text ? ` — ${text}` : ''}`,
    });
    if (critical) out.critical = true;
    return out;
  }

  if (DUALITY_RULES.has(rule)) {
    const hope = die(12, rng);
    const fear = die(12, rng);
    const terms = [diceTerm(12, [hope], [true], 1, { hope: true }), diceTerm(12, [fear], [true], 1, { fear: true })];
    let total = hope + fear + baseMod + extra;
    if (mode === 'advantage' || mode === 'disadvantage') {
      const d6 = die(6, rng);
      const sign = mode === 'advantage' ? 1 : -1;
      terms.push(diceTerm(6, [d6], [true], sign));
      total += sign * d6;
    }
    terms.push(num(baseMod + extra));
    const critical = hope === fear;
    Object.assign(out, { hope, fear, total, terms, formula: `2d12${baseMod + extra ? signed(baseMod + extra) : ''}`, needs: 'dc' });
    if (critical) out.critical = true;
    if (rule === 'duality') out.publicResult = critical ? 'Critical Success' : hope > fear ? 'with Hope' : 'with Fear';
    else if (critical) out.publicResult = 'Critical';
    return out;
  }

  // Spell with a save: roll its damage (if any); the creatures' saves are rolled later.
  if (rule === 'spell-save') {
    const base = { key: rollable.key, label: rollable.label, group: rollable.group, rule, kind: 'spell-save', save: rollable.save, needs: null, ...(rollable.outcomes ? { outcomes: rollable.outcomes } : {}) };
    if (!rollable.damage?.normal) return { ...base, total: null };
    const { formula, terms, parts, total } = damagePartial(rollable, { rng });
    return { ...base, formula, terms, parts, total };
  }

  // damage / total: roll a formula
  const formula = `${rollable.dice}${baseMod + extra ? signed(baseMod + extra) : ''}`;
  const r = evaluateExpression(formula, rng);
  Object.assign(out, { formula, terms: r.terms, total: r.total, text: r.text });
  return out;
}

/** Roll a rollable's damage (normal or critical). */
export function damagePartial(rollable, { critical = false, variant = null, rng = Math.random } = {}) {
  const v = variant !== null && variant !== undefined ? rollable.damageVariants?.[variant] : null;
  const source = v ?? rollable.damage;
  const groups = parseDamage(critical ? source?.critical : source?.normal);
  if (!groups.length) throw new Error('no-damage');
  const rolled = groups.map((g) => ({ ...g, ...evaluateExpression(g.formula, rng) }));
  const types = [...new Set(rolled.map((p) => p.type).filter(Boolean))];
  return {
    key: rollable.key,
    rule: 'damage',
    kind: critical ? 'critical' : 'damage',
    group: rollable.group,
    label: `${rollable.label} ${critical ? 'Critical Damage' : 'Damage'}${types.length ? ` (${types.join(', ')})` : ''}${v ? ` · ${v.label}` : ''}`,
    formula: rolled.map((p) => p.formula).join('+'),
    terms: rolled.flatMap((p) => p.terms),
    parts: rolled.map(({ formula, type, total, text }) => ({ formula, type, total, text })),
    total: rolled.reduce((acc, p) => acc + p.total, 0),
    needs: null,
  };
}

const DS_TABLE = {
  easy: ['Success with a consequence', 'Success', 'Success with a reward'],
  medium: ['Failure', 'Success with a consequence', 'Success'],
  hard: ['Failure with a consequence', 'Failure', 'Success'],
};
const DS_DEGREE = {
  'Failure with a consequence': 0,
  Failure: 1,
  'Success with a consequence': 2,
  Success: 2,
  'Success with a reward': 3,
};

/** Judge a stored roll against a GM-set DC (number) or Draw Steel difficulty ('easy'|'medium'|'hard'). */
export function judge(roll, value) {
  if (roll.rule === 'ds-tiers') {
    const outcome = roll.critical ? 'Success with a reward' : DS_TABLE[value]?.[roll.tier - 1];
    if (!outcome) throw new Error('bad-difficulty');
    return { outcome, degree: DS_DEGREE[outcome], success: DS_DEGREE[outcome] >= 2 };
  }
  const dc = Number(value);
  if (roll.rule === 'pf2e-degrees') {
    const degree = degreeOf(roll.total, dc, roll.natural);
    return { outcome: DEGREE_LABELS[degree], degree, success: degree >= 2 };
  }
  if (roll.rule === 'pass-fail') {
    let success = roll.total >= dc;
    if (roll.critOnNat && roll.natural === 20) return { outcome: 'Critical hit', degree: 3, success: true };
    if (roll.critOnNat && roll.natural === 1) success = false;
    if (roll.critOnNat) return { outcome: success ? 'Hit' : 'Miss', degree: success ? 2 : 1, success };
    return { outcome: success ? 'Success' : 'Failure', degree: success ? 2 : 1, success };
  }
  if (DUALITY_RULES.has(roll.rule)) {
    if (roll.critical) return { outcome: 'Critical Success', degree: 3, success: true };
    const success = roll.total >= dc;
    const base = success ? 'Success' : 'Failure';
    const outcome = roll.rule === 'duality' ? `${base} with ${roll.hope > roll.fear ? 'Hope' : 'Fear'}` : base;
    return { outcome, degree: success ? 2 : 1, success };
  }
  throw new Error('not-judgeable');
}
