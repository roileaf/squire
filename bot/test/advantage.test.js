import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoMode } from '../src/advantage.js';

const ADV = ['advantage', 'disadvantage'];
const atk = (extra = {}) => ({ key: 'attack:a', group: 'Attack', modes: ADV, range: 'melee', ...extra });

test('nothing applies: null', () => {
  assert.equal(autoMode(atk(), { statuses: [] }, { statuses: [] }), null);
  assert.equal(autoMode({ key: 'check:str', group: 'Ability Check', modes: ADV }, { statuses: ['poisoned'] }), null);
});

test('rolls without advantage modes are left alone', () => {
  assert.equal(autoMode({ group: 'Attack', modes: [] }, { statuses: ['poisoned'] }), null);
});

test('poisoned attacker attacks with disadvantage', () => {
  assert.deepEqual(autoMode(atk(), { statuses: ['poisoned'] }, null), { mode: 'disadvantage', reason: 'Poisoned' });
});

test('restrained target gives advantage, invisible target disadvantage', () => {
  assert.deepEqual(autoMode(atk(), {}, { statuses: ['restrained'] }), { mode: 'advantage', reason: 'target Restrained' });
  assert.deepEqual(autoMode(atk(), {}, { statuses: ['invisible'] }), { mode: 'disadvantage', reason: 'target Invisible' });
});

test('prone target: advantage in melee, disadvantage at range', () => {
  assert.equal(autoMode(atk(), {}, { statuses: ['prone'] }).mode, 'advantage');
  assert.equal(autoMode(atk({ range: 'ranged' }), {}, { statuses: ['prone'] }).mode, 'disadvantage');
});

test('advantage and disadvantage cancel', () => {
  const out = autoMode(atk(), { statuses: ['poisoned'] }, { statuses: ['stunned'] });
  assert.equal(out.mode, null);
  assert.match(out.reason, /cancel/);
});

test('checks and saves use the mode the system worked out, named by the conditions', () => {
  const save = { key: 'save:dex', group: 'Save', modes: ADV, defaultMode: 'disadvantage' };
  assert.deepEqual(autoMode(save, { statuses: ['restrained'] }), { mode: 'disadvantage', reason: 'Restrained' });
  assert.deepEqual(autoMode({ ...save, defaultMode: 'advantage' }, {}), { mode: 'advantage', reason: 'effects on the sheet' });
});
