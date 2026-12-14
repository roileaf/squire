import fs from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '../fs-atomic.js';

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const FILE = 'assistant-transcripts.json';

const pad = (n) => String(n).padStart(2, '0');

function clock(ms) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const newest = (list) => list.reduce((max, l) => Math.max(max, l.at), -Infinity);

/**
 * Speech transcript per world. In memory only, unless opened with openTranscript (then also saved to
 * the bot's data dir so a restart or a failed summary loses nothing). Never logged. A world goes once
 * its newest line is maxAgeMs old (a long session keeps its start).
 * onChange(kind) is told 'add' or 'remove' after each change (the saved store writes on it).
 */
export function createTranscript({ maxAgeMs = 7 * DAY_MS, now = Date.now, initial = {}, onChange = () => {} } = {}) {
  const worlds = new Map(Object.entries(initial));

  /** Drops worlds whose newest line is too old; true when one went. */
  function prune() {
    const cutoff = now() - maxAgeMs;
    let dropped = false;
    for (const [world, list] of worlds) {
      if (!list.length || newest(list) < cutoff) {
        worlds.delete(world);
        dropped = true;
      }
    }
    return dropped;
  }

  return {
    add(world, { userId, name, text, at }) {
      const list = worlds.get(world) ?? [];
      list.push({ userId, name, text, at });
      worlds.set(world, list);
      prune();
      onChange('add');
    },
    lines(world, { sinceMs } = {}) {
      if (prune()) onChange('remove');
      const list = worlds.get(world) ?? [];
      return (sinceMs == null ? list : list.filter((l) => l.at >= sinceMs)).slice();
    },
    removeUser(userId) {
      let removed = 0;
      for (const [world, list] of worlds) {
        const kept = list.filter((l) => l.userId !== userId);
        removed += list.length - kept.length;
        if (kept.length) worlds.set(world, kept);
        else worlds.delete(world);
      }
      if (removed) onChange('remove');
      return removed;
    },
    clear(world) {
      if (worlds.delete(world)) onChange('remove');
    },
    format(lines) {
      return lines.map((l) => `[${clock(l.at)}] ${l.name}: ${l.text}`).join('\n');
    },
    /** Plain copy of every world's lines (what gets saved). */
    snapshot() {
      prune();
      return Object.fromEntries([...worlds].map(([w, list]) => [w, list.map((l) => ({ ...l }))]));
    },
  };
}

/** Valid saved lines only (a hand-edited or partial file must not break the assistant). */
function cleanSaved(parsed) {
  const out = {};
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
  for (const [world, list] of Object.entries(parsed)) {
    if (!Array.isArray(list)) continue;
    const lines = list
      .filter((l) => l && typeof l.text === 'string' && Number.isFinite(l.at))
      .map((l) => ({ userId: String(l.userId ?? ''), name: String(l.name ?? ''), text: l.text, at: l.at }));
    if (lines.length) out[world] = lines;
  }
  return out;
}

/**
 * The transcript, saved to <dataDir>/assistant-transcripts.json: written debounceMs after new lines,
 * at once after a clear or an opt-out removal. A corrupt file is moved aside and the store starts empty.
 */
export async function openTranscript({ dataDir, debounceMs = 3000, ...options } = {}) {
  await fs.mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, FILE);
  let raw = null;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  let initial = {};
  if (raw !== null) {
    try {
      initial = cleanSaved(JSON.parse(raw));
    } catch {
      const aside = `${file}.corrupt-${Date.now()}`;
      await fs.rename(file, aside).catch(() => {});
      console.warn(`[squire] assistant: ${FILE} was unreadable; starting with no saved transcript (moved to ${path.basename(aside)})`);
    }
  }

  let store = null;
  let timer = null;
  let chain = Promise.resolve();
  function persist() {
    clearTimeout(timer);
    timer = null;
    const json = JSON.stringify(store.snapshot());
    const next = chain.then(() => writeFileAtomic(file, json));
    chain = next.catch((err) => console.warn(`[squire] assistant: could not save the transcript: ${err?.message ?? err}`));
    return next;
  }

  store = createTranscript({
    ...options,
    initial,
    onChange(kind) {
      if (kind === 'remove') {
        persist().catch(() => {});
      } else if (!timer) {
        timer = setTimeout(() => { persist().catch(() => {}); }, debounceMs);
        timer.unref?.();
      }
    },
  });
  // Worlds that aged out while the bot was off leave the file now.
  if (Object.keys(store.snapshot()).length !== Object.keys(initial).length) persist().catch(() => {});

  return {
    ...store,
    /** Writes anything pending now, and waits for it. */
    async flush() {
      if (timer) persist().catch(() => {});
      await chain;
    },
  };
}
