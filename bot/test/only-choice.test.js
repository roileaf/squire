// A menu with one roll in it picks that roll by itself (/request and /roll forms).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createStore } from '../src/store.js';
import { createHandlers } from '../src/handlers.js';
import { makeClient, makeInteraction } from './fakes.js';

const worlds = JSON.parse(readFileSync(new URL('./fixtures/worlds.json', import.meta.url)));
const A = '111111111111111111'; // Valeros
const GM = '999999999999999999';

let store;
let h;

beforeEach(async () => {
  store = await createStore(await fs.mkdtemp(path.join(os.tmpdir(), 'dr-oc-')));
  for (const w of worlds) await store.setSnapshot({ ...structuredClone(w), syncedAt: new Date().toISOString() });
  h = createHandlers({ store, gmIds: new Set([GM]), rng: () => 0.5, client: makeClient(), log: { warn() {}, error() {} } });
});

const cmd = (commandName, userId) => makeInteraction({ commandName, userId, values: {}, channelId: 'kchan' });
const last = (i) => i.calls.updates.at(-1);
const menu = (payload, id) => payload.components.flatMap((r) => r.components).find((c) => c.custom_id === id);
const pickedIn = (payload, id) => menu(payload, id).options.filter((o) => o.default).map((o) => o.value);

async function select(customId, values, userId = GM) {
  const i = Object.assign(makeInteraction({ type: 'select', customId, userId, channelId: 'kchan' }), { values });
  await h.onSelect(i);
  return last(i);
}
async function press(customId, userId = GM) {
  const i = makeInteraction({ type: 'button', customId, userId, channelId: 'kchan' });
  await h.onButton(i);
  return i;
}

const player = (id = A) => select('dr:rqf:1:player', [id]);
const group = (g) => select('dr:rqf:1:group', [g]);
const rolls = (...keys) => select('dr:rqf:1:rolls', keys);

test('/request: Perception shows first and is its only roll, so it is picked and Send works', async () => {
  await h.onCommand(cmd('request', GM));
  const form = await player();
  assert.match(form.content, /Rolls: Perception$/m);
  assert.deepEqual(pickedIn(form, 'dr:rqf:1:rolls'), ['perception']);
  assert.equal(menu(form, 'dr:rqf:1:send').disabled, false);
  await press('dr:rqf:1:send');
  assert.deepEqual(store.getRequest(1).keys, ['perception']);
});

test('/request: a roll picked only because the form opened on it goes away with another kind', async () => {
  await h.onCommand(cmd('request', GM));
  await player();
  assert.match((await group('Skill')).content, /Rolls: —$/m);
  assert.match((await rolls('skill:athletics')).content, /Rolls: Athletics$/m);
});

test('/request: choosing a kind with one roll adds it to the rolls already picked, and it stays', async () => {
  await h.onCommand(cmd('request', GM));
  await player();
  await group('Skill');
  await rolls('skill:athletics');
  assert.match((await group('Perception')).content, /Rolls: Athletics · Perception /);
  assert.match((await group('Skill')).content, /Rolls: Athletics · Perception /);
});

test('/request: the picked roll can be taken off again', async () => {
  await h.onCommand(cmd('request', GM));
  await player();
  const form = await rolls();
  assert.match(form.content, /Rolls: —$/m);
  assert.equal(menu(form, 'dr:rqf:1:send').disabled, true);
});

test('/request: a roll the GM set a DC for stays when the kind changes', async () => {
  await h.onCommand(cmd('request', GM));
  await player();
  await h.onModal(makeInteraction({ type: 'modal', customId: 'dr:rqfdc:1', userId: GM, channelId: 'kchan', fields: { dc0: '15' } }));
  assert.match((await group('Skill')).content, /Rolls: Perception \(DC 15\)$/m);
});

test('/request: with four rolls picked, a kind with one roll opens without an error or a fifth roll', async () => {
  const world = structuredClone(worlds.find((w) => w.actors.some((a) => a.ownerDiscordId === A)));
  const actor = world.actors.find((a) => a.ownerDiscordId === A);
  const skill = actor.rollables.find((r) => r.key === 'skill:athletics');
  for (const n of ['one', 'two']) actor.rollables.push({ ...skill, key: `skill:${n}`, label: n });
  await store.setSnapshot({ ...world, syncedAt: new Date().toISOString() });
  await h.onCommand(cmd('request', GM));
  await player();
  await group('Skill');
  await rolls('skill:athletics', 'skill:stealth', 'skill:one', 'skill:two');
  const form = await group('Perception');
  assert.ok(form, 'the form still opens the kind');
  assert.doesNotMatch(form.content, /Perception/);
});

test('/roll: Perception shows first and is its only roll, so Roll works right away', async () => {
  const open = cmd('roll', A);
  await h.onCommand(open);
  const form = open.calls.replies[0];
  assert.match(form.content, /Roll: Perception/);
  assert.equal(menu(form, 'dr:f:1:go').disabled, false);
  await press('dr:f:1:go', A);
  assert.equal(store.getRoll(1).key, 'perception');
});

test('/roll: the roll picked by the form goes away with another kind, one the player picked stays', async () => {
  await h.onCommand(cmd('roll', A));
  const skills = await select('dr:f:1:group', ['Skill'], A);
  assert.match(skills.content, /Roll: —/);
  assert.equal(menu(skills, 'dr:f:1:go').disabled, true);
  await select('dr:f:1:key', ['skill:athletics'], A);
  assert.match((await select('dr:f:1:group', ['Skill Action'], A)).content, /Roll: Athletics/);
  assert.match((await select('dr:f:1:group', ['Perception'], A)).content, /Roll: Perception/);
});
