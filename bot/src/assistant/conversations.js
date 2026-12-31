import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Claude Code conversations (Claude Desktop's Code tab, or `claude` in a terminal) the GM can continue in Foundry.
// Claude Code saves each one as <projects>/<folder name, encoded>/<id>.jsonl. That format is its own and may change,
// so anything unexpected is skipped. Only conversations started in the folders the GM chose are ever listed or read.

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const HEAD_BYTES = 256 * 1024;
// A conversation made from a chat starts with that chat, before Claude Code names the folder.
const LONG_HEAD_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 200;
const MAX_DEPTH = 5;
/** The end of a chat that goes into its conversation (about 80k tokens in Hebrew); the file has all of it. */
const CHAT_CHARS = 100_000;
const CHATS_DIR = 'chats';
const TAIL_BYTES = 1024 * 1024;
/** How much of the end is read for the history: Claude Code saves far more than the text itself. */
const HISTORY_BYTES = 4 * 1024 * 1024;
const HISTORY_TURNS = 30;
const HISTORY_QUESTION_CHARS = 4000;
const MAX_LISTED = 30;
const TITLE_CHARS = 90;
const PREVIEW_MESSAGES = 6;
const PREVIEW_CHARS = 700;
// How a chat is handed to the conversation made from it.
const CHAT_INTRO = 'Below is a chat the game master had with Claude about this campaign.';
// Text Claude Code adds to what the user typed.
const INSERTED = /<(system-reminder|task-notification|local-command-[\w-]+|command-[\w-]+|bash-[\w-]+)\b[^>]*>[\s\S]*?<\/\1>/g;

const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const encode = (p) => p.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();

function inside(folder, dir) {
  const rel = path.relative(fold(folder), fold(dir));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** The start and the end of a file, without reading what is between them. */
async function ends(file, tailBytes) {
  const handle = await fs.open(file, 'r');
  try {
    const { size, mtimeMs } = await handle.stat();
    const read = async (from, length) => {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, from);
      return buffer.toString('utf8', 0, bytesRead);
    };
    let head = await read(0, Math.min(size, HEAD_BYTES));
    if (size > HEAD_BYTES && !startFolder(head)) head = await read(0, Math.min(size, LONG_HEAD_BYTES));
    const tail = size <= HEAD_BYTES ? head : await read(Math.max(0, size - tailBytes), Math.min(size, tailBytes));
    return { head, tail, whole: size <= Math.max(tailBytes, HEAD_BYTES), at: mtimeMs };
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

/** The questions and answers of a chat that was handed over, or null when this isn't one. */
function chatTurns(text) {
  const chat = text.startsWith(CHAT_INTRO) && /<chat>\n([\s\S]*)\n<\/chat>/.exec(text)?.[1];
  if (!chat) return null;
  const turns = [];
  // A cut chat starts in the middle of a message: that piece belongs to no question.
  for (const part of chat.split(/(?:^|\n\n)(?=(?:GM|Claude): )/)) {
    const m = /^(GM|Claude): ([\s\S]*)$/.exec(part);
    if (m) addTo(turns, m[1] === 'GM', m[2].trim());
  }
  return turns;
}

/** Adds a message to the turns; Claude's messages in a row are one answer. */
function addTo(turns, fromGm, text) {
  if (fromGm) turns.push({ question: text, answer: '' });
  else if (turns.length) turns.at(-1).answer += `${turns.at(-1).answer ? '\n\n' : ''}${text}`;
}

function titleOf({ head, tail }) {
  const late = entries(tail);
  const last = (type, key) => late.findLast((e) => e?.type === type && typeof e[key] === 'string' && e[key].trim())?.[key];
  const named = last('custom-title', 'customTitle') ?? last('ai-title', 'aiTitle');
  const first = () => written(entries(head).find((e) => e?.type === 'user' && written(e)));
  return cut((named ?? first() ?? '').replace(/\s+/g, ' ').trim(), TITLE_CHARS) || 'Untitled';
}

/** A name as a file name: nothing that leaves the folder or that Windows refuses. */
function fileName(name) {
  const plain = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80).trim();
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(plain) ? `_${plain}` : plain || 'chat';
}

/** The files of a campaign folder, relative and with /, without hidden ones. */
async function filesIn(root, dir = '', depth = 0, out = []) {
  const list = await fs.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []);
  for (const item of list.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (out.length >= MAX_FILES) break;
    if (item.name.startsWith('.') || item.name === 'node_modules') continue;
    const rel = dir ? `${dir}/${item.name}` : item.name;
    if (item.isFile()) out.push(rel);
    else if (item.isDirectory() && depth < MAX_DEPTH) await filesIn(root, rel, depth + 1, out);
  }
  return out;
}

/** claude(args, { cwd, input }) runs Claude Code once and resolves to its output. */
export function createConversations({ folders, claude, projectsDir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects') }) {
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
  async function open(file, tailBytes = TAIL_BYTES) {
    const read = await ends(file, tailBytes).catch(() => null);
    const cwd = read && startFolder(read.head);
    const root = cwd && folders.find((f) => inside(f, cwd));
    return root ? { ...read, cwd, root } : null;
  }

  async function find(id, tailBytes) {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    const hit = (await files()).find((f) => f.id === id);
    return hit ? open(hit.file, tailBytes) : null;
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
    /** Where a conversation from the chosen folders runs, and what is there to look up; null for any other id. */
    async get(id) {
      const found = await find(id);
      return found && { id, cwd: found.cwd, root: found.root, files: await filesIn(found.root) };
    },
    /** Whether Claude has it open right now (also when that can't be told). */
    async isOpen(id) {
      try {
        return JSON.parse(await claude(['agents', '--json'])).some((s) => s?.sessionId === id);
      } catch {
        return true;
      }
    },
    /** Saves a chat in the first campaign folder and starts a conversation that has read it: { id, title }. */
    async create({ name, text }) {
      const [root] = folders;
      const dir = path.join(root, CHATS_DIR);
      await fs.mkdir(dir, { recursive: true });
      const base = fileName(name);
      let file;
      for (let n = 1; !file; n++) {
        const tryName = `${base}${n > 1 ? ` (${n})` : ''}.md`;
        try {
          await fs.writeFile(path.join(dir, tryName), `${text}\n`, { flag: 'wx' });
          file = tryName;
        } catch (err) {
          if (err.code !== 'EEXIST') throw err;
        }
      }
      const id = randomUUID();
      const cutShort = text.length > CHAT_CHARS;
      const input = [
        `${CHAT_INTRO} It continues here, so treat it as the earlier part of this conversation.`,
        cutShort ? `It is long, so this is only its latest part. The whole chat is in ${CHATS_DIR}/${file}; look there for anything older.` : '',
        `<chat>\n${cutShort ? `…${text.slice(-CHAT_CHARS)}` : text}\n</chat>`,
        'Reply only with: Ready.',
      ].filter(Boolean).join('\n\n');
      try {
        await claude(['-p', '--session-id', id, '--name', name, '--model', 'haiku', '--strict-mcp-config', '--setting-sources', 'project', '--tools', '', '--system-prompt-snapshot', 'off'], { cwd: root, input });
      } catch (err) {
        await fs.rm(path.join(dir, file), { force: true });
        throw err;
      }
      return { id, title: name };
    },
    /** The last few messages, to check it is the right one: [{ who: 'gm' | 'claude', text }]; null when not found. */
    async preview(id) {
      const read = await find(id);
      if (!read) return null;
      return entries(read.tail)
        .map((e) => ({ who: e?.type === 'user' ? 'gm' : 'claude', text: cut(written(e), PREVIEW_CHARS) }))
        .filter((m) => m.text)
        .slice(-PREVIEW_MESSAGES);
    },
    /** What was asked and answered in it, to show again: { turns: [{ question, answer }], more }; null when not found. */
    async history(id) {
      const read = await find(id, HISTORY_BYTES);
      if (!read) return null;
      const turns = [];
      let handedOver = false;
      for (const entry of entries(read.tail)) {
        const text = written(entry);
        if (!text) continue;
        const fromGm = entry.type === 'user';
        const chat = fromGm ? chatTurns(text) : null;
        if (chat) turns.push(...chat);
        // Claude's "Ready." after a chat was handed over answers nothing.
        else if (fromGm || !handedOver) addTo(turns, fromGm, text);
        if (fromGm) handedOver = !!chat;
      }
      const answered = turns.filter((t) => t.answer);
      return {
        turns: answered.slice(-HISTORY_TURNS).map((t) => ({ question: cut(t.question, HISTORY_QUESTION_CHARS), answer: t.answer })),
        more: !read.whole || answered.length > HISTORY_TURNS,
      };
    },
  };
}
