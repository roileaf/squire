// Which document changes the Discord map actually shows. Anything else (flag writes from other
// modules, elevation, HP on an unlinked token, sort order) must not re-send the scene.

/** Top-level fields map-sync reads from each document type. */
const FIELDS = {
  Token: ['actorId', 'actorLink', 'name', 'x', 'y', 'width', 'height', 'disposition', 'hidden', 'displayName', 'texture', 'rotation', 'sight', 'light', 'detectionModes'],
  Wall: ['c', 'move', 'sight', 'light', 'sound', 'door', 'ds'],
  Tile: ['x', 'y', 'width', 'height', 'rotation', 'alpha', 'sort', 'elevation', 'hidden', 'texture'],
  AmbientLight: ['x', 'y', 'rotation', 'hidden', 'walls', 'config'],
  // Scene fields that change the map, its background or its vision (active/navigation/grid are handled apart).
  Scene: ['name', 'navName', 'width', 'height', 'padding', 'background', 'grid', 'tokenVision', 'fog', 'environment', 'foregroundElevation'],
};

/** Actor data paths behind the token speed shown on the map (see actorSpeed in map-scene.js). */
const SPEED_PATHS = [
  ['system', 'attributes', 'speed'],
  ['system', 'attributes', 'movement'],
  ['system', 'movement'],
];

function touches(changes, path) {
  let node = changes;
  for (const key of path) {
    if (!node || typeof node !== 'object') return false;
    if (key in node) node = node[key];
    else if (`-=${key}` in node) return true;
    else {
      // Flattened update keys ("system.attributes.speed.value").
      const prefix = path.slice(path.indexOf(key)).join('.');
      return Object.keys(node).some((k) => k === prefix || k.startsWith(`${prefix}.`));
    }
  }
  return true;
}

const touchesSpeed = (changes) => SPEED_PATHS.some((p) => touches(changes, p));

/** True when an update of this document type changes something on the Discord map. */
export function mapRelevantUpdate(type, changes) {
  if (!changes || typeof changes !== 'object') return false;
  const fields = FIELDS[type];
  if (!fields) return true;
  if (fields.some((f) => f in changes || `-=${f}` in changes || Object.keys(changes).some((k) => k.startsWith(`${f}.`)))) return true;
  // An unlinked token's own actor data: only its speed is shown.
  if (type === 'Token' && changes.delta && touchesSpeed(changes.delta)) return true;
  return false;
}

/** True when an actor update changes who may move its tokens, or the speed the map shows. */
export function mapRelevantActorUpdate(changes) {
  if (!changes || typeof changes !== 'object') return false;
  return 'ownership' in changes || Object.keys(changes).some((k) => k.startsWith('ownership.')) || touchesSpeed(changes);
}

/**
 * Debounce delay that still fires by maxWait after the first queued change, so a steady stream of
 * changes (a token dragged around, a busy combat) can't hold the sync off forever.
 */
export function debounceDelay(now, firstQueuedAt, debounceMs, maxWaitMs) {
  if (firstQueuedAt == null) return debounceMs;
  return Math.max(0, Math.min(debounceMs, firstQueuedAt + maxWaitMs - now));
}
