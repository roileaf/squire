import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapRelevantUpdate, mapRelevantActorUpdate, debounceDelay } from './map-changes.js';

test('token moves, resizes, art, vision and light changes reach the map', () => {
  for (const changes of [{ x: 100 }, { y: 5 }, { width: 2 }, { hidden: true }, { texture: { src: 'a.webp' } }, { 'texture.src': 'a.webp' }, { sight: { range: 60 } }, { light: { dim: 20 } }, { rotation: 90 }, { disposition: -1 }, { name: 'Bob' }, { detectionModes: [] }]) {
    assert.equal(mapRelevantUpdate('Token', { _id: 't', ...changes }), true, JSON.stringify(changes));
  }
});

test('token flag writes, elevation, sort and unlinked HP changes do not', () => {
  for (const changes of [{ flags: { animater: { smoke: 1 } } }, { 'flags.pf2e-visioner.visibility': {} }, { elevation: 10 }, { sort: 3 }, { delta: { system: { attributes: { hp: { value: 3 } } } } }, { _stats: { modifiedTime: 1 } }]) {
    assert.equal(mapRelevantUpdate('Token', { _id: 't', ...changes }), false, JSON.stringify(changes));
  }
});

test('an unlinked token whose own speed changes reaches the map', () => {
  assert.equal(mapRelevantUpdate('Token', { _id: 't', delta: { system: { attributes: { speed: { value: 20 } } } } }), true);
  assert.equal(mapRelevantUpdate('Token', { _id: 't', delta: { 'system.attributes.speed.value': 20 } }), true);
});

test('walls: geometry and door state count, flags do not', () => {
  assert.equal(mapRelevantUpdate('Wall', { _id: 'w', ds: 1 }), true);
  assert.equal(mapRelevantUpdate('Wall', { _id: 'w', c: [0, 0, 1, 1] }), true);
  assert.equal(mapRelevantUpdate('Wall', { _id: 'w', flags: { x: 1 } }), false);
});

test('tiles and lights: drawn fields count, flags do not', () => {
  assert.equal(mapRelevantUpdate('Tile', { _id: 'a', hidden: true }), true);
  assert.equal(mapRelevantUpdate('Tile', { _id: 'a', flags: { levels: {} } }), false);
  assert.equal(mapRelevantUpdate('AmbientLight', { _id: 'l', config: { dim: 5 } }), true);
  assert.equal(mapRelevantUpdate('AmbientLight', { _id: 'l', flags: { x: 1 } }), false);
});

test('scenes: darkness, fog, background count; other modules\' flag writes do not', () => {
  assert.equal(mapRelevantUpdate('Scene', { _id: 's', environment: { darknessLevel: 0.5 } }), true);
  assert.equal(mapRelevantUpdate('Scene', { _id: 's', 'environment.darknessLevel': 0.5 }), true);
  assert.equal(mapRelevantUpdate('Scene', { _id: 's', fog: { mode: 1 } }), true);
  assert.equal(mapRelevantUpdate('Scene', { _id: 's', background: { src: 'b.webp' } }), true);
  assert.equal(mapRelevantUpdate('Scene', { _id: 's', flags: { animater: { smoke: [] } } }), false);
  assert.equal(mapRelevantUpdate('Scene', { _id: 's', 'flags.storyframe.data': {} }), false);
});

test('unknown types and odd input', () => {
  assert.equal(mapRelevantUpdate('Region', { _id: 'r' }), true);
  assert.equal(mapRelevantUpdate('Token', null), false);
});

test('actors: ownership and speed count, HP and flags do not', () => {
  assert.equal(mapRelevantActorUpdate({ ownership: { u1: 3 } }), true);
  assert.equal(mapRelevantActorUpdate({ 'ownership.u1': 3 }), true);
  assert.equal(mapRelevantActorUpdate({ system: { attributes: { speed: { value: 30 } } } }), true);
  assert.equal(mapRelevantActorUpdate({ system: { attributes: { movement: { walk: 30 } } } }), true);
  assert.equal(mapRelevantActorUpdate({ system: { attributes: { hp: { value: 1 } } } }), false);
  assert.equal(mapRelevantActorUpdate({ flags: { x: 1 } }), false);
  assert.equal(mapRelevantActorUpdate(undefined), false);
});

test('debounce waits the usual delay but never past maxWait from the first change', () => {
  assert.equal(debounceDelay(0, null, 3000, 15000), 3000);
  assert.equal(debounceDelay(1000, 0, 3000, 15000), 3000);
  assert.equal(debounceDelay(13000, 0, 3000, 15000), 2000);
  assert.equal(debounceDelay(20000, 0, 3000, 15000), 0);
});
