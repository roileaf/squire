import { firstLegacy } from './lib/legacy.js';

export const MODULE_ID = 'squire';

export const getSetting = (key) => game.settings.get(MODULE_ID, key);
export const setSetting = (key, value) => game.settings.set(MODULE_ID, key, value);

/** True only on the one active GM that should talk to the bot. */
export function isPrimaryGM() {
  return !!game.user?.isGM && !!game.users.activeGM?.isSelf;
}

export function registerSettings(MappingApp, SearchApp, SpellingsApp) {
  // Bot connection: client scope so the token never lands in world data players can read.
  // Edited in the GM-only setup window, not the general settings list.
  game.settings.register(MODULE_ID, 'botUrl', { scope: 'client', config: false, type: String, default: '' });
  game.settings.register(MODULE_ID, 'botToken', { scope: 'client', config: false, type: String, default: '' });

  game.settings.register(MODULE_ID, 'mappings', { scope: 'world', config: false, type: Array, default: [] });
  // Discord channel IDs (comma-separated) that belong to this campaign.
  game.settings.register(MODULE_ID, 'channels', { scope: 'world', config: false, type: String, default: '' });
  // Discord user IDs (comma-separated) of this campaign's GMs. Empty: the bot's own list (GM_DISCORD_IDS).
  game.settings.register(MODULE_ID, 'gmIds', { scope: 'world', config: false, type: String, default: '' });
  game.settings.register(MODULE_ID, 'lastImportedId', { scope: 'world', config: false, type: Number, default: 0 });
  game.settings.register(MODULE_ID, 'legacyMigrated', { scope: 'world', config: false, type: Boolean, default: false });

  game.settings.register(MODULE_ID, 'autoSync', {
    name: 'SQUIRE.Settings.AutoSync.Name',
    hint: 'SQUIRE.Settings.AutoSync.Hint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true,
  });
  game.settings.register(MODULE_ID, 'importRolls', {
    name: 'SQUIRE.Settings.ImportRolls.Name',
    hint: 'SQUIRE.Settings.ImportRolls.Hint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true,
  });

  // Synced to the bot in the snapshot (sync.js syncs when it changes).
  game.settings.register(MODULE_ID, 'secretInChannel', {
    name: 'SQUIRE.Settings.SecretInChannel.Name',
    hint: 'SQUIRE.Settings.SecretInChannel.Hint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, 'kingdomSync', {
    name: 'SQUIRE.Settings.KingdomSync.Name',
    hint: 'SQUIRE.Settings.KingdomSync.Hint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, 'mapSync', {
    name: 'SQUIRE.Settings.MapSync.Name',
    hint: 'SQUIRE.Settings.MapSync.Hint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true,
  });

  // /search: which compendiums the bot can read, and what was last uploaded.
  game.settings.register(MODULE_ID, 'searchSync', {
    name: 'SQUIRE.Settings.SearchSync.Name',
    hint: 'SQUIRE.Settings.SearchSync.Hint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: true,
  });
  game.settings.register(MODULE_ID, 'searchPacks', { scope: 'world', config: false, type: Object, default: { chosen: false, packs: [] } });
  game.settings.register(MODULE_ID, 'searchSignature', { scope: 'world', config: false, type: String, default: '' });
  game.settings.register(MODULE_ID, 'searchLast', { scope: 'world', config: false, type: Object, default: {} });

  // Live GM assistant (needs the bot running with ASSISTANT=on). GM-only window and button.
  game.settings.register(MODULE_ID, 'assistant', {
    name: 'SQUIRE.Assistant.Settings.Enabled.Name',
    hint: 'SQUIRE.Assistant.Settings.Enabled.Hint',
    scope: 'world',
    config: true,
    type: Boolean,
    default: false,
    requiresReload: true,
  });
  game.settings.register(MODULE_ID, 'assistantBudget', {
    name: 'SQUIRE.Assistant.Settings.Budget.Name',
    hint: 'SQUIRE.Assistant.Settings.Budget.Hint',
    scope: 'world',
    config: true,
    type: Number,
    default: 15000,
    range: { min: 5000, max: 150000, step: 5000 },
  });
  // Speaker names as the GM wants them written: [{ name, spelled }] (the bot respells the table talk).
  game.settings.register(MODULE_ID, 'assistantNames', { scope: 'world', config: false, type: Array, default: [] });
  game.settings.register(MODULE_ID, 'assistantPacks', { scope: 'world', config: false, type: Array, default: [] });
  game.settings.register(MODULE_ID, 'assistantNotesId', { scope: 'world', config: false, type: String, default: '' });
  // "Use local model" ticks in the assistant window (only matter when the bot has a local model set up).
  // Journals and actors pinned to the assistant window as extra context: [{ uuid, name, kind }].
  game.settings.register(MODULE_ID, 'assistantPinned', { scope: 'world', config: false, type: Array, default: [] });
  // The Claude conversation the assistant continues: { id, title }. Per browser: it is this GM's own.
  game.settings.register(MODULE_ID, 'assistantConversation', { scope: 'client', config: false, type: Object, default: {} });
  // Answer language picked in the assistant window; '' = follow the typed question / table talk.
  game.settings.register(MODULE_ID, 'assistantLanguage', { scope: 'world', config: false, type: String, default: '' });
  game.settings.register(MODULE_ID, 'assistantLocal', { scope: 'world', config: false, type: Object, default: { summary: true, fast: true } });

  game.settings.registerMenu(MODULE_ID, 'setup', {
    name: 'SQUIRE.Settings.Setup.Name',
    label: 'SQUIRE.Settings.Setup.Label',
    hint: 'SQUIRE.Settings.Setup.Hint',
    icon: 'fa-brands fa-discord',
    type: MappingApp,
    restricted: true,
  });
  if (SearchApp) {
    game.settings.registerMenu(MODULE_ID, 'search', {
      name: 'SQUIRE.Settings.Search.Name',
      label: 'SQUIRE.Settings.Search.Label',
      hint: 'SQUIRE.Settings.Search.Hint',
      icon: 'fa-solid fa-magnifying-glass',
      type: SearchApp,
      restricted: true,
    });
  }
  if (SpellingsApp) {
    game.settings.registerMenu(MODULE_ID, 'spellings', {
      name: 'SQUIRE.Assistant.Settings.Spellings.Name',
      label: 'SQUIRE.Assistant.Settings.Spellings.Label',
      hint: 'SQUIRE.Assistant.Settings.Spellings.Hint',
      icon: 'fa-solid fa-language',
      type: SpellingsApp,
      restricted: true,
    });
  }
}

const parseStored = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

const WORLD_KEYS = ['mappings', 'channels', 'lastImportedId', 'autoSync', 'importRolls', 'kingdomSync', 'mapSync', 'searchSync', 'searchPacks', 'searchSignature', 'searchLast'];

/**
 * One-time copy of settings saved under an older id (discord-roller, before that pf2e-discord-roller).
 * Client settings (bot URL/token) are copied in every browser that has them; world
 * settings are copied once by the primary GM.
 */
export async function migrateLegacySettings() {
  for (const key of ['botUrl', 'botToken']) {
    const found = firstLegacy((k) => globalThis.localStorage?.getItem(k), key);
    if (found && !getSetting(key)) await setSetting(key, parseStored(found.value));
  }
  if (!isPrimaryGM() || getSetting('legacyMigrated')) return;
  const world = game.settings.storage.get('world');
  const stored = (k) => (world?.getSetting?.(k) ?? world?.find?.((s) => s.key === k))?.value;
  const copied = [];
  for (const key of WORLD_KEYS) {
    const found = firstLegacy(stored, key);
    if (!found) continue;
    await setSetting(key, parseStored(found.value));
    copied.push(`${found.id}.${key}`);
  }
  await setSetting('legacyMigrated', true);
  if (copied.length) console.log(`${MODULE_ID} | copied ${copied.length} settings from the old module: ${copied.join(', ')}`);
}
