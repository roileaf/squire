export class DiceError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DiceError';
  }
}

const MAX_DICE = 100;
const MIN_FACES = 2;
const MAX_FACES = 1000;
const TERM_RE = /([+-])?(?:(\d*)d(\d+)(?:(kh|kl)(\d+)?)?|(\d+))/gy;

function rollDie(faces, rng) {
  return 1 + Math.floor(rng() * faces);
}

const QUOTE = `["'\u201C\u201D\u201E\u2018\u2019\u00AB\u00BB\u05F4\u05F3]`; // straight, curly, « » and Hebrew ״ ׳
const NOTE = new RegExp(`^([^"'\u201C\u201D\u201E\u2018\u2019\u00AB\u00BB\u05F4\u05F3]*)${QUOTE}(.*?)${QUOTE}?\\s*$`, 's');

/** Split typed dice from a quoted note: `1d20+5 "upkeep"` → { formula: '1d20+5', note: 'upkeep' }. */
export function splitNote(typed) {
  const m = NOTE.exec(String(typed ?? ''));
  if (!m) return { formula: String(typed ?? '').trim(), note: '' };
  return { formula: m[1].trim(), note: m[2].trim().slice(0, 100) };
}

/**
 * Roll a dice formula like "2d6+3", "4d6kh3", "1d20-1".
 * @returns {{formula: string, terms: object[], total: number}}
 */
export function rollFormula(formula, rng = Math.random) {
  const src = String(formula ?? '').replace(/\s+/g, '').toLowerCase();
  if (!src) throw new DiceError('Empty formula');

  const terms = [];
  let diceCount = 0;
  let total = 0;
  TERM_RE.lastIndex = 0;
  while (TERM_RE.lastIndex < src.length) {
    const start = TERM_RE.lastIndex;
    const m = TERM_RE.exec(src);
    if (!m || m.index !== start) throw new DiceError(`Bad formula: ${formula}`);
    const [, signChar, countStr, facesStr, mod, modCountStr, num] = m;
    if (start > 0 && !signChar) throw new DiceError(`Bad formula: ${formula}`);
    const sign = signChar === '-' ? -1 : 1;

    if (num !== undefined) {
      const value = Number(num);
      terms.push({ type: 'number', value, sign });
      total += sign * value;
      continue;
    }

    const count = countStr === '' ? 1 : Number(countStr);
    const faces = Number(facesStr);
    if (count < 1) throw new DiceError('Need at least one die');
    if (faces < MIN_FACES || faces > MAX_FACES) throw new DiceError(`Dice faces must be ${MIN_FACES}-${MAX_FACES}`);
    diceCount += count;
    if (diceCount > MAX_DICE) throw new DiceError(`At most ${MAX_DICE} dice`);

    const results = Array.from({ length: count }, () => rollDie(faces, rng));
    let kept = results.map(() => true);
    let modCount;
    if (mod) {
      modCount = modCountStr === undefined ? 1 : Number(modCountStr);
      if (modCount < 1 || modCount > count) throw new DiceError(`Can't keep ${modCount} of ${count} dice`);
      const order = results.map((v, i) => [v, i]).sort((a, b) => (mod === 'kh' ? b[0] - a[0] : a[0] - b[0]));
      const keep = new Set(order.slice(0, modCount).map(([, i]) => i));
      kept = results.map((_, i) => keep.has(i));
    }
    const sum = results.reduce((acc, v, i) => acc + (kept[i] ? v : 0), 0);
    total += sign * sum;
    const term = { type: 'dice', count, faces, results, kept, sign };
    if (mod) Object.assign(term, { mod, modCount });
    terms.push(term);
  }
  return { formula: src, terms, total };
}

const EXPR_TOKEN = /\s*(\d*d\d+(?:k[hl]\d*)?|\d+|[+\-*()])/y;

/**
 * Evaluate an arithmetic dice expression with + - * and parentheses,
 * e.g. PF2e's "2 * (1d8 + 1 + 1d4) + 1d10".
 * @returns {{total: number, text: string, terms: object[]}} text shows dice results inline.
 */
export function evaluateExpression(source, rng = Math.random) {
  const src = String(source ?? '').toLowerCase();
  const tokens = [];
  EXPR_TOKEN.lastIndex = 0;
  while (EXPR_TOKEN.lastIndex < src.length) {
    if (/^\s*$/.test(src.slice(EXPR_TOKEN.lastIndex))) break;
    const m = EXPR_TOKEN.exec(src);
    if (!m) throw new DiceError(`Bad formula: ${source}`);
    tokens.push(m[1]);
  }
  if (!tokens.length) throw new DiceError('Empty formula');

  let pos = 0;
  let diceCount = 0;
  const terms = [];
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function factor() {
    const tok = next();
    if (tok === undefined) throw new DiceError(`Bad formula: ${source}`);
    if (tok === '(') {
      const inner = expr();
      if (next() !== ')') throw new DiceError(`Bad formula: ${source}`);
      return { value: inner.value, text: `(${inner.text})` };
    }
    if (/^\d+$/.test(tok)) {
      terms.push({ type: 'number', value: Number(tok), sign: 1 });
      return { value: Number(tok), text: tok };
    }
    if (/d/.test(tok)) {
      const r = rollFormula(tok, rng);
      const t = r.terms[0];
      diceCount += t.count;
      if (diceCount > MAX_DICE) throw new DiceError(`At most ${MAX_DICE} dice`);
      terms.push(t);
      const dice = t.results.map((v, i) => (t.kept[i] ? String(v) : `~~${v}~~`)).join(', ');
      return { value: r.total, text: `${tok} [${dice}]` };
    }
    throw new DiceError(`Bad formula: ${source}`);
  }

  function term() {
    let left = factor();
    while (peek() === '*') {
      next();
      const right = factor();
      left = { value: left.value * right.value, text: `${left.text} * ${right.text}` };
    }
    return left;
  }

  function expr() {
    let left = term();
    while (peek() === '+' || peek() === '-') {
      const op = next();
      const right = term();
      left = { value: op === '+' ? left.value + right.value : left.value - right.value, text: `${left.text} ${op} ${right.text}` };
    }
    return left;
  }

  const result = expr();
  if (pos !== tokens.length) throw new DiceError(`Bad formula: ${source}`);
  return { total: result.value, text: result.text, terms };
}

/** Roll 1d20 + modifier, reporting the natural die. */
export function rollD20(modifier, rng = Math.random) {
  const mod = Number(modifier) || 0;
  const formula = mod === 0 ? '1d20' : `1d20${mod > 0 ? '+' : '-'}${Math.abs(mod)}`;
  const r = rollFormula(formula, rng);
  return { ...r, formula, natural: r.terms[0].results[0] };
}
