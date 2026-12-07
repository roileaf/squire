// Links in assistant answers. The model marks names it took from the journals as
// [[shown text|Name as written in the source]] (or [[Name]]); the window resolves each Name to a
// world or compendium document and shows the shown text as a Foundry content link.

const LINK_RE = /\[\[([^[\]|\n]{1,80})(?:\|([^[\]\n]{1,120}))?\]\]/g;
// A marker the stream has not finished yet, at the very end of the text.
const OPEN_TAIL_RE = /\[\[[^\]\n]*\]?$/;

/** Text and link parts of one piece of answer text: [{ text }, { text, ref }, ...]. */
export function splitLinks(text) {
  const s = String(text ?? '');
  const out = [];
  let last = 0;
  for (const m of s.matchAll(LINK_RE)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    const shown = m[1].trim();
    out.push({ text: shown, ref: (m[2] ?? m[1]).trim() });
    last = m.index + m[0].length;
  }
  if (last < s.length || !out.length) out.push({ text: s.slice(last) });
  return out;
}

/** The text without a marker the stream has not finished yet. */
export function trimOpenLink(text) {
  return String(text ?? '').replace(OPEN_TAIL_RE, '');
}

/** The answer as the GM reads it: markers replaced by their shown text, an unfinished one dropped. */
export function plainAnswer(text) {
  return trimOpenLink(text).replace(LINK_RE, (_, shown) => shown.trim());
}

/** Lowercase words without accents or punctuation, and without a leading "the". */
function normName(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the /, '');
}

const MIN_PART_CHARS = 4;

/**
 * Name lookup over linkable documents ({ name, uuid, kind, rank }); for a name used more than once
 * the lowest rank wins (world before compendium, actors before journals).
 */
export function linkIndex(docs) {
  const index = new Map();
  for (const doc of docs ?? []) {
    const key = normName(doc?.name);
    if (!key || !doc.uuid) continue;
    const had = index.get(key);
    if (!had || (doc.rank ?? 0) < (had.rank ?? 0)) index.set(key, doc);
  }
  return index;
}

const within = (outer, inner) => ` ${outer} `.includes(` ${inner} `);

/**
 * The document a marker's name refers to, or null. Exact name first; else the longest known name
 * found inside it ("Event: Trouble with a Strange Gnome"); else, for a name of two or more words,
 * the shortest known name containing it. A single word never matches part of a longer name.
 */
export function resolveLink(index, ref) {
  if (!index?.size) return null;
  // Documents the GM pinned (rank below 0) come first, at any level of match.
  const pinned = new Map([...index].filter(([, doc]) => doc.rank < 0));
  return (pinned.size && matchName(pinned, ref)) || matchName(index, ref);
}

function matchName(index, ref) {
  const key = normName(ref);
  if (!key) return null;
  if (index.has(key)) return index.get(key);
  let best = null;
  let bestKey = '';
  for (const [k, doc] of index) {
    if (k.length < MIN_PART_CHARS || !within(key, k)) continue;
    if (k.length > bestKey.length || (k.length === bestKey.length && doc.rank < best.rank)) [best, bestKey] = [doc, k];
  }
  if (best) return best;
  if (!key.includes(' ')) return null;
  for (const [k, doc] of index) {
    if (!within(k, key)) continue;
    if (!best || k.length < bestKey.length || (k.length === bestKey.length && doc.rank < best.rank)) [best, bestKey] = [doc, k];
  }
  return best;
}
