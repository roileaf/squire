import { MODULE_ID, getSetting, isPrimaryGM } from './settings.js';
import { botRequest, notifyOnce } from './api.js';
import { buildSnapshot, mappedActorIds } from './snapshot.js';
import { kingdomActor, kingdomFlag, KINGDOM_MODULE } from './adapters/pf2e-kingdom.js';
import { isSettlementScene } from './lib/kingdom-scenes.js';

const DEBOUNCE_MS = 10_000;
export const syncState = { lastSync: null, lastError: null };

export async function syncNow() {
  try {
    const snapshot = await buildSnapshot();
    await botRequest('POST', '/api/snapshot', snapshot);
    syncState.lastSync = new Date();
    syncState.lastError = null;
    Hooks.callAll(`${MODULE_ID}.synced`, syncState);
    return { ok: true, actors: snapshot.actors.length };
  } catch (err) {
    syncState.lastError = err.message;
    Hooks.callAll(`${MODULE_ID}.synced`, syncState);
    return { ok: false, error: err.message };
  }
}

let timer = null;
function scheduleSync() {
  if (!isPrimaryGM() || !getSetting('autoSync')) return;
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const res = await syncNow();
    if (!res.ok) notifyOnce(res.error);
  }, DEBOUNCE_MS);
}

/** An actor on the active scene's tokens (a possible attack target, linked or not). */
function onActiveScene(actor) {
  const scene = game.scenes.active;
  if (!scene || !actor) return false;
  if (actor.isToken) return actor.token?.parent?.id === scene.id;
  return scene.tokens.some((t) => t.actorId === actor.id);
}

async function syncIfMapped(actor) {
  if (!actor) return;
  if (onActiveScene(actor) || (await mappedActorIds()).has(actor.id)) scheduleSync();
}

const onActiveSceneDoc = (doc) => doc?.parent?.id && doc.parent.id === game.scenes.active?.id;

/** Is this scene one of the kingdom's settlement scenes? Never throws (hooks must stay quiet). */
function settlementScene(sceneId) {
  try {
    const actor = sceneId ? kingdomActor() : null;
    return Boolean(actor) && isSettlementScene(kingdomFlag(actor), sceneId);
  } catch {
    return false;
  }
}

/** A structure's token or tile changed on a settlement scene, even an inactive one. */
const onSettlementSceneDoc = (doc) => settlementScene(doc?.parent?.id);

/** A structure NPC (carrying Kingmaker Tools' structureData flag) with a token on a settlement scene. */
function isSettlementStructure(actor) {
  try {
    if (actor?.type !== 'npc' || !actor.getFlag(KINGDOM_MODULE, 'structureData')) return false;
    return game.scenes.some((scene) => settlementScene(scene.id) && scene.tokens.some((t) => t.actorId === actor.id));
  } catch {
    return false;
  }
}

export function initAutoSync() {
  Hooks.on('updateActor', (actor, changes) => {
    if (actor.type === 'party' && changes?.flags?.['pf2e-kingmaker-tools']) scheduleSync();
    else if (isSettlementStructure(actor)) scheduleSync();
    else syncIfMapped(actor);
  });
  // An item (e.g. the slowed condition) on a PC, a creature on the active scene, or a structure NPC on
  // any settlement scene, active or not.
  for (const hook of ['createItem', 'updateItem', 'deleteItem']) {
    Hooks.on(hook, (item) => (isSettlementStructure(item?.parent) ? scheduleSync() : syncIfMapped(item?.parent)));
  }
  // Attack targets: creatures added/removed/changed on the active scene, or a new active scene.
  for (const hook of ['createToken', 'updateToken', 'deleteToken']) {
    Hooks.on(hook, (token) => (onActiveSceneDoc(token) || onSettlementSceneDoc(token)) && scheduleSync());
  }
  // Structures built, moved or removed on any settlement scene, active or not.
  for (const hook of ['createTile', 'updateTile', 'deleteTile']) {
    Hooks.on(hook, (tile) => onSettlementSceneDoc(tile) && scheduleSync());
  }
  Hooks.on('updateScene', (scene, changes) => 'active' in changes && scheduleSync());
  // A user's assigned character changed.
  Hooks.on('updateUser', (user, changes) => 'character' in changes && scheduleSync());

  // How secret results reach the GM changed (the first change creates the setting).
  for (const hook of ['createSetting', 'updateSetting']) {
    Hooks.on(hook, (setting) => setting?.key === `${MODULE_ID}.secretInChannel` && scheduleSync());
  }

  if (isPrimaryGM() && getSetting('autoSync') && getSetting('botUrl')) {
    syncNow().then((res) => !res.ok && notifyOnce(res.error));
  }
}

export { scheduleSync };
