// `/r 1d20+5 "upkeep"` pasted whole: Discord sends that as an ordinary message, not a command. With
// TYPED_ROLLS=on (and Message Content Intent on in the developer portal) the bot rolls it anyway.

const MAX_LINES = 10;

/** What follows "/r" on each such line of a message that starts with one. */
export function typedRolls(content) {
  const lines = String(content ?? '').trim().split(/\r?\n/).map((line) => /^\s*\/r\s+(\S.*)$/i.exec(line)?.[1].trim());
  return lines[0] ? lines.filter(Boolean).slice(0, MAX_LINES) : [];
}

// Application flags: GATEWAY_MESSAGE_CONTENT (verified bots) and its _LIMITED form (bots in under 100 servers).
const MESSAGE_CONTENT = (1 << 18) | (1 << 19);

/** Asking for the intent while it's off in the portal makes Discord refuse the whole login, so check first. */
export const canReadMessages = (flags) => (Number(flags ?? 0) & MESSAGE_CONTENT) !== 0;
