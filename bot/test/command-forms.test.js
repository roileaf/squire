import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createStore } from '../src/store.js';
import { createHandlers } from '../src/handlers.js';
import { commands } from '../src/commands.js';
import { rollValues, newRollDraft, rollFormPayload } from '../src/command-forms.js';
import { readModifier } from '../src/rules.js';
import { makeClient, makeInteraction } from './fakes.js';

const worlds = JSON.parse(readFileSync(new URL('./fixtures/worlds.json', import.meta.url)));
const A = '111111111111111111'; // Valeros (Kingmaker), Korva (Draw Steel)
const B = '222222222222222222'; // Ezren
const GM = '999999999999999999';
const EPHEMERAL = 64;
const mid = () => 0.5; // d20 -> 11

let store;
let client;
let h;

beforeEach(async () => {
  store = await createStore(await fs.mkdtemp(path.join(os.tmpdir(), 'dr-cf-')));
  for (const w of worlds) await store.setSnapshot({ ...structuredClone(w), syncedAt: new Date().toISOString() });
  client = makeClient();
  h = createHandlers({ store, gmIds: new Set([GM]), rng: mid, client, log: { warn() {}, error() {} } });
});

const cmd = (commandName, userId, channelId = 'kchan') => makeInteraction({ commandName, userId, channelId });
const sel = (id, field, values, userId, channelId = 'kchan') => Object.assign(makeInteraction({ type: 'select', customId: `dr:f:${id}:${field}`, userId, channelId }), { values });
const btn = (id, field, userId, channelId = 'kchan') => makeInteraction({ type: 'button', customId: `dr:f:${id}:${field}`, userId, channelId });
const modal = (customId, userId, fields, channelId = 'kchan') => makeInteraction({ type: 'modal', customId, userId, channelId, fields });
const comps = (p) => (p?.components ?? []).flatMap((r) => r.components);
const find = (p, suffix) => comps(p).find((c) => c.custom_id?.endsWith(`:${suffix}`));
const formId = (p) => comps(p)[0].custom_id.split(':')[2];
const last = (i) => i.calls.updates.at(-1);
/** Pop-up field ids (inside label components). */
const modalFields = (m) => m.components.map((c) => c.component?.custom_id ?? c.components?.[0]?.custom_id);

test('no command has options any more, except /r (typed on one line)', () => {
  for (const c of commands) if (c.name !== 'r') assert.ok(!c.options?.length, `/${c.name} still has options`);
});

test('/r takes the dice first and required, so they can be typed right after the command', () => {
  const [formula, secret] = commands.find((c) => c.name === 'r').options;
  assert.deepEqual([formula.name, formula.type, formula.required], ['formula', 3, true]);
  assert.deepEqual([secret.name, secret.type, !!secret.required], ['secret', 5, false]);
  for (const o of [formula, secret]) assert.ok(o.description.length <= 100);
});

for (const [typed, label] of [
  ['1d20+5 "upkeep up"', 'upkeep up'],
  ['1d20+5 \u201Cupkeep up\u201D', 'upkeep up'], // phone keyboards curl the quotes
  ["1d20+5 'upkeep up'", 'upkeep up'],
  ['1d20+5 "Ezren\'s upkeep"', "Ezren's upkeep"],
  ['1d20+5 "upkeep', 'upkeep'],
  ['1d20+5 ""', '1d20+5'],
  ['1d20+5', '1d20+5'],
]) {
  test(`/r ${typed} is titled ${label}`, async () => {
    const i = makeInteraction({ commandName: 'r', userId: A, channelId: 'kchan', values: { formula: typed } });
    await h.onCommand(i);
    const roll = store.getRoll(1);
    assert.equal(roll.formula, '1d20+5');
    assert.equal(roll.label, label);
    const embed = i.calls.replies[0].embeds[0];
    assert.equal(embed.title, `🎲 ${label}`);
    assert.match(embed.description, /1d20 \[\d+\] \+ 5/);
  });
}

// --- /r ---

test('/r opens a pop-up; sending it rolls the formula publicly or secretly', async () => {
  const i = cmd('r', A);
  await h.onCommand(i);
  assert.equal(i.calls.modals[0].custom_id, 'dr:fdice');
  assert.deepEqual(modalFields(i.calls.modals[0]), ['formula', 'secret']);
  const send = modal('dr:fdice', A, { formula: '2d6+3', secret: 'no' });
  await h.onModal(send);
  assert.ok(send.calls.replies[0].embeds, 'public roll');
  assert.equal(store.getRoll(1).formula, '2d6+3');
  const secret = modal('dr:fdice', A, { formula: '1d20', secret: 'yes' });
  await h.onModal(secret);
  assert.equal(secret.calls.replies[0].flags, EPHEMERAL);
  assert.equal(store.getRoll(2).secret, true);
});

test('/r pop-up: a bad formula is refused privately', async () => {
  const send = modal('dr:fdice', A, { formula: 'banana', secret: 'no' });
  await h.onModal(send);
  assert.equal(send.calls.replies[0].flags, EPHEMERAL);
  assert.match(send.calls.replies[0].content, /formula/i);
});

// --- /target ---

test('/target opens a pop-up of the scene creatures; picking one sets the thread target', async () => {
  const i = cmd('target', GM);
  await h.onCommand(i);
  const m = i.calls.modals[0];
  assert.equal(m.custom_id, 'dr:ftarget');
  assert.deepEqual(m.components[0].component.options.map((o) => o.value).slice(0, 2), ['clear', 't1']);
  const send = modal('dr:ftarget', GM, { target: 't1', offguard: 'yes' });
  await h.onModal(send);
  assert.match(send.calls.replies[0].content, /Goblin Warrior.*off-guard/);
  assert.deepEqual(store.getChannelTarget('kchan'), { worldId: 'kingmaker', tokenId: 't1', offGuard: true });
  const clear = modal('dr:ftarget', GM, { target: 'clear', offguard: 'no' });
  await h.onModal(clear);
  assert.equal(store.getChannelTarget('kchan'), null);
});

test('/target is GM only', async () => {
  const i = cmd('target', A);
  await h.onCommand(i);
  assert.equal(i.calls.modals.length, 0);
  assert.equal(i.calls.replies[0].flags, EPHEMERAL);
});

// --- /hero ---

test('/hero opens a pop-up of linked characters; Give 2 queues the Hero Points', async () => {
  const i = cmd('hero', GM);
  await h.onCommand(i);
  const m = i.calls.modals[0];
  assert.equal(m.custom_id, 'dr:fhero');
  assert.ok(m.components[0].component.options.some((o) => o.value === A && o.label === 'Valeros'));
  const send = modal('dr:fhero', GM, { player: A, amount: '2' });
  await h.onModal(send);
  assert.match(send.calls.replies[0].content, /Valeros\*\* gets 2 Hero Points \(3\/3\)/);
});

// --- /roll ---

test('/roll opens a private form; pick kind and roll, Roll posts it publicly and closes the form', async () => {
  const i = cmd('roll', A);
  await h.onCommand(i);
  const form = i.calls.replies[0];
  assert.equal(form.flags, EPHEMERAL);
  assert.match(form.content, /Rolling as: Valeros/);
  const id = formId(form);
  const g = sel(id, 'group', ['Skill'], A);
  await h.onSelect(g);
  assert.equal(find(last(g), 'go').disabled, true, 'no roll picked yet');
  const k = sel(id, 'key', ['skill:athletics'], A);
  await h.onSelect(k);
  assert.match(last(k).content, /Roll: Athletics/);
  assert.equal(find(last(k), 'go').disabled, false);
  const go = btn(id, 'go', A);
  await h.onButton(go);
  assert.equal(go.calls.updates[0].content, '🎲 Rolled.');
  assert.ok(go.calls.replies[0].embeds, 'the roll is posted as a new public message');
  assert.equal(store.getRoll(1).key, 'skill:athletics');
  assert.ok(store.getRoll(1).messageId, 'the public message is linked to the roll');
});

test('/roll form: attack with MAP, a target and a modifier', async () => {
  const i = cmd('roll', A);
  await h.onCommand(i);
  const id = formId(i.calls.replies[0]);
  await h.onSelect(sel(id, 'group', ['Attack'], A));
  const k = sel(id, 'key', ['strike:longsword'], A);
  await h.onSelect(k);
  assert.deepEqual(find(last(k), 'opts').options.map((o) => o.value), ['variant:0', 'variant:1', 'variant:2']);
  assert.deepEqual(find(last(k), 'target').options.map((o) => o.value).slice(0, 2), ['-', 't1']);
  await h.onSelect(sel(id, 'opts', ['variant:1'], A));
  await h.onSelect(sel(id, 'target', ['t1'], A));
  const more = btn(id, 'more', A);
  await h.onButton(more);
  assert.deepEqual(modalFields(more.calls.modals[0]), ['modifier', 'initiative'], 'players get no DC box');
  const m = modal(`dr:fm:${id}`, A, { modifier: '+2', initiative: 'no' });
  await h.onModal(m);
  assert.match(last(m).content, /Longsword · MAP 2 · vs Goblin Warrior · \+2/);
  await h.onButton(btn(id, 'go', A));
  const r = store.getRoll(1);
  assert.equal(r.variant, 1);
  assert.equal(r.modifier, 2);
  assert.equal(r.targetName, 'Goblin Warrior');
  assert.equal(r.total, 11 + 8 + 2);
});

test('/roll form: a GM picks who rolls (a PC or a creature); a creature rolls secretly by default', async () => {
  const i = cmd('roll', GM);
  await h.onCommand(i);
  const form = i.calls.replies[0];
  const id = formId(form);
  const pcs = find(form, 'actor').options.map((o) => o.value);
  const creatures = find(form, 'creature').options.map((o) => o.value);
  assert.ok(pcs.length && pcs.every((v) => v.startsWith('pc:') || v === 'me'), 'characters in their own list');
  assert.deepEqual(creatures, ['npc:t1', 'npc:t2'], 'scene creatures in their own list');
  const pick = sel(id, 'creature', ['npc:t1'], GM);
  await h.onSelect(pick);
  assert.match(last(pick).content, /Rolling as: Goblin Warrior/);
  assert.match(find(last(pick), 'secret').label, /On/);
  await h.onSelect(sel(id, 'group', ['Attack'], GM));
  const k = sel(id, 'key', ['strike:dogslicer'], GM);
  await h.onSelect(k);
  assert.ok(find(last(k), 'target').options.some((o) => o.value.startsWith('pc:')), 'a creature attacks PCs');
  const more = btn(id, 'more', GM);
  await h.onButton(more);
  assert.deepEqual(modalFields(more.calls.modals[0]), ['modifier', 'dc', 'initiative']);
  await h.onButton(btn(id, 'go', GM));
  const r = store.getRoll(1);
  assert.equal(r.actorId, 'npc:t1');
  assert.equal(r.secret, true);
});

test('/roll form: GM lists of characters and creatures each hold 25; a creature list that is cut says so', () => {
  const many = Array.from({ length: 30 }, (_, n) => ({ value: `npc:c${n}`, label: `Rat ${n} (creature)` }));
  const p = rollFormPayload(newRollDraft({ id: 7, gm: true }), { actors: [{ value: 'pc:a', label: 'Valeros' }, ...many] });
  assert.deepEqual(find(p, 'actor').options.map((o) => o.value), ['pc:a']);
  assert.equal(find(p, 'creature').options.length, 25);
  assert.match(p.content, /first 25 creatures/);
  const none = rollFormPayload(newRollDraft({ id: 8, gm: true }), { actors: [{ value: 'pc:a', label: 'Valeros' }] });
  assert.equal(find(none, 'creature'), undefined, 'no creature list when the scene has none');
});

/** Roll through the form: pick the group, the roll, then Roll. */
async function formRoll(userId, group, key) {
  const i = cmd('roll', userId);
  await h.onCommand(i);
  const id = formId(i.calls.replies[0]);
  await h.onSelect(sel(id, 'group', [group], userId));
  await h.onSelect(sel(id, 'key', [key], userId));
  await h.onButton(btn(id, 'go', userId));
}

test('/roll form: a Recent list of your last rolls, newest first, opens by default', async () => {
  const first = cmd('roll', A);
  await h.onCommand(first);
  assert.ok(!find(first.calls.replies[0], 'group').options.some((o) => o.value === '__recent'), 'nothing recent yet');
  await formRoll(A, 'Skill', 'skill:athletics');
  await formRoll(A, 'Attack', 'strike:longsword');
  await formRoll(A, 'Skill', 'skill:athletics');
  const i = cmd('roll', A);
  await h.onCommand(i);
  const form = i.calls.replies[0];
  const group = find(form, 'group').options;
  assert.equal(group[0].value, '__recent');
  assert.equal(group[0].default, true, 'Recent is picked when the form opens');
  assert.deepEqual(find(form, 'key').options.map((o) => o.value), ['skill:athletics', 'strike:longsword'], 'newest first, no repeats');
  assert.match(find(form, 'key').options[1].label, /Longsword/);
  // One pick from Recent, then Roll.
  const id = formId(form);
  const k = sel(id, 'key', ['strike:longsword'], A);
  await h.onSelect(k);
  assert.equal(find(last(k), 'group').options.find((o) => o.default)?.value, '__recent', 'stays on Recent after the pick');
  await h.onButton(btn(id, 'go', A));
  assert.equal(store.getRoll(4).key, 'strike:longsword');
});

test('/roll form: Recent holds 5 rolls and belongs to the roller and the character', async () => {
  const picks = [['Perception', 'perception'], ['Skill', 'skill:athletics'], ['Skill', 'skill:stealth'], ['Attack', 'strike:longsword'], ['Other', 'flat:11'], ['Spell', 'spelldmg:heal']];
  for (const [group, key] of picks) await formRoll(A, group, key);
  const keys = picks.map(([, key]) => key);
  const i = cmd('roll', A);
  await h.onCommand(i);
  assert.deepEqual(find(i.calls.replies[0], 'key').options.map((o) => o.value), keys.slice(1).reverse());
  const other = cmd('roll', B);
  await h.onCommand(other);
  assert.ok(!find(other.calls.replies[0], 'group').options.some((o) => o.value === '__recent'), "someone else's rolls are not in your Recent");
});

test('/roll form: a player who is not linked is told so instead of getting a form', async () => {
  const i = cmd('roll', '444444444444444444');
  await h.onCommand(i);
  assert.equal(i.calls.replies[0].flags, EPHEMERAL);
  assert.ok(!comps(i.calls.replies[0]).length);
});

test('/roll form: another user cannot press it; an expired form says so', async () => {
  const i = cmd('roll', A);
  await h.onCommand(i);
  const id = formId(i.calls.replies[0]);
  const other = sel(id, 'group', ['Skill'], B);
  await h.onSelect(other);
  assert.match(other.calls.replies[0].content, /someone else/);
  const gone = btn(999, 'go', A);
  await h.onButton(gone);
  assert.match(gone.calls.replies[0].content, /expired/);
});

test('/roll form: a bad modifier is refused and the form stays', async () => {
  const i = cmd('roll', A);
  await h.onCommand(i);
  const id = formId(i.calls.replies[0]);
  const m = modal(`dr:fm:${id}`, A, { modifier: 'lots', initiative: 'no' });
  await h.onModal(m);
  assert.match(m.calls.replies[0].content, /Modifier must be a number/);
});

test('readModifier and rollValues', () => {
  assert.equal(readModifier(''), 0);
  assert.equal(readModifier('+3'), 3);
  assert.equal(readModifier('−2'), -2);
  assert.equal(readModifier('21'), null);
  assert.equal(readModifier('x'), null);
  const d = Object.assign(newRollDraft({ id: 1, userId: GM, worldId: 'w', gm: true, actor: 'pc:a1' }), { key: 'skill:x', mode: 'edge', variant: 2, modifier: -1, dc: 18, target: 't1', initiative: true });
  assert.deepEqual(rollValues(d), { what: 'skill:x', pc: 'a1', mode: 'edge', variant: '2', modifier: -1, target: 't1', initiative: true, dc: 18, secret: false });
});

// --- /kingdom ---

test('/kingdom opens a menu; Status posts the kingdom status', async () => {
  const i = cmd('kingdom', A);
  await h.onCommand(i);
  const form = i.calls.replies[0];
  assert.equal(form.flags, EPHEMERAL);
  assert.ok(!find(form, 'collect'), 'players do not get the GM steps');
  const id = formId(form);
  const status = makeInteraction({ type: 'button', customId: `dr:f:${id}:sub:status`, userId: A, channelId: 'kchan' });
  await h.onButton(status);
  assert.equal(status.calls.updates[0].content, '👑 Done.');
  assert.match(JSON.stringify(status.calls.replies[0].embeds), /Control DC/);
});

test('/kingdom menu: GMs get the turn steps', async () => {
  const i = cmd('kingdom', GM);
  await h.onCommand(i);
  assert.ok(find(i.calls.replies[0], 'collect'));
  assert.ok(find(i.calls.replies[0], 'endturn'));
});

test('/kingdom activity check: phase, activity, skill, group, then Roll', async () => {
  const i = cmd('kingdom', A);
  await h.onCommand(i);
  const id = formId(i.calls.replies[0]);
  const view = makeInteraction({ type: 'button', customId: `dr:f:${id}:view:roll`, userId: A, channelId: 'kchan' });
  await h.onButton(view);
  const v = last(view);
  assert.ok(find(v, 'phase').options.some((o) => o.label === 'Leadership'));
  await h.onSelect(sel(id, 'phase', ['leadership'], A));
  const act = sel(id, 'activity', ['diplomatic-overture'], A);
  await h.onSelect(act);
  assert.ok(find(last(act), 'group'), 'a negotiation activity asks for the group');
  assert.equal(find(last(act), 'go').disabled, true);
  await h.onSelect(sel(id, 'skill', ['politics'], A));
  const grp = sel(id, 'group', ['0'], A);
  await h.onSelect(grp);
  assert.equal(find(last(grp), 'go').disabled, false);
  const go = btn(id, 'go', A);
  await h.onButton(go);
  assert.equal(go.calls.updates[0].content, '🎲 Rolled.');
  const r = store.getRoll(1);
  assert.equal(r.activityId, 'diplomatic-overture');
  assert.match(r.label, /Pitax/);
});

test('/kingdom check: Back returns to the menu', async () => {
  const i = cmd('kingdom', A);
  await h.onCommand(i);
  const id = formId(i.calls.replies[0]);
  await h.onButton(makeInteraction({ type: 'button', customId: `dr:f:${id}:view:roll`, userId: A, channelId: 'kchan' }));
  const back = btn(id, 'back', A);
  await h.onButton(back);
  assert.match(last(back).content, /What do you want to do/);
});

test('/roll form: Secret is locked on for a secret check', () => {
  const rollables = [
    { key: 'action:lie', label: 'Lie (Deception)', group: 'Skill Action', rule: 'pf2e-degrees', skillAction: 'lie' },
    { key: 'skill:stealth', label: 'Stealth', group: 'Skill', rule: 'pf2e-degrees' },
  ];
  const d = newRollDraft({ id: 7 });
  d.key = 'action:lie';
  let p = rollFormPayload(d, { actorName: 'Valeros', rollables });
  const btn = (payload) => comps(payload).find((c) => c.custom_id === 'dr:f:7:secret');
  assert.equal(btn(p).label, 'Secret: Always');
  assert.equal(btn(p).disabled, true);
  assert.match(p.content, /🤫/);
  d.key = 'skill:stealth';
  p = rollFormPayload(d, { actorName: 'Valeros', rollables });
  assert.equal(btn(p).label, 'Secret: Off');
  assert.equal(btn(p).disabled, false);
});
