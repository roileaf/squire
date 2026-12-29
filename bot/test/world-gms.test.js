import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createMapStore } from '../src/map-store.js';
import { createHandlers } from '../src/handlers.js';
import { makeClient, makeInteraction } from './fakes.js';

// Kingmaker names its own GM. Draw Steel names none, so the bot's GMs (GM_DISCORD_IDS) run it.
const worlds = JSON.parse(readFileSync(new URL('./fixtures/worlds.json', import.meta.url)));
const A = '111111111111111111'; // Valeros in Kingmaker, Korva in Draw Steel
const KING_GM = '777777777777777777';
const BOT_GM = '999999999999999999';
const REFUSED = /Only GMs/;

let store;
let maps;
let client;
let h;

async function setGms(gmDiscordIds, worldId = 'kingmaker') {
  await store.setSnapshot({ ...store.getSnapshot(worldId), gmDiscordIds });
}

beforeEach(async () => {
  store = await createStore(await fs.mkdtemp(path.join(os.tmpdir(), 'dr-wg-')));
  for (const w of worlds) await store.setSnapshot({ ...structuredClone(w), syncedAt: new Date().toISOString() });
  await setGms([KING_GM]);
  maps = await createMapStore(await fs.mkdtemp(path.join(os.tmpdir(), 'dr-wg-m-')));
  client = makeClient();
  h = createHandlers({ store, maps, gmIds: new Set([BOT_GM]), rng: () => 0.5, client, log: { warn() {}, error() {} } });
});

const command = async (commandName, userId, values = {}, channelId = 'kchan') => {
  const i = makeInteraction({ commandName, userId, values, channelId });
  await h.onCommand(i);
  return i;
};
const press = async (customId, userId) => {
  const i = makeInteraction({ type: 'button', customId, userId, channelId: 'dm' });
  await h.onButton(i);
  return i;
};
const said = (i) => i.calls.replies.map((r) => r.content ?? '').join('\n');
const dmed = () => [...new Set(client.sent.map((s) => s.userId))];

test("a secret roll goes to its own campaign's GMs only", async () => {
  await command('roll', A, { what: 'skill:stealth', secret: true });
  assert.deepEqual(dmed(), [KING_GM]);
});

test("a campaign that names no GMs keeps the bot's", async () => {
  await command('roll', A, { what: 'test:might', secret: true }, 'dchan');
  assert.deepEqual(dmed(), [BOT_GM]);
  for (const none of [[], undefined, 'junk', ['not an id', 7]]) {
    client.sent.length = 0;
    await setGms(none);
    await command('roll', A, { what: 'skill:stealth', secret: true });
    assert.deepEqual(dmed(), [BOT_GM], JSON.stringify(none));
  }
});

test('several GMs can share a campaign', async () => {
  await setGms([KING_GM, BOT_GM]);
  await command('roll', A, { what: 'skill:stealth', secret: true });
  assert.deepEqual(dmed().sort(), [KING_GM, BOT_GM].sort());
});

test("GM commands follow the channel's campaign", async () => {
  for (const [name, values] of [['request', {}], ['target', { target: 'clear' }], ['hero', { player: A }], ['roll', { what: 'skill:stealth', dc: 15 }]]) {
    assert.match(said(await command(name, BOT_GM, values)), REFUSED, `${name}: another campaign's GM`);
    assert.doesNotMatch(said(await command(name, KING_GM, values)), REFUSED, `${name}: its own GM`);
    assert.match(said(await command(name, KING_GM, values, 'dchan')), REFUSED, `${name}: Kingmaker's GM in Draw Steel`);
  }
});

test("another campaign's GM can't roll as this campaign's characters", async () => {
  assert.match(said(await command('roll', BOT_GM, { what: 'ezren::skill:arcana' })), REFUSED);
});

test("a group check's summary goes to the campaign's GMs", async () => {
  const open = await command('request', KING_GM);
  const id = open.calls.replies[0].components[0].components[0].custom_id.split(':')[2];
  const select = async (field, value) => {
    const i = makeInteraction({ type: 'select', customId: `dr:rqf:${id}:${field}`, userId: KING_GM, channelId: 'kchan' });
    i.values = [value];
    await h.onSelect(i);
  };
  await select('player', '*');
  const rollable = worlds[0].actors.find((a) => a.ownerDiscordId === A).rollables.find((r) => r.key === 'skill:stealth');
  await select('group', rollable.group);
  await select('rolls', rollable.key);
  await h.onButton(makeInteraction({ type: 'button', customId: `dr:rqf:${id}:send`, userId: KING_GM, channelId: 'kchan' }));
  assert.deepEqual(dmed(), [KING_GM]);
});

test('GM buttons follow the campaign of the roll, not the channel they are pressed in', async () => {
  const buttons = {
    skill: ['setdc', 'diff:easy', 'reveal', 'apply:full', 'cond', 'condall', 'applyall', 'askdmg:hit'],
    kingdom: ['kapply:0', 'kapplyall', 'kopt:0.0'],
    'kingdom-event': ['kevadd', 'kevping'],
    'kingdom-eventcheck': ['kevstage', 'kevresolve'],
  };
  for (const [kind, actions] of Object.entries(buttons)) {
    for (const action of actions) {
      const { id } = await store.addRoll({ worldId: 'kingmaker', actorId: 'valeros', kind, label: 'x', total: 10, discordId: A, channelId: 'kchan' });
      const [name, extra] = action.split(':');
      const customId = `dr:${name}:${id}${extra ? `:${extra}` : ''}`;
      assert.match(said(await press(customId, BOT_GM)), REFUSED, `${name}: another campaign's GM`);
      assert.doesNotMatch(said(await press(customId, KING_GM)), REFUSED, `${name}: its own GM`);
    }
  }
});

test("typing a DC and picking a target are refused to another campaign's GM", async () => {
  await command('roll', A, { what: 'skill:stealth', secret: true });
  const id = 1;
  const type = async (userId) => {
    const i = makeInteraction({ type: 'modal', customId: `dr:dc:${id}`, userId, channelId: 'dm', fields: { dc: '15' } });
    await h.onModal(i);
    return i;
  };
  const target = makeInteraction({ type: 'select', customId: `dr:tgt:${id}`, userId: BOT_GM, channelId: 'dm' });
  target.values = [worlds[0].targets[0].tokenId];
  await h.onSelect(target);
  assert.match(said(target), REFUSED);
  assert.match(said(await type(BOT_GM)), REFUSED);
  assert.equal(store.getRoll(id).dc, undefined);
  await type(KING_GM);
  assert.equal(store.getRoll(id).dc, 15);
});

test("a player's roll buttons stay theirs and their own GM's", async () => {
  const request = await store.addRequest({ worldId: 'kingmaker', actorId: 'valeros', targetDiscordId: A, key: 'skill:stealth', keys: ['skill:stealth'], labels: ['Stealth'], rolls: {}, channelId: 'kchan' });
  assert.match(said(await press(`dr:req:${request.id}`, BOT_GM)), /for someone else/);
  assert.doesNotMatch(said(await press(`dr:req:${request.id}`, KING_GM)), /for someone else/);
});

test("only the campaign's GM gets the creature and character lists while typing", async () => {
  const count = async (userId, focused) => {
    const i = makeInteraction({ type: 'autocomplete', commandName: 'roll', userId, values: { __focused: { name: focused, value: '' } }, channelId: 'kchan' });
    await h.onAutocomplete(i);
    return i.calls.responds[0].length;
  };
  for (const list of ['npc', 'pc', 'what']) {
    assert.equal(await count(BOT_GM, list), 0, list);
    assert.ok((await count(KING_GM, list)) > 0, list);
  }
});

test("the GM map is the campaign GM's", async () => {
  await maps.setScene('kingmaker', {
    sceneId: 's1',
    name: 'Altar',
    grid: { size: 100, distance: 5, units: 'ft', diagonals: 4 },
    rect: { x: 0, y: 0, width: 500, height: 500 },
    walls: [],
    tokens: [{ tokenId: 'orc', name: 'Creature', gmName: 'Orc Warchief', x: 100, y: 100, w: 1, h: 1, disposition: -1, speed: 25, owners: [] }],
    bgKey: null,
  });
  const map = async (userId) => JSON.stringify((await command('map', userId)).calls.replies[0]);
  assert.doesNotMatch(await map(BOT_GM), /GM view|Orc Warchief/);
  assert.match(await map(KING_GM), /GM view/);
});
