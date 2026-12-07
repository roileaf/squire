const HOUR_MS = 3600_000;

const pad = (n) => String(n).padStart(2, '0');

function clock(ms) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** In-memory speech transcript per world. Never persisted or logged. */
export function createTranscript({ maxAgeMs = 6 * HOUR_MS, now = Date.now } = {}) {
  const worlds = new Map();

  return {
    add(world, { userId, name, text, at }) {
      const list = worlds.get(world) ?? [];
      list.push({ userId, name, text, at });
      const cutoff = now() - maxAgeMs;
      worlds.set(world, list.filter((l) => l.at >= cutoff));
    },
    lines(world, { sinceMs } = {}) {
      const list = worlds.get(world) ?? [];
      return (sinceMs == null ? list : list.filter((l) => l.at >= sinceMs)).slice();
    },
    removeUser(userId) {
      let removed = 0;
      for (const [world, list] of worlds) {
        const kept = list.filter((l) => l.userId !== userId);
        removed += list.length - kept.length;
        worlds.set(world, kept);
      }
      return removed;
    },
    clear(world) {
      worlds.delete(world);
    },
    format(lines) {
      return lines.map((l) => `[${clock(l.at)}] ${l.name}: ${l.text}`).join('\n');
    },
  };
}
