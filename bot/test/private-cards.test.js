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

/** Press a button, or send the DC pop-up, of the roll's own message in the channel. */
const onCard = (i, rollId) => Object.assign(i, { message: { ...i.message, id: store.getRoll(rollId).messageId } });
const pressCard = async (customId, userId, rollId = 1) => {
  const i = onCard(makeInteraction({ type: 'button', customId, userId, channelId: 'kchan' }), rollId);
  await h.onButton(i);
  return i;
};
const setDcOnCard = async (rollId, dc, userId = GM) => {
  const i = onCard(makeInteraction({ type: 'modal', customId: `dr:dc:${rollId}`, userId, channelId: 'kchan', fields: { dc: String(dc) } }), rollId);
  await h.onModal(i);
  return i;
};
const ids = (rows) => (rows ?? []).flatMap((r) => r.components.map((c) => c.custom_id));

test('a public roll that needs a DC has Set DC on it, and nobody gets a DM', async () => {
  const sent = await request({ secret: false });
  assert.equal(sent.calls.updates.at(-1).content, '✅ Request sent.');
  const asked = await press('dr:req:1', A);
  const own = await command('roll', A, { what: 'skill:stealth' });
  const gm = await command('roll', GM, { what: 'valeros::skill:stealth' });
  for (const [n, i] of [asked, own, gm].entries()) {
    assert.equal(i.calls.replies.length, 1, 'one message');
    assert.notEqual(i.calls.replies[0].flags, EPHEMERAL);
    assert.ok(ids(i.calls.replies[0].components).includes(`dr:setdc:${n + 1}`));
  }
  assert.equal(cardsIn(sent).length, 0);
  assert.deepEqual(dmed(), []);
});

test('only a GM can use it', async () => {
  await command('roll', A, { what: 'skill:stealth' });
  const i = await pressCard('dr:setdc:1', A);
  assert.equal(i.calls.modals.length, 0);
  assert.equal(i.calls.replies[0].flags, EPHEMERAL);
  assert.match(i.calls.replies[0].content, /Only GMs/);
});

test('the DC set on it: the button goes, the GM sees the outcome alone, the other GM by DM', async () => {
  const p = await command('roll', A, { what: 'skill:stealth' });
  clock += 60 * MIN; // no time limit
  assert.equal((await pressCard('dr:setdc:1', GM)).calls.modals.length, 1);
  const m = await setDcOnCard(1, 10);
  const { outcome } = store.getRoll(1);
  const before = ids(p.calls.replies[0].components);
  assert.deepEqual(ids(m.calls.updates[0].components), before.filter((x) => x !== 'dr:setdc:1'), 'the other buttons stay');
  assert.doesNotMatch(JSON.stringify(m.calls.updates), new RegExp(outcome), 'nothing public about the outcome');
  assert.equal(cardsIn(m).length, 1);
  assert.match(JSON.stringify(cardsIn(m)[0].embeds), new RegExp(outcome));
  assert.ok(ids(cardsIn(m)[0].components).includes('dr:reveal:1'));
  assert.deepEqual(dmed(), [GM2]);
  await press('dr:reveal:1', GM);
  assert.ok(!ids(m.calls.cardEdits.at(-1).payload.components).includes('dr:reveal:1'), 'the card follows');
});

test('a roll somebody set a DC for meanwhile is not judged again; pressing shows its card', async () => {
  await command('roll', A, { what: 'skill:stealth' });
  await setDcOnCard(1, 10);
  const late = await setDcOnCard(1, 40, GM2);
  assert.equal(store.getRoll(1).dc, 10);
  assert.match(late.calls.replies[0].content, /already/);
  const again = await pressCard('dr:setdc:1', GM);
  assert.equal(again.calls.modals.length, 0);
  assert.match(JSON.stringify(cardsIn(again)[0].embeds), new RegExp(store.getRoll(1).outcome));
});

test('a skill action without a target: the creatures are only on the private card', async () => {
  const p = await command('roll', A, { what: 'action:trip' });
  assert.ok(store.getRoll(1).targetOptions?.length, 'creatures to pick from');
  assert.doesNotMatch(JSON.stringify(p.calls.replies), /dr:tgt|Goblin/);
  const i = await pressCard('dr:setdc:1', GM);
  assert.equal(i.calls.modals.length, 0);
  assert.deepEqual(ids(cardsIn(i)[0].components).slice(0, 2), ['dr:setdc:1', 'dr:tgt:1']);
  await select('dr:tgt:1', ['t1']);
  assert.ok(store.getRoll(1).outcome);
  assert.match(JSON.stringify(i.calls.cardEdits.at(-1).payload.embeds), new RegExp(store.getRoll(1).outcome));
  const edit = client.edits.find((e) => e.messageId === store.getRoll(1).messageId);
  assert.ok(edit && !ids(edit.payload.components).includes('dr:setdc:1'), 'and the button goes from the roll');
  assert.ok(!dmed().includes(GM));
});

test('a reroll after the DC was set: the GM who set it sees the new outcome in the channel', async () => {
  const p = await command('roll', A, { what: 'skill:stealth' });
  assert.ok(ids(p.calls.replies[0].components).includes('dr:hero:1'), 'a Hero Point to spend');
  const m = await setDcOnCard(1, 10);
  await pressCard('dr:hero:1', A);
  assert.match(JSON.stringify(cardsIn(m).at(-1).embeds), new RegExp(store.getRoll(2).outcome));
  assert.ok(!dmed().includes(GM));
});

test('a request whose DC is set already has no Set DC', async () => {
  const open = await command('request', GM);
  const id = open.calls.replies[0].components[0].components[0].custom_id.split(':')[2];
  await select(`dr:rqf:${id}:player`, [A]);
  await select(`dr:rqf:${id}:group`, ['Skill']);
  await select(`dr:rqf:${id}:rolls`, ['skill:stealth']);
  await h.onModal(makeInteraction({ type: 'modal', customId: `dr:rqfdc:${id}`, userId: GM, channelId: 'kchan', fields: { dc0: '15' } }));
  await press(`dr:rqf:${id}:send`, GM);
  const p = await press('dr:req:1', A);
  assert.equal(store.getRoll(1).dc, 15);
  assert.ok(!ids(p.calls.replies[0].components).includes('dr:setdc:1'));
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
  assert.ok(!JSON.stringify(open.calls.replies).includes('dr:setdc'), 'Set DC too');
  assert.ok(dmed().includes(GM));
});

test('damage from a private card is posted in the channel as a normal message, not as a reply to the card', async () => {
  await command('roll', GM, { what: 'valeros::strike:longsword', secret: true });
  const i = await press('dr:dmg:1:base', GM, 'kchan', { message: { flags: { has: (f) => f === EPHEMERAL } } });
  assert.equal(i.calls.replies[0].flags, EPHEMERAL);
  assert.ok(client.channelMessages.some((m) => m.channelId === 'kchan' && m.payload.embeds));
});
