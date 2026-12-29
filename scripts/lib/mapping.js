const DISCORD_ID = /^\d{17,20}$/;

/** A typed list of Discord IDs → { ids (each once), bad (the first entry that isn't an ID, or null) }. */
export function discordIds(text) {
  const parts = String(text ?? '').split(/[\s,]+/).filter(Boolean);
  return { ids: [...new Set(parts.filter((p) => DISCORD_ID.test(p)))], bad: parts.find((p) => !DISCORD_ID.test(p)) ?? null };
}

/**
 * Validate Discord ↔ PC mappings. Rows: { discordId, foundryUserId, actorId } where actorId is the resolved PC.
 * Blank discordId rows mean "not linked" and are ignored.
 */
export function validateMappings(rows) {
  const seenDiscord = new Set();
  const seenActor = new Set();
  for (const row of rows) {
    const discordId = String(row.discordId ?? '').trim();
    if (!discordId) continue;
    if (!DISCORD_ID.test(discordId)) return { ok: false, error: 'bad-id', discordId: row.discordId };
    if (seenDiscord.has(discordId)) return { ok: false, error: 'duplicate-discord', discordId };
    seenDiscord.add(discordId);
    if (row.actorId) {
      if (seenActor.has(row.actorId)) return { ok: false, error: 'duplicate-actor', actorId: row.actorId };
      seenActor.add(row.actorId);
    }
  }
  return { ok: true };
}
