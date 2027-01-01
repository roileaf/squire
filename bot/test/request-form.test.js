import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createStore } from '../src/store.js';
import { createHandlers } from '../src/handlers.js';
import { makeClient, makeInteraction } from './fakes.js';
import { measureOf, newDraft, formPayload, dcModal, readDcs, openKeys } from '../src/request-form.js';

const worlds = JSON.parse(readFileSync(new URL('./fixtures/worlds.json', import.meta.url)));
const A = '111111111111111111'; // Valeros
const B = '222222222222222222'; // Ezren
const GM = '999999999999999999';
const EPHEMERAL = 64;
const mid = () => 0.5;

let store;
let client;
let h;

beforeEach(async () => {
  store = await createStore(await fs.mkdtemp(path.join(os.tmpdir(), 'dr-rf-')));
  for (const w of worlds) await store.setSnapshot({ ...structuredClone(w), syncedAt: new Date().toISOString() });
  client = makeClient();
  h = createHandlers({ store, gmIds: new Set([GM]), rng: mid, client, log: { warn() {}, error() {} } });
});

const cmd = (userId, values = {}) => makeInteraction({ commandName: 'request', userId, values, channelId: 'kchan' });
const sel = (customId, values, userId = GM) => Object.assign(makeInteraction({ type: 'select', customId, userId, channelId: 'kchan' }), { values });
const btn = (customId, userId = GM) => makeInteraction({ type: 'button', customId, userId, channelId: 'kchan' });
const modal = (customId, fields) => makeInteraction({ type: 'modal', customId, userId: GM, channelId: 'kchan', fields });
const comps = (payload) => (payload.components ?? []).flatMap((r) => r.components);
const byId = (payload, suffix) => comps(payload).find((c) => c.custom_id === `dr:rqf:1:${suffix}`);
const last = (i) => i.calls.updates.at(-1);

async function openForm(values = {}) {
  const i = cmd(GM);
  await h.onCommand(i);
  if (values.player) await h.onSelect(sel('dr:rqf:1:player', [values.player]));
  return i.calls.replies[0];
}

test('/request with no roll opens a private form; players can not open it', async () => {
  const p = cmd(A);
  await h.onCommand(p);
  assert.equal(p.calls.replies[0].flags, EPHEMERAL);
  assert.ok(!comps(p.calls.replies[0]).length);

  const form = await openForm();
  assert.equal(form.flags, EPHEMERAL);
  const player = byId(form, 'player');
  assert.deepEqual(player.options.map((o) => o.value), ['*', A, B, '333333333333333333']);
  assert.ok(!byId(form, 'rolls'), 'no roll list before a player is picked');
  assert.equal(byId(form, 'send').disabled, true);
});

test('form: pick player, category and rolls, set DCs, pick one, send', async () => {
  await openForm();
  const p = sel('dr:rqf:1:player', [A]);
  await h.onSelect(p);
  assert.deepEqual(byId(last(p), 'group').options.map((o) => o.value), ['Perception', 'Skill', 'Skill Action', 'Attack', 'Other', 'Spell']);

  const g = sel('dr:rqf:1:group', ['Skill']);
  await h.onSelect(g);
  assert.deepEqual(byId(last(g), 'rolls').options.map((o) => o.value), ['skill:athletics', 'skill:stealth']);

  const r = sel('dr:rqf:1:rolls', ['skill:athletics', 'skill:stealth']);
  await h.onSelect(r);
  assert.match(last(r).content, /Athletics · Stealth/);
  assert.deepEqual(byId(last(r), 'rolls').options.filter((o) => o.default).map((o) => o.value), ['skill:athletics', 'skill:stealth']);

  // Rolls from another category are added, not replaced.
  await h.onSelect(sel('dr:rqf:1:group', ['Perception']));
  const per = sel('dr:rqf:1:rolls', ['perception']);
  await h.onSelect(per);
  assert.match(last(per).content, /Athletics · Stealth · Perception/);

  const d = btn('dr:rqf:1:dcs');
  await h.onButton(d);
  const m = d.calls.modals[0];
  assert.equal(m.custom_id, 'dr:rqfdc:1');
  assert.equal(m.components.length, 3);
  assert.match(JSON.stringify(m.components[0]), /Athletics/);
  const submit = modal('dr:rqfdc:1', { dc0: '15', dc1: '', dc2: '20' });
  await h.onModal(submit);
  assert.match(last(submit).content, /Athletics \(DC 15\) · Stealth · Perception \(DC 20\)/);

  const bad = modal('dr:rqfdc:1', { dc0: 'abc', dc1: '', dc2: '' });
  await h.onModal(bad);
  assert.equal(bad.calls.replies[0].flags, EPHEMERAL);

  const t = btn('dr:rqf:1:pickone');
  await h.onButton(t);
  assert.match(byId(last(t), 'pickone').label, /Pick one: On/);

  const send = btn('dr:rqf:1:send');
  await h.onButton(send);
  assert.match(last(send).content, /sent/i);
  assert.deepEqual(last(send).components, []);
  const posted = send.calls.replies.at(-1);
  assert.ok(!posted.flags, 'the request itself is public');
  assert.match(posted.content, /one of \*\*Athletics\*\* or \*\*Stealth\*\* or \*\*Perception\*\*/);
  assert.ok(!/15|20/.test(posted.content), 'DCs stay hidden');
  const req = store.getRequest(1);
  assert.equal(req.targetDiscordId, A);
  assert.deepEqual(req.keys, ['skill:athletics', 'skill:stealth', 'perception']);
  assert.deepEqual(req.dcs, [15, null, 20]);
  assert.equal(req.pickOne, true);
  assert.ok(req.messageId);

  // The player's button rolls with its DC.
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:req:1:2', userId: A, channelId: 'kchan' }));
  assert.equal(store.getRoll(1).dc, 20);
});

test('form: at most four rolls', async () => {
  await openForm({ player: A });
  await h.onSelect(sel('dr:rqf:1:group', ['Skill']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['skill:athletics', 'skill:stealth']));
  await h.onSelect(sel('dr:rqf:1:group', ['Perception']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['perception']));
  await h.onSelect(sel('dr:rqf:1:group', ['Attack']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['strike:longsword']));
  await h.onSelect(sel('dr:rqf:1:group', ['Other']));
  const r = sel('dr:rqf:1:rolls', ['initiative']);
  await h.onSelect(r);
  assert.equal(r.calls.replies[0]?.flags, EPHEMERAL);
  assert.match(r.calls.replies[0].content, /four/);
});

test('form: everyone, with a target and secret', async () => {
  await openForm();
  await h.onSelect(sel('dr:rqf:1:player', ['*']));
  await h.onSelect(sel('dr:rqf:1:group', ['Perception']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['perception']));
  const t = sel('dr:rqf:1:target', ['t1']);
  await h.onSelect(t);
  assert.match(last(t).content, /Goblin Warrior/);
  await h.onButton(btn('dr:rqf:1:secret'));
  const send = btn('dr:rqf:1:send');
  await h.onButton(send);
  const req = store.getRequest(1);
  assert.equal(req.group, true);
  assert.equal(req.targetTokenId, 't1');
  assert.equal(req.secret, true);
  const [posted, summary] = send.calls.replies;
  assert.match(posted.content, /everyone roll \*\*Perception\*\*/);
  assert.ok(!posted.flags, 'the request is public');
  assert.equal(summary.flags, EPHEMERAL, 'its secret summary is only for the GM');
});

test('form: switching player drops rolls they lack; a form that was sent is over', async () => {
  await openForm({ player: A });
  await h.onSelect(sel('dr:rqf:1:group', ['Skill']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['skill:athletics']));
  const p = sel('dr:rqf:1:player', [B]);
  await h.onSelect(p);
  assert.doesNotMatch(last(p).content, /Athletics/);

  await h.onSelect(sel('dr:rqf:1:group', ['Perception']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['perception']));
  await h.onButton(btn('dr:rqf:1:send'));
  const gone = btn('dr:rqf:1:send');
  await h.onButton(gone);
  assert.match(gone.calls.replies[0].content, /expired/);
});

// ---- Only the players in this thread/channel ----

const roll = (userId, what) => makeInteraction({ commandName: 'roll', userId, values: { what }, channelId: 'kchan' });

test('form lists the players who rolled here first; "Show all players" brings back the rest', async () => {
  await h.onCommand(roll(A, 'skill:athletics'));
  const form = await openForm();
  const opts = byId(form, 'player').options;
  assert.deepEqual(opts.map((o) => o.value), ['*', A, '+all']);
  assert.equal(opts[0].label, 'Everyone here');

  const all = sel('dr:rqf:1:player', ['+all']);
  await h.onSelect(all);
  assert.deepEqual(byId(last(all), 'player').options.map((o) => o.value), ['*', A, B, '333333333333333333', '+here']);
  assert.equal(byId(last(all), 'player').options[0].label, 'Everyone');

  const back = sel('dr:rqf:1:player', ['+here']);
  await h.onSelect(back);
  assert.deepEqual(byId(last(back), 'player').options.map((o) => o.value), ['*', A, '+all']);
});

test('"Everyone here" only asks the players here', async () => {
  await h.onCommand(roll(A, 'skill:athletics'));
  await openForm();
  await h.onSelect(sel('dr:rqf:1:player', ['*']));
  await h.onSelect(sel('dr:rqf:1:group', ['Perception']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['perception']));
  await h.onButton(btn('dr:rqf:1:send'));
  assert.deepEqual(store.getRequest(1).members.map((m) => m.actorId), ['valeros']);
});

test('in a thread, its Discord members count as here', async () => {
  const i = cmd(GM);
  i.channel = {
    id: 'kchan',
    isThread: () => true,
    members: { fetch: async ({ member }) => (member === B ? { id: B } : Promise.reject(new Error('Unknown Member'))) },
  };
  await h.onCommand(i);
  assert.deepEqual(byId(i.calls.replies[0], 'player').options.map((o) => o.value), ['*', B, '+all']);
});

test('a slow Discord member lookup does not hold up the form (Discord drops replies after 3 s)', async () => {
  h = createHandlers({ store, gmIds: new Set([GM]), rng: mid, client, log: { warn() {}, error() {} }, memberLookupMs: 20 });
  const i = cmd(GM);
  i.channel = {
    id: 'kchan',
    isThread: () => true,
    members: { fetch: ({ member }) => (member === A ? Promise.resolve({ id: A }) : new Promise(() => {})) },
  };
  await h.onCommand(i);
  assert.deepEqual(byId(i.calls.replies[0], 'player').options.map((o) => o.value), ['*', A, '+all']);
});

test('only one player here: already picked, with their rolls listed', async () => {
  await h.onCommand(roll(A, 'skill:athletics'));
  const form = await openForm();
  assert.equal(byId(form, 'player').options.find((o) => o.default)?.value, A);
  assert.doesNotMatch(form.content, /Pick a player first/);
  assert.ok(byId(form, 'rolls'), 'rolls can be picked right away');
});

test('only one linked player in the world: already picked', async () => {
  const w = structuredClone(worlds.find((x) => x.actors.some((a) => a.actorId === 'valeros')));
  for (const a of w.actors) if (a.ownerDiscordId !== A) a.ownerDiscordId = null;
  await store.setSnapshot({ ...w, syncedAt: new Date().toISOString() });
  const form = await openForm();
  assert.equal(byId(form, 'player').options.find((o) => o.default)?.value, A);
});

test('several players here: nobody is picked for the GM', async () => {
  await h.onCommand(roll(A, 'skill:athletics'));
  await h.onCommand(roll(B, 'perception'));
  const form = await openForm();
  assert.deepEqual(byId(form, 'player').options.map((o) => o.value), ['*', A, B, '+all']);
  assert.ok(!byId(form, 'player').options.some((o) => o.default));
});

test('nobody known here: every player is listed', async () => {
  const form = await openForm();
  assert.deepEqual(byId(form, 'player').options.map((o) => o.value), ['*', A, B, '333333333333333333']);
  assert.equal(byId(form, 'player').options[0].label, 'Everyone');
});

test('everyone is here: no filter and no "Show all" option', async () => {
  const i = cmd(GM);
  i.channel = { id: 'kchan', isThread: () => true, members: { fetch: async ({ member }) => ({ id: member }) } };
  await h.onCommand(i);
  const form = i.calls.replies[0];
  assert.deepEqual(byId(form, 'player').options.map((o) => o.value), ['*', A, B, '333333333333333333']);
});

// ---- The GM's modifiers ----

const press = (customId, userId) => makeInteraction({ type: 'button', customId, userId, channelId: 'kchan' });

test('form: each roll gets its own modifier, and the player is told', async () => {
  await openForm({ player: A });
  await h.onSelect(sel('dr:rqf:1:group', ['Skill']));
  const r = sel('dr:rqf:1:rolls', ['skill:athletics', 'skill:stealth']);
  await h.onSelect(r);
  assert.equal(byId(last(r), 'mods').disabled, false);
  await h.onModal(modal('dr:rqfdc:1', { dc0: '15', dc1: '' }));

  const open = btn('dr:rqf:1:mods');
  await h.onButton(open);
  const pop = open.calls.modals[0];
  assert.equal(pop.custom_id, 'dr:rqfmod:1');
  assert.deepEqual(pop.components.map((c) => c.components[0].label), ['Athletics', 'Stealth']);
  const m = modal('dr:rqfmod:1', { mod0: '-2', mod1: '+3' });
  await h.onModal(m);
  assert.match(last(m).content, /Athletics \(DC 15, −2\) · Stealth \(\+3\)/);

  // Opened again, the boxes hold what was typed.
  const again = btn('dr:rqf:1:mods');
  await h.onButton(again);
  assert.deepEqual(again.calls.modals[0].components.map((c) => c.components[0].value), ['-2', '3']);

  const send = btn('dr:rqf:1:send');
  await h.onButton(send);
  const posted = send.calls.replies.at(-1).content;
  assert.match(posted, /\*\*Athletics \(−2\)\*\* and \*\*Stealth \(\+3\)\*\*/);
  assert.doesNotMatch(posted, /15/);

  await h.onButton(press('dr:req:1:1', A));
  await h.onButton(press('dr:req:1:0', A));
  const [stealth, athletics] = [store.getRoll(1), store.getRoll(2)];
  assert.equal(stealth.modifier, 3);
  assert.equal(stealth.total, stealth.natural + stealth.baseMod + 3);
  assert.equal(athletics.modifier, -2);
  assert.equal(athletics.total, athletics.natural + athletics.baseMod - 2);
  assert.equal(athletics.dc, 15);
});

test('form: a roll the target covers takes a modifier too', async () => {
  await openForm({ player: A });
  await h.onSelect(sel('dr:rqf:1:group', ['Attack']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['strike:longsword']));
  await h.onSelect(sel('dr:rqf:1:target', ['t1']));
  const m = modal('dr:rqfmod:1', { mod0: '3' });
  await h.onModal(m);
  assert.match(last(m).content, /Longsword \(vs Goblin Warrior's AC 18, \+3\)/);
  await h.onButton(btn('dr:rqf:1:send'));
  await h.onButton(press('dr:req:1', A));
  const roll = store.getRoll(1);
  assert.equal(roll.dc, 18);
  assert.equal(roll.total, roll.natural + roll.baseMod + 3);
});

test('form: a bad modifier is refused and changes nothing; an empty box clears it', async () => {
  await openForm({ player: A });
  await h.onSelect(sel('dr:rqf:1:group', ['Skill']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['skill:athletics']));
  await h.onModal(modal('dr:rqfmod:1', { mod0: '2' }));
  const bad = modal('dr:rqfmod:1', { mod0: 'lots' });
  await h.onModal(bad);
  assert.match(bad.calls.replies[0].content, /from -20 to 20/);
  const still = btn('dr:rqf:1:mods');
  await h.onButton(still);
  assert.equal(still.calls.modals[0].components[0].components[0].value, '2');
  const clear = modal('dr:rqfmod:1', { mod0: '' });
  await h.onModal(clear);
  assert.match(last(clear).content, /Rolls: Athletics$/m);
  const send = btn('dr:rqf:1:send');
  await h.onButton(send);
  assert.match(send.calls.replies.at(-1).content, /\*\*Athletics\*\*/);
});

test('group check: everyone gets the modifier, and the GM summary names it', async () => {
  await openForm();
  await h.onSelect(sel('dr:rqf:1:player', ['*']));
  await h.onSelect(sel('dr:rqf:1:group', ['Perception']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['perception']));
  await h.onModal(modal('dr:rqfdc:1', { dc0: '20' }));
  await h.onModal(modal('dr:rqfmod:1', { mod0: '2' }));
  const send = btn('dr:rqf:1:send');
  await h.onButton(send);
  assert.match(send.calls.replies.at(-1).content, /\*\*Perception \(\+2\)\*\*/);
  assert.match(JSON.stringify(client.sent.filter((s) => s.userId === GM).at(-1).payload), /Group check: Perception \(\+2\)/);
  await h.onButton(press('dr:req:1', B));
  assert.equal(store.getRoll(1).modifier, 2);
});

test('a secret request does not tell the player about the modifier', async () => {
  await openForm({ player: A });
  await h.onSelect(sel('dr:rqf:1:group', ['Perception']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['perception']));
  await h.onModal(modal('dr:rqfmod:1', { mod0: '2' }));
  await h.onButton(btn('dr:rqf:1:secret'));
  const send = btn('dr:rqf:1:send');
  await h.onButton(send);
  assert.match(send.calls.replies.at(-1).content, /\*\*Perception\*\*/);
  const roll = press('dr:req:1', A);
  await h.onButton(roll);
  assert.equal(store.getRoll(1).modifier, 2);
  assert.doesNotMatch(JSON.stringify(roll.calls.replies), /situational/);
});

test('a check that is always secret keeps its modifier from the player, other rolls in the request show theirs', async () => {
  await openForm({ player: A });
  await h.onSelect(sel('dr:rqf:1:group', ['Skill Action']));
  const { secretCheck } = await import('../src/skill-actions.js');
  const { rollablesOf } = await import('../src/actors.js');
  const mine = worlds.flatMap((w) => w.actors).find((a) => a.actorId === 'valeros');
  const secret = rollablesOf(mine).find((r) => secretCheck(r.key));
  assert.ok(secret, 'the fixture has a secret check');
  await h.onSelect(sel('dr:rqf:1:group', [secret.group]));
  await h.onSelect(sel('dr:rqf:1:rolls', [secret.key]));
  await h.onSelect(sel('dr:rqf:1:group', ['Skill']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['skill:athletics']));
  await h.onModal(modal('dr:rqfmod:1', { mod0: '4', mod1: '-1' }));
  const send = btn('dr:rqf:1:send');
  await h.onButton(send);
  const text = send.calls.replies.at(-1).content;
  assert.match(text, /Athletics \(−1\)/);
  assert.doesNotMatch(text, /\+4/);
});

test('form: no roll picked yet, no modifiers to set', async () => {
  const form = await openForm();
  assert.equal(byId(form, 'mods').disabled, true);
  for (const r of form.components) assert.ok(r.components.length <= 5);
});

// ---- Attacks: AC, not DC ----

test('form: an attack says AC; with a target the target sets it and Set AC is greyed out', async () => {
  await openForm({ player: A });
  await h.onSelect(sel('dr:rqf:1:group', ['Attack']));
  const r = sel('dr:rqf:1:rolls', ['strike:longsword']);
  await h.onSelect(r);
  assert.equal(byId(last(r), 'dcs').label, 'Set AC');
  assert.equal(byId(last(r), 'dcs').disabled, false);

  const d = btn('dr:rqf:1:dcs');
  await h.onButton(d);
  assert.match(JSON.stringify(d.calls.modals[0].components[0]), /AC: Longsword/);
  assert.equal(d.calls.modals[0].title, 'Hidden AC');
  const m = modal('dr:rqfdc:1', { dc0: '30' });
  await h.onModal(m);
  assert.match(last(m).content, /Longsword \(AC 30\)/);

  // A target covers the attack: its AC is used, the typed one is dropped.
  const t = sel('dr:rqf:1:target', ['t1']);
  await h.onSelect(t);
  assert.match(last(t).content, /Longsword \(vs Goblin Warrior's AC 18\)/);
  assert.equal(byId(last(t), 'dcs').label, 'AC from target');
  assert.equal(byId(last(t), 'dcs').disabled, true);
  const none = btn('dr:rqf:1:dcs');
  await h.onButton(none);
  assert.equal(none.calls.modals.length, 0);
  assert.equal(none.calls.replies[0].flags, EPHEMERAL);
  await h.onButton(btn('dr:rqf:1:send'));
  assert.deepEqual(store.getRequest(1).dcs, [null]);
});

test('form: with a target, Set DCs only asks for the rolls it does not cover', async () => {
  await openForm({ player: A });
  await h.onSelect(sel('dr:rqf:1:group', ['Skill Action']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['action:trip']));
  await h.onSelect(sel('dr:rqf:1:group', ['Attack']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['strike:longsword']));
  const mixed = sel('dr:rqf:1:group', ['Perception']);
  await h.onSelect(mixed);
  assert.equal(byId(last(mixed), 'dcs').label, 'Set DCs'); // mixed rolls: the pop-up says AC or DC per roll
  await h.onSelect(sel('dr:rqf:1:rolls', ['perception']));
  const t = sel('dr:rqf:1:target', ['t1']);
  await h.onSelect(t);
  assert.match(last(t).content, /Trip \(Athletics\) \(vs Goblin Warrior's Reflex DC 17\) · Longsword \(vs Goblin Warrior's AC 18\) · Perception/);
  assert.equal(byId(last(t), 'dcs').label, 'Set DCs'); // only Perception is left

  const d = btn('dr:rqf:1:dcs');
  await h.onButton(d);
  const boxes = d.calls.modals[0].components;
  assert.equal(boxes.length, 1);
  assert.match(JSON.stringify(boxes[0]), /DC: Perception/);
  const m = modal('dr:rqfdc:1', { dc0: '18' });
  await h.onModal(m);
  assert.match(last(m).content, /Perception \(DC 18\)/);
  await h.onButton(btn('dr:rqf:1:send'));
  assert.deepEqual(store.getRequest(1).dcs, [null, null, 18]);
});

test('form: the attack list picks one attack; other kinds pick several', async () => {
  await openForm({ player: A });
  const g = sel('dr:rqf:1:group', ['Attack']);
  await h.onSelect(g);
  assert.equal(byId(last(g), 'rolls').max_values, 1);
  assert.equal(byId(last(g), 'rolls').min_values, 0);
  const s = sel('dr:rqf:1:group', ['Skill']);
  await h.onSelect(s);
  assert.equal(byId(last(s), 'rolls').max_values, 2);
});

test('pickRolls refuses a second attack', async () => {
  const { pickRolls } = await import('../src/request-form.js');
  const rollables = [{ key: 'strike:a', group: 'Attack' }, { key: 'strike:b', group: 'Attack' }, { key: 'skill:x', group: 'Skill' }];
  assert.deepEqual(pickRolls({ keys: ['skill:x'], group: 'Attack' }, rollables, ['strike:a']), { keys: ['skill:x', 'strike:a'] });
  assert.match(pickRolls({ keys: [], group: 'Attack' }, rollables, ['strike:a', 'strike:b']).error, /one attack/);
});

// ---- Skill actions in requests ----

test('form: Skill Action comes right after Skill in the kind list', async () => {
  await openForm({ player: A });
  const g = sel('dr:rqf:1:group', ['Skill']);
  await h.onSelect(g);
  const kinds = byId(last(g), 'group').options.map((o) => o.value);
  assert.equal(kinds[kinds.indexOf('Skill') + 1], 'Skill Action');
});

test('group request with a skill action and a target: the GM gets the Apply button', async () => {
  await openForm();
  await h.onSelect(sel('dr:rqf:1:player', ['*']));
  await h.onSelect(sel('dr:rqf:1:group', ['Skill Action']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['action:trip']));
  await h.onSelect(sel('dr:rqf:1:target', ['t1']));
  const send = btn('dr:rqf:1:send');
  await h.onButton(send);
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:req:1', userId: A, channelId: 'kchan' }));
  assert.equal(store.getRoll(1).dc, 17);
  const card = send.calls.replies.find((r) => /Apply Prone to Goblin Warrior/.test(JSON.stringify(r)));
  assert.equal(card?.flags, 64, 'a card with Apply Prone, only for the GM who asked');
});

test('form: a target without the needed defense says the GM sets the DC after the roll', async () => {
  await openForm({ player: A });
  await h.onSelect(sel('dr:rqf:1:group', ['Skill Action']));
  await h.onSelect(sel('dr:rqf:1:rolls', ['action:grapple']));
  const t = sel('dr:rqf:1:target', ['t1']); // the goblin has no synced Fortitude
  await h.onSelect(t);
  assert.match(last(t).content, /Grapple \(Athletics\) \(vs Goblin Warrior's Fortitude DC: not synced, you set it after the roll\)/);
});

// --- Difficulty in other systems ---

test('measureOf: what the GM sets for each kind of roll', () => {
  assert.equal(measureOf({ rule: 'pf2e-degrees', group: 'Skill' }), 'DC');
  assert.equal(measureOf({ rule: 'pf2e-degrees', group: 'Attack' }), 'AC');
  assert.equal(measureOf({ rule: 'pass-fail', group: 'Attack' }), 'AC');
  assert.equal(measureOf({ rule: 'duality', group: 'Trait' }), 'Difficulty');
  assert.equal(measureOf({ rule: 'duality', group: 'Attack' }), 'Difficulty');
  assert.equal(measureOf({ rule: 'ds-tiers', group: 'Test', test: true }), 'Level');
  assert.equal(measureOf({ rule: 'ds-tiers', group: 'Ability' }), null);
  assert.equal(measureOf({ rule: 'flat', group: 'Other' }), null);
  assert.equal(measureOf({ rule: 'dnd5e-death-save', group: 'Save' }), null);
});

const DH = [
  { key: 'trait:agility', label: 'Agility', group: 'Trait', rule: 'duality' },
  { key: 'attack:blade', label: 'Blade', group: 'Attack', rule: 'duality' },
];
const dhDraft = (keys, extra = {}) => {
  const d = newDraft({ id: 7, worldId: 'w', gmId: GM, playerId: A });
  d.keys = keys;
  for (const k of keys) {
    const r = DH.find((x) => x.key === k);
    d.labels[k] = r.label;
    (d.groups ??= {})[k] = r.group;
    (d.measures ??= {})[k] = measureOf(r);
  }
  return Object.assign(d, extra);
};
const dhData = { players: [{ discordId: A, name: 'Kai' }], rollables: DH, targets: [{ tokenId: 't1', name: 'Bandit' }] };

test('Daggerheart: the form says Difficulty, never DC or AC', () => {
  const d = dhDraft(['trait:agility', 'attack:blade']);
  let p = formPayload(d, dhData);
  assert.equal(comps(p).find((c) => c.custom_id === 'dr:rqf:7:dcs').label, 'Set difficulty');
  const m = dcModal(d, (k) => d.labels[k], (k) => d.groups[k]);
  assert.equal(m.title, 'Hidden difficulty');
  assert.deepEqual(m.components.map((r) => r.components[0].label), ['Difficulty: Agility', 'Difficulty: Blade']);
  d.dcs = { 'trait:agility': 14 };
  p = formPayload(d, dhData);
  assert.match(p.content, /Agility \(Difficulty 14\)/);
  assert.doesNotMatch(p.content, /\b(DC|AC)\b/);
});

test('Daggerheart: an attack with a target still asks for its Difficulty (no synced value)', () => {
  const d = dhDraft(['attack:blade'], { targetTokenId: 't1' });
  assert.deepEqual(openKeys(d, (k) => d.groups[k]), ['attack:blade']);
  const p = formPayload(d, dhData);
  assert.equal(comps(p).find((c) => c.custom_id === 'dr:rqf:7:dcs').disabled, false);
  assert.doesNotMatch(p.content, /AC/);
});

test('Draw Steel: a test takes easy/medium/hard; abilities have nothing to set', () => {
  const d = newDraft({ id: 8, worldId: 'w', gmId: GM, playerId: A });
  d.keys = ['test:might', 'ability:spike'];
  d.labels = { 'test:might': 'Might Test', 'ability:spike': 'Spike' };
  d.groups = { 'test:might': 'Test', 'ability:spike': 'Ability' };
  d.measures = { 'test:might': 'Level', 'ability:spike': null };
  const kindOf = (k) => d.groups[k];
  assert.deepEqual(openKeys(d, kindOf), ['test:might']);
  const m = dcModal(d, (k) => d.labels[k], kindOf);
  assert.equal(m.title, 'Hidden difficulty');
  assert.equal(m.components.length, 1);
  assert.equal(m.components[0].components[0].label, 'Difficulty: Might Test');
  assert.match(m.components[0].components[0].placeholder, /easy, medium or hard/);
  assert.deepEqual(readDcs(d, () => 'Medium', kindOf), { dcs: { 'test:might': 'medium' } });
  assert.deepEqual(readDcs(d, () => 'h', kindOf), { dcs: { 'test:might': 'hard' } });
  assert.match(readDcs(d, () => '15', kindOf).error, /easy, medium or hard/);
  d.dcs = { 'test:might': 'medium' };
  const p = formPayload(d, { players: [{ discordId: A, name: 'Korva' }], rollables: [], targets: [] });
  assert.match(p.content, /Might Test \(Medium\)/);
});

test('Draw Steel: only abilities picked → Set DCs is disabled', () => {
  const d = newDraft({ id: 9, worldId: 'w', gmId: GM, playerId: A });
  d.keys = ['ability:spike'];
  d.groups = { 'ability:spike': 'Ability' };
  d.measures = { 'ability:spike': null };
  const p = formPayload(d, { players: [{ discordId: A, name: 'Korva' }], rollables: [{ key: 'ability:spike', label: 'Spike', group: 'Ability', rule: 'ds-tiers' }], targets: [] });
  assert.equal(comps(p).find((c) => c.custom_id === 'dr:rqf:9:dcs').disabled, true);
});

test('Draw Steel request: the difficulty set in the form judges the test when rolled', async () => {
  const dsel = (field, values) => Object.assign(makeInteraction({ type: 'select', customId: `dr:rqf:1:${field}`, userId: GM, channelId: 'dchan' }), { values });
  const dbtn = (field) => makeInteraction({ type: 'button', customId: `dr:rqf:1:${field}`, userId: GM, channelId: 'dchan' });
  await h.onCommand(makeInteraction({ commandName: 'request', userId: GM, channelId: 'dchan' }));
  await h.onSelect(dsel('player', [A]));
  await h.onSelect(dsel('group', ['Test']));
  await h.onSelect(dsel('rolls', ['test:might']));
  const open = dbtn('dcs');
  await h.onButton(open);
  assert.equal(open.calls.modals[0].components[0].components[0].label, 'Difficulty: Might Test');
  await h.onModal(makeInteraction({ type: 'modal', customId: 'dr:rqfdc:1', userId: GM, channelId: 'dchan', fields: { dc0: 'medium' } }));
  const send = dbtn('send');
  await h.onButton(send);
  const posted = send.calls.followUps?.at(-1) ?? send.calls.replies.at(-1);
  const button = comps(posted).find((c) => c.custom_id?.startsWith('dr:req:'));
  const press = makeInteraction({ type: 'button', customId: button.custom_id, userId: A, channelId: 'dchan' });
  await h.onButton(press);
  const r = store.getRoll(1);
  assert.equal(r.difficulty, 'medium');
  assert.equal(r.presetDc, true);
  assert.ok(r.outcome, 'judged at once');
  const req = store.getRequest(1);
  assert.match(JSON.stringify(req), /medium/);
});

test('Draw Steel group check: the GM summary names the difficulty, not a DC', async () => {
  const dsel = (field, values) => Object.assign(makeInteraction({ type: 'select', customId: `dr:rqf:1:${field}`, userId: GM, channelId: 'dchan' }), { values });
  const dbtn = (field) => makeInteraction({ type: 'button', customId: `dr:rqf:1:${field}`, userId: GM, channelId: 'dchan' });
  await h.onCommand(makeInteraction({ commandName: 'request', userId: GM, channelId: 'dchan' }));
  await h.onSelect(dsel('player', ['*']));
  await h.onSelect(dsel('group', ['Test']));
  await h.onSelect(dsel('rolls', ['test:might']));
  await h.onButton(dbtn('dcs'));
  await h.onModal(makeInteraction({ type: 'modal', customId: 'dr:rqfdc:1', userId: GM, channelId: 'dchan', fields: { dc0: 'hard' } }));
  await h.onButton(dbtn('send'));
  const summary = JSON.stringify(client.sent.filter((s) => s.userId === GM).at(-1).payload);
  assert.match(summary, /Difficulty: Hard/);
  assert.doesNotMatch(summary, /DC hard/);
});

test('Secret is locked on when every picked roll is a secret check (Sense Motive, Lie)', () => {
  const PF = [
    { key: 'action:sense-motive', label: 'Sense Motive (Perception)', group: 'Skill Action', rule: 'pf2e-degrees', skillAction: 'sense-motive' },
    { key: 'skill:stealth', label: 'Stealth', group: 'Skill', rule: 'pf2e-degrees' },
  ];
  const data = { players: [{ discordId: A, name: 'Kai' }], rollables: PF, targets: [] };
  const d = newDraft({ id: 7, worldId: 'w', gmId: GM, playerId: A });
  d.keys = ['action:sense-motive'];
  const secret = (draft) => comps(formPayload(draft, data)).find((c) => c.custom_id === 'dr:rqf:7:secret');
  assert.equal(secret(d).label, 'Secret: Always');
  assert.equal(secret(d).disabled, true);
  d.keys = ['action:sense-motive', 'skill:stealth'];
  assert.equal(secret(d).label, 'Secret: Off');
  assert.equal(secret(d).disabled, false);
});
