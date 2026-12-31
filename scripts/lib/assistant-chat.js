// The assistant's conversation: turns of { question, answer } in, strings and plain data out (no Foundry globals).
import { plainAnswer } from './assistant-links.js';
import { dirAttribute, escapeHtml } from './assistant-notes.js';

/** Flag of the GM-only journal that holds conversations brought in from Claude. */
export const CHATS_FLAG = 'assistantChats';

const MAX_TURNS = 6;
const MAX_TEXT_CHARS = 4000;
const MAX_CHARS = 12_000;

const cut = (text) => (text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}…` : text);
const said = (turn) => plainAnswer(turn?.answer).trim();

/** What a follow-up sends along: the latest answered turns, oldest first, within the size limit. */
export function historyFor(turns) {
  const out = [];
  let room = MAX_CHARS;
  for (const turn of [...(turns ?? [])].reverse()) {
    const full = said(turn);
    if (!full) continue;
    const answer = cut(full);
    const question = cut(String(turn.question ?? ''));
    room -= question.length + answer.length;
    if (room < 0 || out.length >= MAX_TURNS) break;
    out.unshift({ question, answer });
  }
  return out;
}

/** Rough token count of that history (~4 characters per token). */
export const historyTokens = (history) => Math.ceil(history.reduce((n, t) => n + t.question.length + t.answer.length, 0) / 4);

/** Search words for a follow-up: "and why?" says nothing by itself, so the previous question helps. */
export function followUpQuery(question, turns) {
  return [question, turns?.at(-1)?.question].filter(Boolean).join(' ');
}

/** The conversation as text to paste into a Claude chat ('' when nothing was answered). */
export function conversationText(turns, { intro, gm, assistant }) {
  const answered = (turns ?? []).filter(said);
  if (!answered.length) return '';
  return [intro, ...answered.flatMap((t) => [`${gm}: ${t.question}`, `${assistant}: ${said(t)}`])].join('\n\n');
}

/** Text pasted from a Claude chat → journal HTML: headings, lists and paragraphs, everything else escaped. */
export function chatHtml(text) {
  const dir = dirAttribute(text);
  let out = '';
  let lines = [];
  let items = [];
  const clean = (s) => escapeHtml(s.replace(/\*\*/g, '').trim());
  const flush = () => {
    if (lines.length) out += `<p${dir}>${lines.join('<br>')}</p>`;
    if (items.length) out += `<ul${dir}>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
    lines = [];
    items = [];
  };
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const heading = /^\s*#{1,6}\s+(.+)$/.exec(line);
    const item = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      out += `<h3${dir}>${clean(heading[1])}</h3>`;
    } else if (item) {
      if (lines.length) flush();
      items.push(clean(item[1]));
    } else if (!line.trim() || /^\s*-{3,}\s*$/.test(line)) {
      flush();
    } else {
      if (items.length) flush();
      lines.push(clean(line));
    }
  }
  flush();
  return out;
}

/** Whether two conversation names are the same one (any case). */
export const sameName = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
