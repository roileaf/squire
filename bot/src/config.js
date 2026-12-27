import { existsSync } from 'node:fs';
import path from 'node:path';

const DISCORD_VARS = ['DISCORD_TOKEN', 'DISCORD_CLIENT_ID', 'DISCORD_GUILD_ID'];
const SERVER_VARS = ['FOUNDRY_TOKEN', 'FOUNDRY_ORIGIN', 'GM_DISCORD_IDS'];

const idSet = (value) => new Set(String(value).split(',').map((s) => s.trim()).filter(Boolean));

/** Read bot config from env. Throws naming every missing variable. */
export function loadConfig(env = process.env, { registerOnly = false } = {}) {
  const required = registerOnly ? DISCORD_VARS : [...DISCORD_VARS, ...SERVER_VARS];
  const missing = required.filter((k) => !env[k] || !String(env[k]).trim());
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')} (see .env.example)`);
  return {
    discordToken: env.DISCORD_TOKEN,
    clientId: env.DISCORD_CLIENT_ID,
    guildId: env.DISCORD_GUILD_ID,
    foundryToken: env.FOUNDRY_TOKEN,
    foundryOrigin: env.FOUNDRY_ORIGIN,
    gmIds: env.GM_DISCORD_IDS ? idSet(env.GM_DISCORD_IDS) : new Set(),
    allowedChannels: env.ALLOWED_CHANNEL_IDS ? idSet(env.ALLOWED_CHANNEL_IDS) : null,
    typedRolls: env.TYPED_ROLLS === 'on',
    port: Number(env.PORT) || 8787,
    dataDir: env.DATA_DIR || './data',
  };
}

/**
 * True if `dir` is inside a Foundry module folder (an ancestor has module.json).
 * Foundry serves module folders over HTTP, so .env and data/ would be public there.
 */
export function insideFoundryModule(dir, exists = existsSync) {
  let current = path.resolve(dir);
  for (let i = 0; i < 4; i++) {
    if (exists(path.join(current, 'module.json'))) return true;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return false;
}

/** Load ./.env into process.env if present (Node >= 20.12). */
export function loadDotEnv() {
  try {
    process.loadEnvFile?.('.env');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}
