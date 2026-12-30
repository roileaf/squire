// Assistant Notes journal helpers: plain data in, strings out (no Foundry globals).

export const NOTES_PAGES = ['Sessions', 'Improvised', 'Notes'];
export const NOTES_FLAG = 'assistantNotes';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESCAPES[c]);

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/**
 * The dir attribute for a text that is mostly Hebrew or Arabic. Counted in words over the whole text: going by the
 * first letter would flip each line that happens to start with an English name.
 */
export function dirAttribute(text) {
  const count = (words) => (String(text ?? '').match(words) ?? []).length;
  const rtl = count(/[\u0590-\u08ff]+/g);
  return rtl && rtl >= count(/[a-z]+/gi) ? ' dir="rtl"' : '';
}

const paragraph = (lines, dir) => {
  const body = lines.join('\n').trim();
  return body ? `<p${dir}>${escapeHtml(body).replace(/\r?\n/g, '<br>')}</p>` : '';
};

const randomId = () => Math.random().toString(36).slice(2, 18);

/**
 * Summary text → HTML: "## Heading" lines become headings; a "## 🔒 Heading" and what follows it,
 * up to the next heading, is a secret block (players with access to the journal can't see it).
 */
function sectionsHtml(text, makeId, dir) {
  let out = '';
  let lines = [];
  let open = false;
  const flush = () => {
    out += paragraph(lines, dir);
    lines = [];
  };
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const heading = /^##[ \t]+(.*?)[ \t]*$/.exec(line);
    if (!heading) {
      lines.push(line);
      continue;
    }
    flush();
    if (open) out += '</section>';
    const locked = /^🔒[ \t]*/u.exec(heading[1]);
    open = !!locked;
    if (open) out += `<section class="secret" id="secret-${makeId()}">`;
    out += `<h4${dir}>${escapeHtml(locked ? heading[1].slice(locked[0].length) : heading[1])}</h4>`;
  }
  flush();
  if (open) out += '</section>';
  return out;
}

/** Appends a dated entry to a journal page's HTML. sections: read "## " headings (see sectionsHtml). */
export function appendEntry(html, { date, text, sections = false, makeId = randomId }) {
  const dir = dirAttribute(text);
  const body = sections ? sectionsHtml(text, makeId, dir) : `<p${dir}>${escapeHtml(text).replace(/\r?\n/g, '<br>')}</p>`;
  return `${html ?? ''}<h3${dir}>${escapeHtml(date)}</h3>${body}`;
}

/** Name spelling rows as typed → rows to save: trimmed, complete, one per name (any case; the last one wins). */
export function spellingRows(rows) {
  const out = new Map();
  for (const row of rows ?? []) {
    const name = String(row?.name ?? '').trim();
    const spelled = String(row?.spelled ?? '').trim();
    if (name && spelled) out.set(name.toLowerCase(), { name, spelled });
  }
  return [...out.values()];
}

/** Saved rows → { 'name': 'spelling' }, as the bot takes it. */
export const spellingMap = (rows) => Object.fromEntries(spellingRows(rows).map((r) => [r.name, r.spelled]));

/** Rows plus an empty one for each speaker in the table talk ("[hh:mm:ss] Name: text") not listed yet. */
export function withHeardNames(rows, lines) {
  const out = [...rows];
  const known = new Set(rows.map((r) => r.name.trim().toLowerCase()));
  for (const line of lines ?? []) {
    const name = /^\[[\d:]+\] ([^:]+):/.exec(line)?.[1].trim();
    if (!name || known.has(name.toLowerCase())) continue;
    known.add(name.toLowerCase());
    out.push({ name, spelled: '' });
  }
  return out;
}

/** Rows plus an empty one for each character not listed yet. A name with a colon can't be saved, so it isn't offered. */
export function withCharacters(rows, names) {
  const out = [...rows];
  const known = new Set(rows.map((r) => r.name.trim().toLowerCase()));
  for (const raw of names ?? []) {
    const name = String(raw ?? '').trim();
    if (!name || name.includes(':') || known.has(name.toLowerCase())) continue;
    known.add(name.toLowerCase());
    out.push({ name, spelled: '' });
  }
  return out;
}

/** Plain tag strip. Unlike cleanText it keeps secret blocks: the notes journal is GM-only. */
function stripTags(html) {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h[1-6]|li|div|section|tr)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(nbsp|amp|lt|gt|quot|apos);/g, (_, e) => ENTITIES[e])
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Pages → "# <page>\n<text>" blocks. */
export function notesText(pages) {
  return pages
    .map(({ name, html }) => `# ${name}\n${stripTags(html)}`)
    .join('\n\n');
}
