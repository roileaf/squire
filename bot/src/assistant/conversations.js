import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Claude Code conversations (Claude Desktop's Code tab, or `claude` in a terminal) the GM can continue in Foundry.
// Claude Code saves each one as <projects>/<folder name, encoded>/<id>.jsonl. That format is its own and may change,
// so anything unexpected is skipped. Only conversations started in the folders the GM chose are ever listed or read.

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 1024 * 1024;
const MAX_LISTED = 30;
const TITLE_CHARS = 90;
const PREVIEW_MESSAGES = 6;
const PREVIEW_CHARS = 700;
// Text Claude Code adds to what the user typed.
const INSERTED = /<(system-reminder|task-notification|local-command-[\w-]+|command-[\w-]+|bash-[\w-]+)\b[^>]*>[\s\S]*?<\/\1>/g;

const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const encode = (p) => p.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();

function inside(folder, dir) {
  const rel = path.relative(fold(folder), fold(dir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** The start and the end of a file, without reading what is between them. */
async function ends(file) {
  const handle = await fs.open(file, 'r');
  try {
    const { size, mtimeMs } = await handle.stat();
    const read = async (from, length) => {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, from);
      return buffer.toString('utf8', 0, bytesRead);
    };
    const head = await read(0, Math.min(size, HEAD_BYTES));
    const tail = size <= HEAD_BYTES ? head : await read(Math.max(0, size - TAIL_BYTES), Math.min(size, TAIL_BYTES));
    return { head, tail, at: mtimeMs };
  } finally {
    await handle.close();
  }
}

/** The JSON lines of a piece of text; cut or unknown lines are skipped. */
function entries(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // the cut line at either end, or not JSON
    }
  }
  return out;
}

/** The folder the conversation started in. Read from the raw text: its first line can be longer than the piece read. */
function startFolder(head) {
  const m = /"cwd":("(?:[^"\\]|\\.)+")/.exec(head);
  try {
    return m ? JSON.parse(m[1]) : null;
  } catch {
    return null;
  }
}

/** What the GM or Claude wrote in this entry ('' for tool results, thinking and anything Claude Code added). */
function written(entry) {
  if (!['user', 'assistant'].includes(entry?.type) || entry.isMeta || entry.isCompactSummary || entry.isSidechain) return '';
  const content = entry.message?.content;
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content) ? content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '';
  return text.replace(INSERTED, '').trim();
}

const cut = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

function titleOf({ head, tail }) {
  const late = entries(tail);
  const last = (type, key) => late.findLast((e) => e?.type === type && typeof e[key] === 'string' && e[key].trim())?.[key];
  const named = last('custom-title', 'customTitle') ?? last('ai-title', 'aiTitle');
  const first = () => written(entries(head).find((e) => e?.type === 'user' && written(e)));
  return cut((named ?? first() ?? '').replace(/\s+/g, ' ').trim(), TITLE_CHARS) || 'Untitled';
}

export function createConversations({ folders, projectsDir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects') }) {
  /** Conversation files that may belong to the chosen folders (by folder name; `open` checks the real folder). */
  async function files() {
    const dirs = await fs.readdir(projectsDir, { withFileTypes: true }).catch(() => []);
    const wanted = folders.map((f) => encode(path.resolve(f)));
    const out = [];
    for (const dir of dirs) {
      if (!dir.isDirectory() || !wanted.some((w) => dir.name.toLowerCase().startsWith(w))) continue;
      const names = await fs.readdir(path.join(projectsDir, dir.name)).catch(() => []);
      for (const name of names) {
        const id = name.endsWith('.jsonl') ? name.slice(0, -6) : '';
        if (ID.test(id)) out.push({ id, file: path.join(projectsDir, dir.name, name) });
      }
    }
    return out;
  }

  /** A file's start and end, or null when it was started outside the chosen folders or can't be read. */
  async function open(file) {
    const read = await ends(file).catch(() => null);
    const cwd = read && startFolder(read.head);
    return cwd && folders.some((f) => inside(f, cwd)) ? read : null;
  }

  async function find(id) {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    const hit = (await files()).find((f) => f.id === id);
    return hit ? open(hit.file) : null;
  }

  return {
    /** The latest conversations: [{ id, title, at }], newest first. */
    async list() {
      const dated = await Promise.all((await files()).map(async (f) => ({ ...f, at: (await fs.stat(f.file).catch(() => null))?.mtimeMs ?? 0 })));
      dated.sort((a, b) => b.at - a.at);
      const out = [];
      for (const { id, file } of dated) {
        if (out.length >= MAX_LISTED) break;
        const read = await open(file);
        if (read) out.push({ id, title: titleOf(read), at: read.at });
      }
      return out;
    },
    /** Whether this id is a conversation from the chosen folders. */
    has: async (id) => !!(await find(id)),
    /** The last few messages, to check it is the right one: [{ who: 'gm' | 'claude', text }]; null when not found. */
    async preview(id) {
      const read = await find(id);
      if (!read) return null;
      return entries(read.tail)
        .map((e) => ({ who: e?.type === 'user' ? 'gm' : 'claude', text: cut(written(e), PREVIEW_CHARS) }))
        .filter((m) => m.text)
        .slice(-PREVIEW_MESSAGES);
    },
  };
}
