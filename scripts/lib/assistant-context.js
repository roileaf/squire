// Budgeted context for the live assistant bot: plain text in, sections out (no Foundry globals).

const STOPWORDS = new Set(
  'the and for are but not you all any can had her was one our out has have his how its may who did get let say she too use that this with from they will what when where which there their them then than been were would could should about into your'.split(' '),
);

const K1 = 1.2;
const B = 0.75;
const NOTES_SHARE = 0.4;
const SCENE_SHARE = 0.15;
const COMBAT_SHARE = 0.1;
const TOKENS_SHARE = 0.1;
export const PINNED_SHARE = 0.3;
const RELEVANCE = 1 / 3;
const MAX_PASSAGES = 6;

export const estimateTokens = (text) => Math.ceil(String(text ?? '').length / 4);

/** Lowercased, accent-stripped words of 3+ letters (any script), minus English stopwords. */
export function words(text) {
  const plain = String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return (plain.match(/\p{L}{3,}/gu) ?? []).filter((w) => !STOPWORDS.has(w));
}

function countBy(list) {
  const map = new Map();
  for (const w of list) map.set(w, (map.get(w) ?? 0) + 1);
  return map;
}

/** BM25-style scores (title hits count double); zero scores dropped, best first. */
export function scorePassages(passages, query) {
  const terms = [...new Set(words(query))];
  if (!terms.length || !passages.length) return [];
  const docs = passages.map((p) => {
    const body = words(p.text);
    const title = words(p.title);
    return { body: countBy(body), title: countBy(title), len: body.length + title.length };
  });
  const avg = docs.reduce((n, d) => n + d.len, 0) / docs.length || 1;
  const N = docs.length;
  const idf = new Map(
    terms.map((t) => {
      const df = docs.filter((d) => d.body.has(t) || d.title.has(t)).length;
      return [t, Math.log(1 + (N - df + 0.5) / (df + 0.5))];
    }),
  );
  return passages
    .map((p, i) => {
      const d = docs[i];
      let score = 0;
      for (const t of terms) {
        const tf = (d.body.get(t) ?? 0) + 2 * (d.title.get(t) ?? 0);
        if (!tf) continue;
        score += idf.get(t) * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * d.len) / avg)));
      }
      return { ...p, score };
    })
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score);
}

/** Splits on blank lines and packs paragraphs up to maxChars (an oversized paragraph is cut). */
export function splitPassages(title, text, maxChars = 1500) {
  const out = [];
  let cur = '';
  const flush = () => {
    if (cur) out.push({ title, text: cur });
    cur = '';
  };
  for (const para of String(text ?? '').split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)) {
    for (let rest = para; rest; rest = rest.slice(maxChars)) {
      const piece = rest.slice(0, maxChars);
      if (cur && cur.length + 2 + piece.length > maxChars) flush();
      cur = cur ? `${cur}\n\n${piece}` : piece;
    }
  }
  flush();
  return out;
}

/** Fits text into maxTokens: keeps the start (or the end) and marks the cut with an ellipsis. */
function fit(text, maxTokens, keep = 'start') {
  const s = String(text ?? '');
  if (estimateTokens(s) <= maxTokens) return s;
  const room = maxTokens * 4 - 1;
  if (room <= 0) return '';
  return keep === 'end' ? `…${s.slice(s.length - room)}` : `${s.slice(0, room)}…`;
}

/** Journals and actors the GM dropped on the window: "Kind: Name" then the text, one block each. */
export function pinnedText(items = []) {
  return items.map((i) => (i.text ? `${i.kind}: ${i.name}\n${i.text}` : `${i.kind}: ${i.name}`)).join('\n\n');
}

/**
 * Passages of the journals the GM pinned, within maxTokens: the ones matching the question (best
 * first while they fit), or from the start when nothing matches; returned in chapter order.
 * A conversation brought in from Claude (`whole`) goes in full when it fits.
 */
function pickPinned(pinnedPassages, query, maxTokens) {
  const order = new Map(pinnedPassages.map((p, i) => [p.id, i]));
  const costOf = (p) => estimateTokens(`### ${p.title}\n${p.text}`) + 1;
  const whole = pinnedPassages.filter((p) => p.whole);
  const wholeCost = whole.reduce((n, p) => n + costOf(p), 0);
  const chosen = wholeCost <= maxTokens ? whole : [];
  const left = pinnedPassages.filter((p) => !chosen.includes(p));
  const ranked = scorePassages(left, query);
  const candidates = ranked.length || chosen.length ? ranked : left;
  let room = maxTokens - (chosen.length ? wholeCost : 0);
  for (const p of candidates) {
    const cost = costOf(p);
    if (cost > room) continue;
    chosen.push(p);
    room -= cost;
  }
  return chosen.sort((a, b) => order.get(a.id) - order.get(b.id));
}

export function buildContext({ world, notes, scene, pinned, pinnedPassages = [], combat, tokens, passages = [], query, budgetTokens }) {
  const sections = [];
  let used = 0;
  const add = (title, text, stable) => {
    if (!text) return;
    sections.push({ title, text, stable });
    used += estimateTokens(text);
  };
  const cap = (share) => Math.min(Math.floor(budgetTokens * share), budgetTokens - used);

  const notesCap = cap(NOTES_SHARE);
  const fullNotes = String(notes ?? '');
  const notesText = fit(fullNotes, notesCap, 'end');
  const pool = [...passages];
  if (fullNotes && estimateTokens(fullNotes) > notesCap) {
    const dropped = fullNotes.slice(0, Math.max(0, fullNotes.length - notesText.length));
    pool.push(...splitPassages('Assistant Notes', dropped).map((p, i) => ({ id: `notes-${i}`, ...p })));
  }
  add('Assistant Notes', notesText, true);
  add('Scene', fit(scene, cap(SCENE_SHARE)), true);
  // Pinned actors go whole; pinned journals send the passages that fit the question, in chapter order.
  const pinCap = cap(PINNED_SHARE);
  const pinText = fit(pinned, pinCap);
  const picked = pickPinned(pinnedPassages, query, pinCap - estimateTokens(pinText));
  const pickedIds = new Set(picked.map((p) => p.id));
  const pinBody = [pinText, ...picked.map((p) => `### ${p.title}\n${p.text}`)].filter(Boolean).join('\n\n');
  if (pinBody) {
    const titles = [...new Set(picked.map((p) => p.title))];
    // Without journal passages the pinned text changes rarely, so it stays in the cacheable prefix.
    sections.push({ title: 'Pinned by the GM', text: pinBody, stable: !picked.length, sources: pinText ? ['Pinned by the GM', ...titles] : titles });
    used += estimateTokens(pinBody);
  }
  // A passage already sent as pinned isn't repeated among the story passages.
  for (let i = pool.length - 1; i >= 0; i--) if (pickedIds.has(pool[i].id)) pool.splice(i, 1);
  add('Combat', fit(combat, cap(COMBAT_SHARE)), false);
  add('Selected and targeted', fit(tokens, cap(TOKENS_SHARE)), false);

  let remaining = budgetTokens - used;
  const blocks = [];
  const sources = new Set();
  // Only passages that really match: at least RELEVANCE of the best score, at most MAX_PASSAGES.
  // The budget is a ceiling, not a target, so a focused question sends little.
  const ranked = scorePassages(pool, query);
  const floor = (ranked[0]?.score ?? 0) * RELEVANCE;
  const relevant = ranked.filter((p) => p.score >= floor).slice(0, MAX_PASSAGES);
  for (const p of relevant) {
    const block = `### ${p.title}\n${p.text}`;
    const cost = estimateTokens(block) + (blocks.length ? 1 : 0);
    if (cost > remaining) continue;
    blocks.push(block);
    sources.add(p.title);
    remaining -= cost;
  }
  // Re-ranked per question: kept out of the cacheable stable prefix (the bot puts it after the cache breakpoint).
  // `sources` names the passages for the window's sources line.
  if (blocks.length) sections.push({ title: 'Story passages', text: blocks.join('\n\n'), stable: false, story: true, sources: [...sources] });

  return { world, sections };
}
