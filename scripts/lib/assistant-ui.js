// Assistant window helpers: plain data in, strings out (no Foundry globals).
import { splitLinks, plainAnswer, trimOpenLink } from './assistant-links.js';

/** Search words for each quick button (the bot holds the full prompt templates). */
export const QUICK_HINTS = {
  npc: 'what would they say or do right now',
  here: 'what is here, what could the party find or notice',
  next: 'what could happen next',
  name: 'suggest a fitting name',
};

/**
 * The story-search query for an ask: the typed question, or for a quick button the
 * template words plus the target token, its actor and the scene (never the bare key).
 */
export function quickQuery({ question = '', quick, target, actorName, sceneName } = {}) {
  const typed = String(question ?? '').trim();
  const hint = quick ? QUICK_HINTS[quick] : '';
  if (quick && !hint) return typed;
  const names = [...new Set([target, actorName].map((s) => String(s ?? '').trim()).filter(Boolean))];
  return [typed, hint, ...names, sceneName]
    .map((s) => String(s ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

const QUICK_KEYS = ['npc', 'here', 'next', 'name'];

/**
 * What a preset button sends: the preset, the text typed in the box (as extra detail) and,
 * for the NPC button, the selected token. Null for an unknown preset; { error } without a token.
 */
export function quickRequest({ quick, typed = '', token } = {}) {
  if (!QUICK_KEYS.includes(quick)) return null;
  const request = { quick, question: String(typed ?? '').trim() };
  if (quick !== 'npc') return request;
  if (!token?.name) return { error: 'NoToken' };
  return { ...request, target: token.name, actorName: token.actorName };
}

/** A key for what the status bar shows; re-render only when it changes. */
/**
 * The "use local model" checkboxes: one per job (summaries, quick answers), with the model the bot
 * has for it. A job without a local model on the bot is shown greyed out.
 */
export function localOptions(status, prefs = {}) {
  const opts = ['summary', 'fast'].map((key) => {
    const model = status?.local?.[key] ?? null;
    return { key, model, available: !!model, checked: prefs[key] !== false };
  });
  // Typed questions run on the fast local model too, but only when the GM opts in: small local
  // models handle the quick buttons well and open questions over long pinned chapters poorly.
  const fast = status?.local?.fast ?? null;
  return [...opts, { key: 'typed', model: fast, available: !!fast, checked: prefs.typed === true }];
}

/** Whether this ask should go to the local model: quick buttons by default, typed questions on opt-in. */
export function askLocal(prefs = {}, quick) {
  if (prefs?.fast === false) return false;
  return quick ? true : prefs?.typed === true;
}

/** The answer header's model label, e.g. "squire-gemma · local" or "haiku". */
export function modelBadge({ model, local } = {}) {
  if (!model) return '';
  return local ? `${model} · local` : model;
}

export function statusKey({ status, error, channels, channel } = {}) {
  return JSON.stringify([
    error ?? null,
    status
      ? [status.listening, status.channel?.id, status.channel?.name, status.people, status.stt?.ok, status.stt?.managed ?? false, status.stt?.process ?? null, status.lines ?? []]
      : null,
    (channels ?? []).map((c) => [c.id, c.name, c.members]),
    channel ?? '',
  ]);
}

const BOTTOM_SLACK = 24;

/** Whether a scroll box is at (or within a line of) its bottom, so new lines should keep it there. */
export function nearBottom({ scrollTop = 0, scrollHeight = 0, clientHeight = 0 } = {}) {
  return scrollHeight - scrollTop - clientHeight <= BOTTOM_SLACK;
}

/** 'rtl' when the first strong letter is Hebrew/Arabic, else 'ltr'. */
export function textDir(text) {
  const m = /[A-Za-zÀ-ɏͰ-ϿЀ-ӿ]|[֐-ࣿ]/.exec(String(text ?? ''));
  return m && /[֐-ࣿ]/.test(m[0]) ? 'rtl' : 'ltr';
}

/** Direction of one line: by most of its letters, so a Hebrew line that opens with "DC 20" stays right to left. */
export function lineDir(text) {
  const s = String(text ?? '');
  const rtl = (s.match(/[֐-ࣿ]/g) ?? []).length;
  if (!rtl) return 'auto';
  return rtl >= (s.match(/[A-Za-zÀ-ɏͰ-ϿЀ-ӿ]/g) ?? []).length ? 'rtl' : 'ltr';
}

const HEADING_MAX = 100;
// Branch headings open with a condition ("If they press:"); narration before speech ("He adds quietly:") does not.
const CONDITION_RE = /^(?:if|when|once|should|אם|כאשר|כש|במקרה)/i;
const LIST_RE =/^\s*(?:[-*•]|\d+[.)])\s+/;
const LABEL_RE = /^([^:"“”״„()]{1,40}):\s+/;
const QUOTE_OPEN = '"“„״';
const QUOTE_CLOSE = '"”״“';

/** Splits one line into label / bold / stage direction / speech / text parts. */
function lineParts(line) {
  const parts = [];
  // Odd pieces are the bold ones.
  line.trim().split(/\*\*(\S(?:[^*]*\S)?)\*\*/).forEach((piece, i) => {
    if (i % 2) parts.push({ kind: i === 1 && !parts.length && /[:：]$/.test(piece) ? 'label' : 'strong', text: piece });
    else if (piece) parts.push(...plainParts(piece.replace(/\*\*/g, ''), i === 0));
  });
  return parts;
}

function plainParts(line, first) {
  let rest = line;
  const parts = [];
  const label = first ? LABEL_RE.exec(rest) : null;
  if (label && label[1].trim().split(/\s+/).length <= 5) {
    parts.push({ kind: 'label', text: `${label[1].trim()}:` });
    rest = ` ${rest.slice(label[0].length)}`;
  }
  let text = '';
  const flush = () => { if (text) parts.push({ kind: 'text', text }); text = ''; };
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    const prev = i === 0 ? ' ' : rest[i - 1];
    const atStart = /[\s(—-]/.test(prev);
    if (ch === '(') {
      const end = rest.indexOf(')', i);
      if (end > i) { flush(); parts.push({ kind: 'stage', text: rest.slice(i, end + 1) }); i = end; continue; }
    }
    if (QUOTE_OPEN.includes(ch) && atStart) {
      let end = -1;
      for (let j = i + 1; j < rest.length; j++) {
        const next = rest[j + 1] ?? ' ';
        if (QUOTE_CLOSE.includes(rest[j]) && /[\s.,!?;:)—-]/.test(next)) { end = j; break; }
      }
      if (end > i + 1) { flush(); parts.push({ kind: 'speech', text: rest.slice(i, end + 1) }); i = end; continue; }
    }
    text += ch;
  }
  flush();
  return parts;
}

/**
 * Turns a plain-text answer into display blocks: paragraphs (one per line) and
 * lists (runs of "- " lines), each split into label / stage / speech / text parts.
 * Plain data only; the window renders it with textContent.
 */
export function answerBlocks(text) {
  const blocks = [];
  let list = null;
  let table = null;
  for (const source of markScene(trimOpenLink(text)).split(/\r?\n/)) {
    // "> " marks a passage for the players, "---" only separates.
    const quote = /^\s*>/.test(source) ? { quote: true } : {};
    const raw = source.replace(/^\s*>\s?/, '');
    if (!raw.trim() || /^\s*-{3,}\s*$/.test(raw)) { list = null; continue; }
    if (list && !!list.quote !== !!quote.quote) list = null;
    if (/^\s*\|.*\|\s*$/.test(raw)) {
      list = null;
      if (!table || blocks.at(-1) !== table) { table = { type: 'table', rows: [], ...quote }; blocks.push(table); }
      if (!/^[\s|:-]+$/.test(raw)) table.rows.push(raw.trim().slice(1, -1).split('|').map((c) => linkParts(lineParts(c))));
      continue;
    }
    if (LIST_RE.test(raw)) {
      if (!list) { list = { type: 'list', items: [], ...quote }; blocks.push(list); }
      list.items.push(linkParts(lineParts(raw.replace(LIST_RE, ''))));
      continue;
    }
    list = null;
    const line = plainAnswer(raw).trim().replace(/\*\*/g, '');
    // A short line ending with a colon is a branch heading ("If they press:"), unless it is speech.
    if (line.length <= HEADING_MAX && /[:：]$/.test(line) && CONDITION_RE.test(line) && !/["“״]/.test(line)) {
      blocks.push({ type: 'h', text: line.replace(/\s*[:：]$/, ''), ...quote });
      continue;
    }
    blocks.push({ type: 'p', parts: linkParts(lineParts(raw)), ...quote });
  }
  return blocks;
}

// The heading of the notes only the GM sees, on a line of its own: "**בשבילך בלבד:**", "## For the GM only".
const GM_NOTES_RE = /^\s*(?:#+\s*|\*\*)(?:רק\s+)?(?:בשבילך|בשביל המנחה|לעיניך|for you|for the gm|gm only|gm notes)(?![\p{L}\d])[^.,]{0,20}$/iu;

/** The answer with its passage for the players marked with "> ", when the model wrote a scene and forgot the marks. */
function markScene(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const notes = lines.findIndex((l) => GM_NOTES_RE.test(l));
  if (notes < 0 || lines.some((l) => /^\s*>/.test(l))) return text;
  const isText = (l) => l.trim() && !/^\s*-{3,}\s*$/.test(l);
  const scene = lines.slice(0, notes).filter(isText);
  // One line is a reply to the GM ("Got it."), and a list is a plan: neither is a scene.
  if (scene.length < 2 || scene.some((l) => LIST_RE.test(l))) return text;
  return lines.map((l, i) => (i < notes && isText(l) ? `> ${l}` : l)).join('\n');
}

/** The text of each passage for the players (runs of "> " lines), in the order answerBlocks shows them. */
export function sceneTexts(text) {
  const scenes = [];
  let open = null;
  for (const line of markScene(plainAnswer(text)).split(/\r?\n/)) {
    const quoted = /^\s*>/.test(line);
    const said = line.replace(/^\s*>\s?/, '').trimEnd();
    const blank = !said.trim() || /^\s*-{3,}\s*$/.test(said);
    if (blank) open?.push('');
    else if (!quoted) open = null;
    else {
      if (!open) scenes.push(open = []);
      open.push(said);
    }
  }
  return scenes.map((lines) => lines.join('\n').replace(/\n{3,}/g, '\n\n').trim());
}

/** Whether the window keeps scrolling down with the text being written, after a scroll from `from` to where `el` is now. */
export function followsEnd(follow, from, el) {
  const moved = el.scrollTop - from;
  if (Math.abs(moved) <= 2) return follow;
  return moved > 0 && nearBottom(el);
}

/** Splits each part at its [[link]] markers; link pieces keep the part's kind and gain a ref. */
function linkParts(parts) {
  return parts.flatMap((p) => splitLinks(p.text).filter((s) => s.text).map((s) => (s.ref ? { kind: p.kind, text: s.text, ref: s.ref } : { kind: p.kind, text: s.text })));
}

const kTokens = (n) => {
  let v = Math.round(n / 100) / 10;
  if (v === 0 && n > 0) v = 0.1;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
};

/** The usage readout: last ask's estimated tokens sent/back and the running session total. */
export function formatUsage({ sent = 0, received = 0, session = 0 } = {}) {
  if (!sent && !received && !session) return '';
  return `≈${kTokens(sent)}k sent · ${kTokens(received)}k back · session ≈${kTokens(session)}k`;
}

const MAX_SOURCES = 6;

/** Every source sent with an ask: non-empty sections (or the passages they name), unique titles. */
export function sourceTitles(sections) {
  return [
    ...new Set(
      (sections ?? [])
        .filter((s) => String(s?.text ?? '').trim())
        .flatMap((s) => (Array.isArray(s.sources) && s.sources.length ? s.sources : [s.title]))
        .map((t) => String(t ?? '').trim())
        .filter(Boolean),
    ),
  ];
}

/** "Scene: Hut · Bokken · +2": the sources line, capped at MAX_SOURCES (the tooltip lists them all). */
export function sourcesLine(sections) {
  const titles = sourceTitles(sections);
  if (titles.length <= MAX_SOURCES) return titles.join(' · ');
  return [...titles.slice(0, MAX_SOURCES), `+${titles.length - MAX_SOURCES}`].join(' · ');
}

const VOCAB_MAX = 120;
const VOCAB_NAME_MAX = 60;

/** Names for the transcriber from groups in priority order: unique, trimmed, short, capped. */
export function campaignVocabulary(groups) {
  const out = [];
  for (const group of groups ?? []) {
    for (const raw of group ?? []) {
      const name = String(raw ?? '').trim();
      if (!name || name.length > VOCAB_NAME_MAX || out.includes(name)) continue;
      out.push(name);
      if (out.length >= VOCAB_MAX) return out;
    }
  }
  return out;
}
