import fs from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from './fs-atomic.js';

/** Remembers which conversation Claude's apps write to, also after a restart: { get, set }. */
export async function openChoice(dataDir) {
  const file = path.join(dataDir, 'connector.json');
  let id = null;
  try {
    const saved = JSON.parse(await fs.readFile(file, 'utf8')).conversation;
    if (typeof saved === 'string') id = saved;
  } catch {
    // None yet, or unreadable: the next choice writes it anew.
  }
  return {
    get: () => id,
    async set(next) {
      if (next === id) return;
      id = next;
      await writeFileAtomic(file, JSON.stringify({ conversation: id }));
    },
  };
}
