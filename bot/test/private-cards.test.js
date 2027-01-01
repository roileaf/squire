// Secret results shown privately in the channel ("Only you can see this") when Discord allows it, by DM otherwise.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createStore } from '../src/store.js';
import { createHandlers, EPHEMERAL } from '../src/handlers.js';
import { makeClient, makeInteraction } from './fakes.js';

const worlds = JSON.parse(readFileSync(new URL('./fixtures/worlds.json', import.meta.url)));
const A = '111111111111111111'; // Valeros
const GM = '999999999999999999';
const GM2 = '888888888888888888';
const MIN = 60_000;

let store;
let client;
let h;
let clock;

beforeEach(async () => {
  store = await createStore(await fs.mkdtemp(path.join(os.tmpdir(), 'dr-pc-')));
  for (const w of worlds) await store.setSnapshot({ ...structuredClone(w), syncedAt: new Date().toISOString() });
  client = makeClient();
  clock = 1_000_000;
  h = createHandlers({ store, gmIds: new Set([GM, GM2]), rng: () => 0.5, client, now: () => clock, log: { warn() {}, error() {} } });
});

const command = async (commandName, userId, values = {}) => {
  const i = makeInteraction({ commandName, userId, values, channelId: 'kchan' });
  await h.onCommand(i);
  return i;
};
const press = async (customId, userId, channelId = 'kchan', extra = {}) => {
  const i = Object.assign(makeInteraction({ type: 'button', customId, userId, channelId }), extra);
  await h.onButton(i);
  return i;
};
const select = async (customId, values, userId = GM) => {
  const i = Object.assign(makeInteraction({ type: 'select', customId, userId, channelId: 'kchan' }), { values });
  await h.onSelect(i);
  return i;
};
const setDc = async (rollId, dc, userId = GM) => {
  const i = makeInteraction({ type: 'modal', customId: `dr:dc:${rollId}`, userId, channelId: 'kchan', fields: { dc: String(dc) } });
  await h.onModal(i);
  return i;
};
const cardsIn = (i) => i.calls.replies.filter((r) => r.flags === EPHEMERAL && r.embeds);
const dmed = () => client.sent.map((s) => s.userId);
const setting = (secretInChannel) => store.setSnapshot({ ...store.getSnapshot('kingmaker'), secretInChannel });

/** The GM asks through the form; returns the interaction that sent it. */
async function request({ player = A, group = 'Skill', key = 'skill:stealth', secret = true } = {}) {
  const open = await command('request', GM);
  const id = open.calls.replies[0].components[0].components[0].custom_id.split(':')[2];
  await select(`dr:rqf:${id}:player`, [player]);
  await select(`dr:rqf:${id}:group`, [group]);
  await select(`dr:rqf:${id}:rolls`, [key]);
  if (secret) await press(`dr:rqf:${id}:secret`, GM);
  return press(`dr:rqf:${id}:send`, GM);
}

test("a GM's own secret roll shows its card privately in the channel, with its buttons; other GMs get a DM", async () => {
  for (const values of [{ what: 'valeros::skill:stealth', secret: true }, { what: 'strike:dogslicer', npc: 't1' }]) {
    const i = await command('roll', GM, values);
    assert.equal(i.calls.replies.length, 1, 'one message');
    assert.equal(cardsIn(i).length, 1);
    assert.match(JSON.stringify(cardsIn(i)[0].components), /dr:setdc:/);
  }
  assert.ok(!dmed().includes(GM));
  assert.ok(dmed().includes(GM2));
});

test('/r with secret: the GM sees the result privately in the channel', async () => {
  const i = await command('r', GM, { formula: '1d20+5', secret: true });
  assert.equal(cardsIn(i).length, 1);
  assert.ok(!dmed().includes(GM));
});

test('a player starting a secret roll sends the GMs a DM, and the player sees no result', async () => {
  const i = await command('roll', A, { what: 'skill:stealth', secret: true });
  assert.equal(cardsIn(i).length, 0);
  assert.deepEqual(dmed().sort(), [GM, GM2].sort());
});

test('a player rolling a secret /request within 15 minutes: the GM who asked sees it in the channel', async () => {
  const sent = await request();
  assert.match(sent.calls.updates.at(-1).content, /15 minutes/);
  clock += 10 * MIN;
  const p = await press('dr:req:1', A);
  assert.equal(cardsIn(p).length, 0, 'the player sees no result');
  assert.equal(cardsIn(sent).length, 1);
  assert.match(JSON.stringify(cardsIn(sent)[0].embeds), /Stealth/);
  assert.deepEqual(dmed(), [GM2]);
});

test('later than that, it comes by DM', async () => {
  const sent = await request();
  clock += 15 * MIN;
  await press('dr:req:1', A);
  assert.equal(cardsIn(sent).length, 0);
  assert.deepEqual(dmed().sort(), [GM, GM2].sort());
});

test('Discord refusing the private message falls back to a DM', async () => {
  const sent = await request();
  sent.followUp = async () => { throw new Error('Unknown Webhook'); };
  await press('dr:req:1', A);
  assert.deepEqual(dmed().sort(), [GM, GM2].sort());
});

test('a public roll that needs a DC: the GM who asked gets Set DC in the channel for 15 minutes', async () => {
  const sent = await request({ secret: false });
  assert.match(sent.calls.updates.at(-1).content, /need a DC.*15 minutes/);
  clock += 10 * MIN;
  const p = await press('dr:req:1', A);
  assert.equal(cardsIn(p).length, 0, 'the player gets no card');
  assert.match(JSON.stringify(p.calls.replies[0].embeds), /Stealth/, 'everyone sees the roll');
  assert.equal(cardsIn(sent).length, 1);
  assert.match(JSON.stringify(cardsIn(sent)[0].components), /dr:setdc:1/);
  assert.deepEqual(dmed(), [GM2]);
  await setDc(1, 10);
  assert.match(JSON.stringify(sent.calls.cardEdits.at(-1).payload), new RegExp(store.getRoll(1).outcome));
  assert.match(JSON.stringify(sent.calls.cardEdits.at(-1).payload.components), /dr:reveal:1/, 'and can be revealed from there');
  assert.ok(!dmed().includes(GM));
});

test('later than that, a public roll that needs a DC comes by DM', async () => {
  const sent = await request({ secret: false });
  clock += 15 * MIN;
  await press('dr:req:1', A);
  assert.equal(cardsIn(sent).length, 0);
  assert.deepEqual(dmed().sort(), [GM, GM2].sort());
});

test("a GM's own public roll that needs a DC: the roll for everyone, then Set DC only for them", async () => {
  const i = await command('roll', GM, { what: 'valeros::skill:stealth' });
  assert.equal(i.calls.replies.length, 2);
  assert.notEqual(i.calls.replies[0].flags, EPHEMERAL);
  assert.equal(i.calls.replies[1].flags, EPHEMERAL);
  assert.match(JSON.stringify(i.calls.replies[1].components), /dr:setdc:1/);
  assert.deepEqual(dmed(), [GM2]);
});

test('a player rolling on their own: nothing of the GM to answer, so Set DC comes by DM', async () => {
  const i = await command('roll', A, { what: 'skill:stealth' });
  assert.equal(cardsIn(i).length, 0);
  assert.deepEqual(dmed().sort(), [GM, GM2].sort());
});

test('a request whose DC is set already promises no Set DC', async () => {
  const open = await command('request', GM);
  const id = open.calls.replies[0].components[0].components[0].custom_id.split(':')[2];
  await select(`dr:rqf:${id}:player`, [A]);
  await select(`dr:rqf:${id}:group`, ['Skill']);
  await select(`dr:rqf:${id}:rolls`, ['skill:stealth']);
  await h.onModal(makeInteraction({ type: 'modal', customId: `dr:rqfdc:${id}`, userId: GM, channelId: 'kchan', fields: { dc0: '15', dc: '15' } }));
  const sent = await press(`dr:rqf:${id}:send`, GM);
  assert.equal(store.getRequest(1).dcs?.[0] ?? store.getRequest(1).dc, 15);
  assert.equal(sent.calls.updates.at(-1).content, '✅ Request sent.');
});

test('setting the DC updates the private card in place', async () => {
  const i = await command('roll', GM, { what: 'valeros::skill:stealth', secret: true });
  await setDc(1, 10);
  const edit = i.calls.cardEdits.at(-1);
  assert.equal(edit.id, i._replyId);
  assert.match(JSON.stringify(edit.payload.embeds), new RegExp(store.getRoll(1).outcome));
  assert.ok(!dmed().includes(GM));
});

test('an old card can not be edited any more: the click that changed it shows it again', async () => {
  const i = await command('roll', GM, { what: 'valeros::skill:stealth', secret: true });
  clock += 20 * MIN;
  const m = await setDc(1, 10);
  assert.equal(i.calls.cardEdits.length, 0);
  assert.equal(cardsIn(m).length, 1);
  assert.ok(!dmed().includes(GM));
});

test('an old card that Foundry updates with nobody clicking moves to a DM, once', async () => {
  await command('roll', GM, { what: 'valeros::skill:stealth', secret: true });
  clock += 20 * MIN;
  const done = { rollId: 1, type: 'condition', state: 'applied' };
  await h.onActionsDone([done]);
  await h.onActionsDone([done]);
  assert.equal(dmed().filter((id) => id === GM).length, 1);
  assert.ok(client.edits.some((e) => e.channelId === `dm-${GM}`), 'the second update edits that DM');
});

test('a dismissed card is not sent again', async () => {
  const i = await command('roll', GM, { what: 'valeros::skill:stealth', secret: true });
  i.webhook.editMessage = async () => { throw Object.assign(new Error('Unknown Message'), { code: 10008 }); };
  await h.onActionsDone([{ rollId: 1, type: 'condition', state: 'applied' }]);
  assert.ok(!dmed().includes(GM));
});

test('a secret request to everyone: the summary is private in the channel and fills in', async () => {
  const sent = await request({ player: '*' });
  assert.equal(cardsIn(sent).length, 1);
  assert.match(cardsIn(sent)[0].embeds[0].title, /Group check/);
  assert.deepEqual(dmed(), [GM2]);
  await press('dr:req:1', A);
  assert.match(sent.calls.cardEdits.at(-1).payload.embeds[0].description, /Valeros — \d+/);
});

test('the campaign can turn it off: DMs only', async () => {
  await setting(false);
  const own = await command('roll', GM, { what: 'valeros::skill:stealth', secret: true });
  assert.equal(cardsIn(own).length, 0);
  assert.ok(dmed().includes(GM));
  client.sent.length = 0;
  const sent = await request();
  assert.equal(sent.calls.updates.at(-1).content, '✅ Request sent.');
  await press('dr:req:1', A);
  assert.equal(cardsIn(sent).length, 0);
  assert.ok(dmed().includes(GM));
  client.sent.length = 0;
  const open = await command('roll', GM, { what: 'valeros::skill:stealth' });
  assert.equal(cardsIn(open).length, 0, 'Set DC too');
  assert.ok(dmed().includes(GM));
});

test('damage from a private card is posted in the channel as a normal message, not as a reply to the card', async () => {
  await command('roll', GM, { what: 'valeros::strike:longsword', secret: true });
  const i = await press('dr:dmg:1:base', GM, 'kchan', { message: { flags: { has: (f) => f === EPHEMERAL } } });
  assert.equal(i.calls.replies[0].flags, EPHEMERAL);
  assert.ok(client.channelMessages.some((m) => m.channelId === 'kchan' && m.payload.embeds));
});
