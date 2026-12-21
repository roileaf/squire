import { MODULE_ID, registerSettings, isPrimaryGM, migrateLegacySettings, getSetting } from './settings.js';
import { MappingApp } from './mapping-app.js';
import { SearchApp } from './search-app.js';
import { SpellingsApp } from './spellings-app.js';
import { openAssistant } from './assistant-app.js';
import { initSearchSync, uploadSearchIndex } from './search-sync.js';
import { initMapSync, syncMap } from './map-sync.js';
import { initAutoSync, syncNow } from './sync.js';
import { initImporter, importRolls, initOutcomeForGMs } from './importer.js';
import { buildSnapshot } from './snapshot.js';
import { SUPPORTED_SYSTEMS } from './adapters/index.js';

Hooks.once('init', () => {
  registerSettings(MappingApp, SearchApp, SpellingsApp);
  initOutcomeForGMs();
  game.modules.get(MODULE_ID).api = { buildSnapshot, syncNow, importRolls, uploadSearchIndex, syncMap, openSetup: () => new MappingApp().render(true), openAssistant };
});

// Live assistant: a GM-only button on the token controls, only when the setting is on.
Hooks.on('getSceneControlButtons', (controls) => {
  if (!game.user.isGM || !getSetting('assistant') || !controls.tokens?.tools) return;
  controls.tokens.tools.squireAssistant = {
    name: 'squireAssistant',
    title: 'SQUIRE.Assistant.Title',
    icon: 'fa-solid fa-hat-wizard',
    button: true,
    order: 100,
    onChange: () => openAssistant(),
  };
});

Hooks.once('ready', async () => {
  if (!SUPPORTED_SYSTEMS.includes(game.system.id)) {
    if (isPrimaryGM()) ui.notifications.warn(game.i18n.format('SQUIRE.Errors.Unsupported', { system: game.system.title ?? game.system.id }));
    return;
  }
  await migrateLegacySettings();
  initAutoSync();
  initImporter();
  initSearchSync();
  initMapSync();
});
