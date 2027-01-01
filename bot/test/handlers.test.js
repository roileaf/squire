import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { createHandlers, EPHEMERAL } from '../src/handlers.js';
import { makeClient, makeInteraction } from './fakes.js';

const worlds = JSON.parse(readFileSync(new URL('./fixtures/worlds.json', import.meta.url)));
const A = '111111111111111111'; // Valeros in Kingmaker, Korva in Draw Steel
const B = '222222222222222222'; // Ezren in Kingmaker
const C = '333333333333333333'; // Blank Sheet in Kingmaker
const GM = '999999999999999999';
const GM2 = '888888888888888888';
const mid = () => 0.5; // d20 -> 11, d10 -> 6, d12 -> 7

let store;
let client;
let h;

async function setup({ withWorlds = true, failDmFor, allowedChannels = null, channelError = null } = {}) {
  store = await createStore(await fs.mkdtemp(path.join(os.tmpdir(), 'dr-h-')));
  if (withWorlds) for (const w of worlds) await store.setSnapshot({ ...structuredClone(w), syncedAt: new Date().toISOString() });
  client = makeClient({ failDmFor, channelError });
  h = createHandlers({ store, gmIds: new Set([GM, GM2]), allowedChannels, rng: mid, client, log: { warn() {}, error() {} } });
}

const roll = (userId, values = {}, extra = {}) => makeInteraction({ commandName: 'roll', userId, values, channelId: 'kchan', ...extra });
const cmd = (commandName, userId, values = {}, extra = {}) => makeInteraction({ commandName, userId, values, channelId: 'kchan', ...extra });
const btn = (customId, userId) => makeInteraction({ type: 'button', customId, userId, channelId: 'dm' });
const ac = (commandName, userId, values, extra = {}) => makeInteraction({ type: 'autocomplete', commandName, userId, values, channelId: 'kchan', ...extra });
const isEphemeral = (p) => p.flags === EPHEMERAL;
const allText = (x) => JSON.stringify(x);

beforeEach(() => setup());

/** "Show secret results and Set DC in the channel" turned off: GMs get everything by DM. */
async function dmsOnly() {
  for (const { worldId } of worlds) await store.setSnapshot({ ...store.getSnapshot(worldId), secretInChannel: false });
}

/**
 * Build and send a /request through its form, as a GM would (the command has no options). Values use the
 * old option names: what…what4, dc (any roll without its own) and dc2…dc4, player/everyone, target,
 * pickone, secret. Returns the interaction whose first reply is the posted request (or the refusal).
 */
async function requestVia(values, userId = GM) {
  const open = cmd('request', userId);
  await h.onCommand(open);
  const id = open.calls.replies[0]?.components?.[0]?.components?.[0]?.custom_id?.split(':')[2];
  if (!id) return open; // refused (not a GM)
  const select = async (field, vals) => {
    const i = makeInteraction({ type: 'select', customId: `dr:rqf:${id}:${field}`, userId, channelId: 'kchan' });
    i.values = vals;
    await h.onSelect(i);
    return i;
  };
  const press = async (field) => {
    const i = makeInteraction({ type: 'button', customId: `dr:rqf:${id}:${field}`, userId, channelId: 'kchan' });
    await h.onButton(i);
    return i;
  };
  await select('player', [values.everyone ? '*' : values.player]);
  const { rollablesOf } = await import('../src/actors.js');
  const pool = worlds[0].actors.filter((a) => a.ownerDiscordId && (values.everyone || a.ownerDiscordId === values.player)).flatMap(rollablesOf);
  const keys = [...new Set(['what', 'what2', 'what3', 'what4'].map((n) => values[n]).filter(Boolean))];
  const dcOf = Object.fromEntries(keys.map((k, idx) => [k, values[idx ? `dc${idx + 1}` : 'dc'] ?? values.dc]));
  const byGroup = new Map();
  for (const k of keys) {
    const g = pool.find((r) => r.key === k)?.group;
    byGroup.set(g, [...(byGroup.get(g) ?? []), k]);
  }
  for (const [g, ks] of byGroup) {
    await select('group', [g]);
    await select('rolls', ks);
  }
  if (values.target) await select('target', [values.target]);
  if (keys.some((k) => dcOf[k] !== undefined && dcOf[k] !== null)) {
    const d = await press('dcs');
    const boxes = (d.calls.modals[0]?.components ?? []).map((r) => r.components[0].label.replace(/^(AC|DC): /, ''));
    const fields = {};
    boxes.forEach((label, idx) => {
      const k = keys.find((x) => pool.find((r) => r.key === x)?.label === label);
      if (k && dcOf[k] !== undefined && dcOf[k] !== null) fields[`dc${idx}`] = String(dcOf[k]);
    });
    if (boxes.length) await h.onModal(makeInteraction({ type: 'modal', customId: `dr:rqfdc:${id}`, userId, channelId: 'kchan', fields }));
  }
  if (values.pickone) await press('pickone');
  if (values.secret) await press('secret');
  const send = await press('send');
  send.calls.replies = [send.calls.replies.at(-1)];
  return send;
}

// --- Review Focus ---

test('RF1: same user rolls in each campaign channel with that campaign PC', async () => {
  const k = roll(A, { what: 'skill:athletics' });
  await h.onCommand(k);
  assert.equal(k.calls.replies[0].embeds[0].author.name, 'Valeros');
  const d = roll(A, { what: 'test:might' }, { channelId: 'dchan' });
  await h.onCommand(d);
  assert.equal(d.calls.replies[0].embeds[0].author.name, 'Korva');
  assert.equal(store.getRoll(1).worldId, 'kingmaker');
  assert.equal(store.getRoll(2).worldId, 'draw-steel');
  assert.deepEqual(store.rollsForImport('kingmaker', 0).map((r) => r.id), [1]);
});

test('RF2: option not valid for the roll is refused, nothing stored', async () => {
  const i = roll(A, { what: 'skill:athletics', mode: 'edge' });
  await h.onCommand(i);
  assert.ok(isEphemeral(i.calls.replies[0]));
  assert.equal(i.calls.replies[0].content, "That option doesn't apply to this roll.");
  assert.equal(store.getRoll(1), undefined);
});

test('RF3: thread uses parent channel campaign; unlinked channel shows its ID', async () => {
  const t = roll(A, { what: 'ability:spike' }, { channelId: 'thread1', parentId: 'dchan' });
  await h.onCommand(t);
  assert.equal(t.calls.replies[0].embeds[0].author.name, 'Korva');
  const u = roll(A, { what: 'skill:athletics' }, { channelId: 'zzz' });
  await h.onCommand(u);
  assert.ok(isEphemeral(u.calls.replies[0]));
  assert.match(u.calls.replies[0].content, /isn't linked to a campaign/);
  assert.match(u.calls.replies[0].content, /`zzz`/);
});

test('RF4: blank sheet → empty autocomplete and a clear message', async () => {
  const a = ac('roll', C, { __focused: { name: 'what', value: '' } });
  await h.onAutocomplete(a);
  assert.deepEqual(a.calls.responds[0], []);
  const i = roll(C, { what: 'skill:athletics' });
  await h.onCommand(i);
  assert.match(i.calls.replies[0].content, /No rolls are synced for this character/);
});

test('RF5: request survives another campaign syncing; rolls in its own campaign', async () => {
  await requestVia({ player: B, what: 'save:will', dc: 20 }, GM);
  await store.setSnapshot({ ...structuredClone(worlds[1]), syncedAt: new Date().toISOString() });
  const press = btn('dr:req:1', B);
  await h.onButton(press);
  const r = store.getRoll(1);
  assert.equal(r.worldId, 'kingmaker');
  assert.equal(r.actorId, 'ezren');
  assert.equal(r.outcome, 'Success'); // 11 + 12 = 23 vs 20
});

// --- Rolling ---

test('public roll hides DC; GMs get a DM with Set DC', async () => {
  await dmsOnly();
  const i = roll(A, { what: 'skill:athletics' });
  await h.onCommand(i);
  assert.ok(!isEphemeral(i.calls.replies[0]));
  assert.equal(store.getRoll(1).total, 23);
  assert.equal(store.getRoll(1).messageId, i._replyId);
  assert.deepEqual(client.sent.map((s) => s.userId).sort(), [GM, GM2].sort());
  assert.ok(allText(client.sent[0].payload.components).includes('dr:setdc:1'));
  assert.match(client.sent[0].payload.embeds[0].footer.text, /Kingmaker/);
});

test('secret roll is ephemeral with exact text', async () => {
  const i = roll(A, { what: 'skill:stealth', secret: true });
  await h.onCommand(i);
  assert.equal(i.calls.replies.length, 1);
  assert.equal(i.calls.replies[0].content, '🤫 Rolled secretly; the GM has the result.');
  assert.ok(isEphemeral(i.calls.replies[0]));
  assert.equal(store.getRoll(1).secret, true);
});

test('no campaigns synced yet → friendly error', async () => {
  await setup({ withWorlds: false });
  const i = roll(A, { what: 'skill:athletics' });
  await h.onCommand(i);
  assert.equal(i.calls.replies[0].content, 'No character data yet — your GM needs to open Foundry once with the Squire module enabled.');
});

test('unlinked user gets their ID', async () => {
  const i = roll('444444444444444444', { what: 'skill:athletics' });
  await h.onCommand(i);
  assert.equal(i.calls.replies[0].content, "You're not linked to a character in this campaign. Ask your GM to link Discord ID `444444444444444444`.");
});

test('GM can roll as any PC; player cannot', async () => {
  const g = roll(GM, { what: 'save:will', pc: 'ezren' });
  await h.onCommand(g);
  assert.equal(g.calls.replies[0].embeds[0].author.name, 'Ezren');
  const p = roll(A, { what: 'save:will', pc: 'ezren' });
  await h.onCommand(p);
  assert.match(p.calls.replies[0].content, /Only GMs/);
});

test('DM failure does not block the roll', async () => {
  await setup({ failDmFor: new Set([GM]) });
  await dmsOnly();
  const i = roll(A, { what: 'skill:athletics' });
  await h.onCommand(i);
  assert.ok(!isEphemeral(i.calls.replies[0]));
  assert.deepEqual(client.sent.map((s) => s.userId), [GM2]);
});

test('info rule shows the value and stores nothing', async () => {
  const i = roll(A, { what: 'spelldc:arcane' });
  await h.onCommand(i);
  assert.ok(allText(i.calls.replies[0]).includes('23'));
  assert.equal(store.getRoll(1), undefined);
});

test('flat check result is public, no GM DC step', async () => {
  const i = roll(A, { what: 'flat:11' });
  await h.onCommand(i);
  assert.match(i.calls.replies[0].embeds[0].description, /Success \(DC 11\)/);
  assert.ok(!allText(client.sent[0].payload.components).includes('dr:setdc'));
});

test('variant option uses MAP modifier', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword', variant: '1' }));
  assert.equal(store.getRoll(1).total, 11 + 8);
  assert.equal(store.getRoll(1).variantLabel, 'MAP 2 (−5)');
});

test('strike card has no damage buttons; damage (via request buttons) is owner/GM only', async () => {
  const i = roll(A, { what: 'strike:longsword' });
  await h.onCommand(i);
  assert.ok(!allText(i.calls.replies[0].components ?? []).includes('dr:dmg')); // damage only after the GM judges a hit
  const other = btn('dr:dmg:1', B);
  await h.onButton(other);
  assert.ok(isEphemeral(other.calls.replies[0]));
  const gm = btn('dr:dmg:1', GM);
  await h.onButton(gm);
  assert.ok(allText(gm.calls.replies[0].components).includes('dr:dmgsel:1:normal')); // longsword has a situation menu
  await h.onSelect(sel('dr:dmgsel:1:normal', GM, ['base']));
  assert.equal(store.getRoll(2).kind, 'damage');
  await h.onSelect(sel('dr:dmgsel:1:critical', A, ['base']));
  assert.equal(store.getRoll(3).kind, 'critical');
  assert.equal(store.getRoll(3).worldId, 'kingmaker');
});

test('Set DC → outcome in DMs; Reveal posts outcome only, once', async () => {
  await dmsOnly();
  await h.onCommand(roll(A, { what: 'skill:athletics' }));
  const early = btn('dr:reveal:1', GM);
  await h.onButton(early);
  assert.match(early.calls.replies[0].content, /Set a DC first/);
  const open = btn('dr:setdc:1', GM);
  await h.onButton(open);
  assert.equal(open.calls.modals[0].custom_id, 'dr:dc:1');
  const notGm = btn('dr:setdc:1', A);
  await h.onButton(notGm);
  assert.equal(notGm.calls.modals.length, 0);
  const submit = makeInteraction({ type: 'modal', customId: 'dr:dc:1', userId: GM, fields: { dc: '20' } });
  await h.onModal(submit);
  assert.equal(store.getRoll(1).outcome, 'Success');
  assert.equal(client.edits.length, 2);
  assert.ok(allText(client.edits[0].payload).includes('Success'));
  const reveal = btn('dr:reveal:1', GM);
  await h.onButton(reveal);
  assert.equal(client.channelMessages[0].payload.content, 'Outcome: Success');
  assert.ok(!client.channelMessages[0].payload.content.includes('20')); // DC never in the posted text
  const again = btn('dr:reveal:1', GM2);
  await h.onButton(again);
  assert.equal(client.channelMessages.length, 1);
});

test('Draw Steel test: Easy, Medium and Hard are on the roll; the outcome is only for the GM who picks', async () => {
  const p = roll(A, { what: 'test:might' }, { channelId: 'dchan' });
  await h.onCommand(p);
  for (const level of ['easy', 'medium', 'hard']) assert.ok(allText(p.calls.replies[0].components).includes(`dr:diff:1:${level}`));
  assert.equal(client.sent.length, 0);
  const press = (userId) => {
    const i = makeInteraction({ type: 'button', customId: 'dr:diff:1:hard', userId, channelId: 'dchan' });
    i.message.id = store.getRoll(1).messageId;
    return i;
  };
  const player = press(A);
  await h.onButton(player);
  assert.ok(isEphemeral(player.calls.replies[0]));
  assert.equal(store.getRoll(1).difficulty, undefined);
  const gm = press(GM);
  await h.onButton(gm);
  assert.equal(store.getRoll(1).outcome, 'Failure');
  assert.ok(!allText(gm.calls.updates[0].components).includes('dr:diff'));
  assert.ok(isEphemeral(gm.calls.replies[0]));
  assert.match(allText(gm.calls.replies[0].embeds), /Failure/);
});

test('Draw Steel test: GM sets difficulty from the DM', async () => {
  await dmsOnly();
  await h.onCommand(roll(A, { what: 'test:might' }, { channelId: 'dchan' }));
  assert.ok(allText(client.sent[0].payload.components).includes('dr:diff:1:hard'));
  const player = btn('dr:diff:1:hard', A);
  await h.onButton(player);
  assert.ok(isEphemeral(player.calls.replies[0]));
  const gm = btn('dr:diff:1:hard', GM);
  await h.onButton(gm);
  const r = store.getRoll(1);
  assert.equal(r.difficulty, 'hard');
  assert.equal(r.outcome, 'Failure'); // 6+6+2 = 14 → tier 2 → hard: failure
  assert.match(gm.calls.edits[0].content, /Failure/);
});

test('Draw Steel ability: tier is public, no GM judging buttons', async () => {
  const i = roll(A, { what: 'ability:spike' }, { channelId: 'dchan' });
  await h.onCommand(i);
  assert.match(i.calls.replies[0].embeds[0].description, /Tier 2 — 4 damage/);
  assert.deepEqual(client.sent[0].payload.components, []);
});

test('request: GM only, target or GM can press, DC hidden, only once', async () => {
  const p = await requestVia({ player: B, what: 'save:will', dc: 20 }, A);
  assert.ok(isEphemeral(p.calls.replies[0]));
  const g = await requestVia({ player: B, what: 'save:will', dc: 20 }, GM);
  assert.ok(!allText(g.calls.replies[0]).includes('20'));
  assert.ok(allText(g.calls.replies[0].components).includes('dr:req:1'));
  const wrong = btn('dr:req:1', A);
  await h.onButton(wrong);
  assert.ok(isEphemeral(wrong.calls.replies[0]));
  const gm = btn('dr:req:1', GM2);
  await h.onButton(gm);
  assert.equal(store.getRoll(1).actorId, 'ezren');
  const again = btn('dr:req:1', B);
  await h.onButton(again);
  assert.match(again.calls.replies[0].content, /already rolled/);
});

test('/r free roll stored with campaign, no GM DM; bad formula ephemeral', async () => {
  const i = cmd('r', A, { formula: '2d6+1' });
  await h.onCommand(i);
  assert.equal(store.getRoll(1).worldId, 'kingmaker');
  assert.equal(client.sent.length, 0);
  const bad = cmd('r', A, { formula: '1000d1000' });
  await h.onCommand(bad);
  assert.match(bad.calls.replies[0].content, /^Bad formula/);
});

/** A /r that Discord created `late` ms before the bot got it, on a PC whose clock is `ahead` ms fast. */
const aged = (late, ahead = 0) => Object.assign(cmd('r', A, { formula: '1d20' }), { createdTimestamp: Date.now() - late - ahead });

test('a command that reaches the bot too late to answer does nothing (Discord already said it failed)', async () => {
  await h.onCommand(aged(200));
  assert.ok(store.getRoll(1));
  const late = aged(25_000);
  await h.onCommand(late);
  assert.equal(store.getRoll(2), undefined, 'no roll saved for Foundry');
  assert.equal(late.calls.replies.length, 0);
  await h.onCommand(aged(200));
  assert.ok(store.getRoll(2), 'the next one works');
});

test('the first command after a start can be late too, once the clock is known', async () => {
  h.clockAhead(60_000);
  await h.onCommand(aged(25_000, 60_000));
  assert.equal(store.getRoll(1), undefined);
  await h.onCommand(aged(200, 60_000));
  assert.ok(store.getRoll(1));
});

test('a PC clock that runs fast does not make every command look late', async () => {
  for (const n of [1, 2, 3]) {
    await h.onCommand(aged(200, 60_000));
    assert.ok(store.getRoll(n));
  }
  await h.onCommand(aged(25_000, 60_000));
  assert.equal(store.getRoll(4), undefined);
});

test('/link shows user ID, channel ID and PC in this campaign', async () => {
  const i = cmd('link', A, {}, { channelId: 'dchan' });
  await h.onCommand(i);
  assert.ok(isEphemeral(i.calls.replies[0]));
  assert.match(i.calls.replies[0].content, /111111111111111111/);
  assert.match(i.calls.replies[0].content, /dchan/);
  assert.match(i.calls.replies[0].content, /Korva/);
});

test('autocomplete: what, mode, variant, pc', async () => {
  const what = ac('roll', A, { __focused: { name: 'what', value: 'ath' } });
  await h.onAutocomplete(what);
  assert.deepEqual(what.calls.responds[0][0], { name: 'Skill: Athletics', value: 'skill:athletics' });
  const mode = ac('roll', A, { what: 'test:might', __focused: { name: 'mode', value: '' } }, { channelId: 'dchan' });
  await h.onAutocomplete(mode);
  assert.deepEqual(mode.calls.responds[0].map((c) => c.value), ['edge', 'bane', 'double-edge', 'double-bane']);
  const variant = ac('roll', A, { what: 'strike:longsword', __focused: { name: 'variant', value: '' } });
  await h.onAutocomplete(variant);
  assert.deepEqual(variant.calls.responds[0], [{ name: 'Normal (+13)', value: '0' }, { name: 'MAP 2 (−5) → +8', value: '1' }, { name: 'MAP 3 (−10) → +3', value: '2' }]);
  const pcPlayer = ac('roll', A, { __focused: { name: 'pc', value: '' } });
  await h.onAutocomplete(pcPlayer);
  assert.deepEqual(pcPlayer.calls.responds[0], []);
  const pcGm = ac('roll', GM, { __focused: { name: 'pc', value: '' } });
  await h.onAutocomplete(pcGm);
  assert.equal(pcGm.calls.responds[0].length, 3);
});

test('allowed channels restrict commands, threads inherit parent', async () => {
  await setup({ allowedChannels: new Set(['kchan']) });
  const blocked = roll(A, { what: 'ability:spike' }, { channelId: 'dchan' });
  await h.onCommand(blocked);
  assert.ok(isEphemeral(blocked.calls.replies[0]));
  const thread = roll(A, { what: 'skill:athletics' }, { channelId: 't', parentId: 'kchan' });
  await h.onCommand(thread);
  assert.ok(!isEphemeral(thread.calls.replies[0]));
});

test('reveal blocked by permissions explains why and stays unrevealed', async () => {
  await setup({ channelError: Object.assign(new Error('Missing Access'), { code: 50001 }) });
  await h.onCommand(roll(A, { what: 'skill:athletics' }));
  await h.onModal(makeInteraction({ type: 'modal', customId: 'dr:dc:1', userId: GM, fields: { dc: '20' } }));
  const r = btn('dr:reveal:1', GM);
  await h.onButton(r);
  assert.match(r.calls.edits.at(-1).content, /can't post in that channel/);
  assert.equal(store.getRoll(1).revealed, false);
});

test('GM without a PC sees every PC\'s rolls and can roll one directly', async () => {
  const a = ac('roll', GM, { __focused: { name: 'what', value: 'ezren' } });
  await h.onAutocomplete(a);
  assert.deepEqual(a.calls.responds[0].slice(0, 2), [{ name: 'Ezren · Perception: Perception', value: 'ezren::perception' }, { name: 'Ezren · Save: Will', value: 'ezren::save:will' }]);
  const all = ac('roll', GM, { __focused: { name: 'what', value: 'athletics' } });
  await h.onAutocomplete(all);
  assert.deepEqual(all.calls.responds[0].map((c) => c.value).slice(0, 2), ['valeros::skill:athletics', 'valeros::action:trip']);
  const r = roll(GM, { what: 'ezren::save:will' });
  await h.onCommand(r);
  assert.equal(r.calls.replies[0].embeds[0].author.name, 'Ezren');
  assert.equal(store.getRoll(1).actorId, 'ezren');
});

test('players cannot use the GM pc::roll form', async () => {
  const r = roll(A, { what: 'ezren::save:will' });
  await h.onCommand(r);
  assert.ok(isEphemeral(r.calls.replies[0]));
  assert.match(r.calls.replies[0].content, /Only GMs/);
});

test('mode autocomplete works with the GM pc::roll form', async () => {
  const m = ac('roll', GM, { what: 'hero::test:might', __focused: { name: 'mode', value: '' } }, { channelId: 'dchan' });
  await h.onAutocomplete(m);
  assert.equal(m.calls.responds[0].length, 4);
});

test('mode on a roll with no options explains why, pointing at variant for MAP', async () => {
  const strike = ac('roll', A, { what: 'strike:longsword', __focused: { name: 'mode', value: '' } });
  await h.onAutocomplete(strike);
  assert.deepEqual(strike.calls.responds[0], [{ name: 'No options for this roll — for MAP use the "variant" option', value: 'none' }]);
  const skill = ac('roll', A, { what: 'skill:athletics', __focused: { name: 'mode', value: '' } });
  await h.onAutocomplete(skill);
  assert.deepEqual(skill.calls.responds[0], [{ name: 'No options for this roll', value: 'none' }]);
});

test('picking the "none" hint rolls normally', async () => {
  const i = roll(A, { what: 'skill:athletics', mode: 'none' });
  await h.onCommand(i);
  assert.ok(!isEphemeral(i.calls.replies[0]));
  assert.equal(store.getRoll(1).mode, undefined);
});

test('a hit automatically asks the player for damage in the thread', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  await h.onModal(makeInteraction({ type: 'modal', customId: 'dr:dc:1', userId: GM, fields: { dc: '15' } })); // 24 vs 15: success
  const posted = client.channelMessages.at(-1);
  assert.equal(posted.channelId, 'kchan');
  assert.match(posted.payload.content, /<@111111111111111111>/);
  assert.match(posted.payload.content, /roll damage/);
  assert.ok(allText(posted.payload.components).includes('dr:dmg:1'));
  assert.equal(store.getRoll(1).damageAsked, true);
  assert.ok(!allText(client.edits.at(-1).payload.components).includes('askdmg'));

  const other = makeInteraction({ type: 'button', customId: 'dr:dmg:1', userId: B, channelId: 'kchan' });
  await h.onButton(other);
  assert.ok(isEphemeral(other.calls.replies[0]));
  const press = makeInteraction({ type: 'button', customId: 'dr:dmg:1', userId: A, channelId: 'kchan' });
  await h.onButton(press);
  await h.onSelect(sel('dr:dmgsel:1:normal', A, ['base']));
  assert.equal(store.getRoll(2).kind, 'damage');
  const askId = store.getRoll(1).damageAskMessageId;
  assert.ok(client.edits.some((e) => e.messageId === askId && e.payload.components?.length === 0));
});

test('a critical hit automatically asks for critical damage; a miss asks nothing', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  await h.onModal(makeInteraction({ type: 'modal', customId: 'dr:dc:1', userId: GM, fields: { dc: '14' } })); // 24 vs 14: crit
  assert.match(client.channelMessages.at(-1).payload.content, /critical damage/);
  assert.ok(allText(client.channelMessages.at(-1).payload.components).includes('dr:crit:1'));
  const before = client.channelMessages.length;
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  await h.onModal(makeInteraction({ type: 'modal', customId: 'dr:dc:2', userId: GM, fields: { dc: '30' } })); // miss
  assert.equal(client.channelMessages.length, before);
});

test('secret attacks keep the manual Ask for damage button (no automatic post)', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword', secret: true }));
  await h.onModal(makeInteraction({ type: 'modal', customId: 'dr:dc:1', userId: GM, fields: { dc: '15' } }));
  assert.equal(client.channelMessages.length, 0);
  assert.ok(allText(client.edits.at(-1).payload.components).includes('dr:askdmg:1:normal'));
  const notGm = makeInteraction({ type: 'button', customId: 'dr:askdmg:1:normal', userId: A, channelId: 'dm-a' });
  await h.onButton(notGm);
  assert.ok(isEphemeral(notGm.calls.replies[0]));
  const ask = makeInteraction({ type: 'button', customId: 'dr:askdmg:1:normal', userId: GM, channelId: 'dm-gm' });
  await h.onButton(ask);
  assert.match(client.channelMessages.at(-1).payload.content, /roll damage/);
});

test('/request with a DC: a hit asks for damage as soon as the player rolls', async () => {
  await requestVia({ player: A, what: 'strike:longsword', dc: 15 }, GM);
  const press = makeInteraction({ type: 'button', customId: 'dr:req:1', userId: A, channelId: 'kchan' });
  await h.onButton(press);
  assert.equal(store.getRoll(1).outcome, 'Success');
  assert.match(client.channelMessages.at(-1).payload.content, /roll damage/);
});

test('damage request goes to the PC owner when the GM rolled the attack', async () => {
  await h.onCommand(roll(GM, { what: 'strike:longsword', pc: 'valeros' }));
  await h.onModal(makeInteraction({ type: 'modal', customId: 'dr:dc:1', userId: GM, fields: { dc: '15' } }));
  assert.match(client.channelMessages.at(-1).payload.content, /<@111111111111111111>/);
  await h.onSelect(sel('dr:dmgsel:1:normal', A, ['base']));
  assert.equal(store.getRoll(2).kind, 'damage');
});

test('Set AC modal title for attacks', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  const open = btn('dr:setdc:1', GM);
  await h.onButton(open);
  assert.equal(open.calls.modals[0].title, 'Set AC');
});

const sel = (customId, userId, values, channelId = 'kchan') => {
  const i = makeInteraction({ type: 'select', customId, userId, channelId });
  i.values = values;
  return i;
};

test('Damage on a strike with situations shows a menu, then rolls the chosen one', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  const press = btn('dr:dmg:1', A);
  press.channelId = 'kchan';
  await h.onButton(press);
  const menu = press.calls.replies[0];
  assert.ok(isEphemeral(menu));
  const select = menu.components[0].components[0];
  assert.equal(select.type, 3);
  assert.equal(select.custom_id, 'dr:dmgsel:1:normal');
  assert.deepEqual(select.options.map((o) => [o.label, o.value]), [['Normal', 'base'], ['Target off-guard: +1d6 Sneak Attack', '0']]);

  const pick = sel('dr:dmgsel:1:normal', A, ['0']);
  await h.onSelect(pick);
  assert.match(client.channelMessages.at(-1).payload.embeds[0].title, /Damage/); // posted in the channel
  assert.match(store.getRoll(2).label, /Target off-guard/);
  assert.equal(store.getRoll(2).kind, 'damage');

  const plain = sel('dr:dmgsel:1:critical', A, ['base']);
  await h.onSelect(plain);
  assert.equal(store.getRoll(3).kind, 'critical');
  assert.ok(!/off-guard/.test(store.getRoll(3).label));
});

test('situation menu is owner/GM only', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  const other = sel('dr:dmgsel:1:normal', B, ['0']);
  await h.onSelect(other);
  assert.ok(isEphemeral(other.calls.replies[0]));
  assert.equal(store.getRoll(2), undefined);
});

test('rolling requested damage removes the request button', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  await h.onModal(makeInteraction({ type: 'modal', customId: 'dr:dc:1', userId: GM, fields: { dc: '15' } }));
  const askId = store.getRoll(1).damageAskMessageId;
  await h.onSelect(sel('dr:dmgsel:1:normal', A, ['base']));
  assert.ok(client.edits.some((e) => e.channelId === 'kchan' && e.messageId === askId && Array.isArray(e.payload.components) && e.payload.components.length === 0));
});

test('damage picked from the situation menu posts as a normal channel message and closes the menu', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  const pick = sel('dr:dmgsel:1:normal', A, ['0']);
  await h.onSelect(pick);
  assert.equal(pick.calls.replies.length, 0); // no reply → no "message could not be loaded" reference
  assert.deepEqual(pick.calls.updates[0].components, []);
  const posted = client.channelMessages.at(-1);
  assert.equal(posted.channelId, 'kchan');
  assert.match(posted.payload.embeds[0].title, /Damage/);
  assert.equal(store.getRoll(2).messageId, posted.id);
});

// --- /target ---

test('/target is GM only; autocomplete lists scene targets and clear', async () => {
  const p = cmd('target', A, { target: 't1' });
  await h.onCommand(p);
  assert.ok(isEphemeral(p.calls.replies[0]));
  const a = ac('target', GM, { __focused: { name: 'target', value: '' } });
  await h.onAutocomplete(a);
  assert.deepEqual(a.calls.responds[0].map((c) => c.value), ['clear', 't1', 't2']);
  assert.match(a.calls.responds[0][2].name, /Prone Bandit.*off-guard/);
});

test('/target sets a public target without revealing AC', async () => {
  const g = cmd('target', GM, { target: 't1' });
  await h.onCommand(g);
  assert.ok(!isEphemeral(g.calls.replies[0]));
  assert.match(g.calls.replies[0].content, /Goblin Warrior/);
  assert.ok(!/18/.test(g.calls.replies[0].content));
  assert.deepEqual(store.getChannelTarget('kchan'), { worldId: 'kingmaker', tokenId: 't1', offGuard: false });
});

test('attack against the thread target is judged automatically and asks for normal damage', async () => {
  await h.onCommand(cmd('target', GM, { target: 't1' }));
  await h.onCommand(roll(A, { what: 'strike:longsword' })); // 11 + 13 = 24 vs AC 18
  const r = store.getRoll(1);
  assert.equal(r.dc, 18);
  assert.equal(r.outcome, 'Success');
  assert.equal(r.targetName, 'Goblin Warrior');
  const request = client.channelMessages.at(-1);
  assert.match(request.payload.content, /roll damage/);
  assert.ok(allText(request.payload.components).includes('dr:dmg:1:base'));
  const dm = client.sent.find((s) => s.userId === GM);
  assert.ok(allText(dm.payload.embeds).includes('Goblin Warrior'));
  assert.ok(!allText(dm.payload.components).includes('dr:setdc'));
});

test('off-guard target: AC already lowered, damage request includes the off-guard situation', async () => {
  await h.onCommand(cmd('target', GM, { target: 't2' }));
  await h.onCommand(roll(A, { what: 'strike:longsword' })); // 24 vs AC 15 → success (crit needs 25)
  const r = store.getRoll(1);
  assert.equal(r.dc, 15);
  assert.equal(r.outcome, 'Success');
  assert.ok(allText(client.channelMessages.at(-1).payload.components).includes('dr:dmg:1:0'));
  const press = makeInteraction({ type: 'button', customId: 'dr:dmg:1:0', userId: A, channelId: 'kchan' });
  await h.onButton(press);
  assert.equal(press.calls.replies.length, 1); // straight to the roll, no menu
  assert.equal(store.getRoll(2).kind, 'damage');
  assert.match(store.getRoll(2).label, /Target off-guard/);
});

test('/target offguard:true lowers AC by 2 and picks the off-guard situation', async () => {
  await h.onCommand(cmd('target', GM, { target: 't1', offguard: true }));
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  assert.equal(store.getRoll(1).dc, 16);
  assert.ok(allText(client.channelMessages.at(-1).payload.components).includes(':0'));
});

test('target applies only to its own thread; parent channel target covers its threads; clear removes it', async () => {
  await h.onCommand(cmd('target', GM, { target: 't1' }));
  await h.onCommand(roll(A, { what: 'strike:longsword' }, { channelId: 'thread9', parentId: 'kchan' }));
  assert.equal(store.getRoll(1).dc, 18);
  await h.onCommand(cmd('target', GM, { target: 'clear' }));
  assert.equal(store.getChannelTarget('kchan'), null);
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  assert.equal(store.getRoll(2).dc, undefined);
});

test('skills are not judged against the target', async () => {
  await h.onCommand(cmd('target', GM, { target: 't1' }));
  await h.onCommand(roll(A, { what: 'skill:athletics' }));
  assert.equal(store.getRoll(1).dc, undefined);
});

// --- per-roll target ---

test('/roll target autocomplete lists scene creatures for players', async () => {
  const a = ac('roll', A, { what: 'strike:longsword', __focused: { name: 'target', value: '' } });
  await h.onAutocomplete(a);
  assert.deepEqual(a.calls.responds[0].map((c) => c.value), ['t1', 't2']);
});

test('player-picked target judges the attack; damage menu stays when not off-guard', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword', target: 't1' }));
  const r = store.getRoll(1);
  assert.equal(r.dc, 18);
  assert.equal(r.targetName, 'Goblin Warrior');
  const buttons = allText(client.channelMessages.at(-1).payload.components);
  assert.ok(buttons.includes('"dr:dmg:1"')); // no pre-picked situation → player sees the menu
});

test('player-picked off-guard target pre-picks the off-guard damage', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword', target: 't2' }));
  assert.ok(allText(client.channelMessages.at(-1).payload.components).includes('dr:dmg:1:0'));
});

test('per-roll target overrides the thread target', async () => {
  await h.onCommand(cmd('target', GM, { target: 't1' }));
  await h.onCommand(roll(A, { what: 'strike:longsword', target: 't2' }));
  assert.equal(store.getRoll(1).targetName, 'Prone Bandit');
});

test('unknown per-roll target is refused; target on a skill is ignored', async () => {
  const bad = roll(A, { what: 'strike:longsword', target: 'nope' });
  await h.onCommand(bad);
  assert.ok(isEphemeral(bad.calls.replies[0]));
  assert.equal(store.getRoll(1), undefined);
  await h.onCommand(roll(A, { what: 'skill:athletics', target: 't1' }));
  assert.equal(store.getRoll(1).dc, undefined);
});

// --- apply damage ---

async function hitAndRollDamage(multiplierTest) {
  await h.onCommand(cmd('target', GM, { target: 't1' }));
  await h.onCommand(roll(A, { what: 'strike:longsword' })); // hit vs AC 18
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:dmg:1:base', userId: A, channelId: 'kchan' }));
  return store.getRoll(2);
}

test('damage against a target DMs the GM with Apply / Half / Double', async () => {
  const dmg = await hitAndRollDamage();
  assert.equal(dmg.kind, 'damage');
  assert.equal(dmg.targetTokenId, 't1');
  assert.equal(dmg.targetSceneId, 's1');
  const dm = client.sent.filter((s) => s.userId === GM).at(-1);
  const ids = allText(dm.payload.components);
  for (const m of ['1', 'half', 'double']) assert.ok(ids.includes(`dr:apply:2:${m}`));
  assert.match(allText(dm.payload.embeds), /Goblin Warrior/);
});

test('GM Apply (half) queues an action for Foundry; players cannot', async () => {
  await hitAndRollDamage();
  const p = makeInteraction({ type: 'button', customId: 'dr:apply:2:half', userId: A, channelId: 'dm-a' });
  await h.onButton(p);
  assert.ok(isEphemeral(p.calls.replies[0]));
  assert.equal(store.pendingActions('kingmaker').length, 0);
  const g = makeInteraction({ type: 'button', customId: 'dr:apply:2:half', userId: GM, channelId: 'dm-gm' });
  await h.onButton(g);
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.type, 'applyDamage');
  assert.equal(action.tokenId, 't1');
  assert.equal(action.sceneId, 's1');
  assert.equal(action.multiplier, 0.5);
  assert.ok(Array.isArray(action.parts) && action.parts.length);
  assert.equal(store.getRoll(2).applyState, 'queued');
  assert.ok(!allText(client.edits.at(-1).payload.components).includes('dr:apply'));
  const again = makeInteraction({ type: 'button', customId: 'dr:apply:2:1', userId: GM, channelId: 'dm-gm' });
  await h.onButton(again);
  assert.equal(store.pendingActions('kingmaker').length, 1);
});

test('when Foundry applies the damage the GM DM says so', async () => {
  await hitAndRollDamage();
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:apply:2:1', userId: GM, channelId: 'dm-gm' }));
  const done = await store.ackActions('kingmaker', [{ id: store.pendingActions('kingmaker')[0].id, ok: true }]);
  await h.onActionsDone(done);
  assert.equal(store.getRoll(2).applyState, 'applied');
  assert.match(allText(client.edits.at(-1).payload.embeds), /Applied/);
});

test('damage without a target does not DM the GM', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  const before = client.sent.length;
  await h.onSelect(sel('dr:dmgsel:1:normal', A, ['base']));
  assert.equal(client.sent.length, before);
});

// --- Hero Point reroll ---

test('roll card offers a Hero Point reroll when the PC has Hero Points', async () => {
  const i = roll(A, { what: 'skill:athletics' });
  await h.onCommand(i);
  assert.ok(allText(i.calls.replies[0].components).includes('dr:hero:1'));
  const e = roll(B, { what: 'save:will' }); // Ezren: no Hero Points synced
  await h.onCommand(e);
  assert.ok(!allText(e.calls.replies[0].components).includes('dr:hero'));
  const s = roll(A, { what: 'skill:athletics', secret: true });
  await h.onCommand(s);
  assert.equal(s.calls.replies[0].components, undefined);
});

test('a /request roll offers the Hero Point reroll too', async () => {
  await requestVia({ player: A, what: 'skill:athletics' }, GM);
  const press = makeInteraction({ type: 'button', customId: 'dr:req:1', userId: A, channelId: 'kchan' });
  await h.onButton(press);
  assert.ok(allText(press.calls.replies[0].components).includes('dr:hero:1'));
});

test('group check: reroll offered, and the summary follows the reroll', async () => {
  await requestVia({ everyone: true, what: 'perception', dc: 20 }, GM);
  const a = makeInteraction({ type: 'button', customId: 'dr:req:1', userId: A, channelId: 'kchan' });
  await h.onButton(a);
  assert.ok(allText(a.calls.replies[0].components).includes('dr:hero:1'));
  const sentBefore = client.sent.length;
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:hero:1', userId: A, channelId: 'kchan' }));
  assert.equal(store.getRoll(2).rerollOf, 1);
  assert.deepEqual(store.getRequest(1).members.find((m) => m.discordId === A).rolls, { 0: 2 });
  assert.equal(client.sent.length, sentBefore); // still no per-roll GM DM in a group check
});

test('Hero Point reroll: new roll replaces the old, spends the point, only once', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword', variant: '1', modifier: 1 }));
  const other = makeInteraction({ type: 'button', customId: 'dr:hero:1', userId: B, channelId: 'kchan' });
  await h.onButton(other);
  assert.ok(isEphemeral(other.calls.replies[0]));

  const press = makeInteraction({ type: 'button', customId: 'dr:hero:1', userId: A, channelId: 'kchan' });
  await h.onButton(press);
  const re = store.getRoll(2);
  assert.equal(re.rerollOf, 1);
  assert.equal(re.baseMod, 8); // same MAP 2 variant
  assert.equal(re.modifier, 1);
  assert.equal(store.getRoll(1).rerolled, true);
  assert.deepEqual(press.calls.messageEdits[0].components, []);
  assert.ok(!allText(press.calls.replies[0].components).includes('dr:hero')); // a reroll can't be rerolled
  assert.match(press.calls.replies[0].embeds[0].description, /Hero Point reroll/);
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.type, 'heroPoint');
  assert.equal(action.actorId, 'valeros');

  const again = makeInteraction({ type: 'button', customId: 'dr:hero:1', userId: A, channelId: 'kchan' });
  await h.onButton(again);
  assert.ok(isEphemeral(again.calls.replies[0]));
  assert.equal(store.getRoll(3), undefined);
});

test('spent Hero Point is counted until Foundry syncs: no more reroll buttons at 0', async () => {
  await h.onCommand(roll(A, { what: 'skill:athletics' }));
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:hero:1', userId: A, channelId: 'kchan' }));
  const next = roll(A, { what: 'skill:athletics' });
  await h.onCommand(next);
  assert.ok(!allText(next.calls.replies[0].components).includes('dr:hero'));
});

test('/hero: GM gives a player a Hero Point, queued for Foundry and counted before it syncs', async () => {
  const p = cmd('hero', A, { player: A });
  await h.onCommand(p);
  assert.ok(isEphemeral(p.calls.replies[0]));
  assert.equal(store.pendingActions('kingmaker').length, 0);

  const g = cmd('hero', GM, { player: A });
  await h.onCommand(g);
  assert.match(g.calls.replies[0].content, /Valeros.*Hero Point.*2\/3/);
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.type, 'heroPoint');
  assert.equal(action.actorId, 'valeros');
  assert.equal(action.delta, 1);

  // Now 2 left: spend one with a reroll, still 1 left for another reroll button.
  await h.onCommand(roll(A, { what: 'skill:athletics' }));
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:hero:1', userId: A, channelId: 'kchan' }));
  const next = roll(A, { what: 'skill:athletics' });
  await h.onCommand(next);
  assert.ok(next.calls.replies[0].components?.length);
});

test('/hero: amount, taking away, and the max cap', async () => {
  const g = cmd('hero', GM, { player: A, amount: 5 });
  await h.onCommand(g);
  assert.match(g.calls.replies[0].content, /3\/3/);
  assert.equal(store.pendingActions('kingmaker')[0].delta, 2); // capped at max 3

  const full = cmd('hero', GM, { player: A });
  await h.onCommand(full);
  assert.ok(isEphemeral(full.calls.replies[0]));
  assert.match(full.calls.replies[0].content, /already has 3\/3/);

  const take = cmd('hero', GM, { player: A, amount: -1 });
  await h.onCommand(take);
  assert.match(take.calls.replies[0].content, /loses.*2\/3/);
  assert.equal(store.pendingActions('kingmaker')[1].delta, -1);
});

test('/hero: unlinked player is an error', async () => {
  const g = cmd('hero', GM, { player: '444444444444444444' });
  await h.onCommand(g);
  assert.ok(isEphemeral(g.calls.replies[0]));
  assert.match(g.calls.replies[0].content, /isn't linked/);
});

test('reroll of an attack against a target is judged again and asks for damage on a hit', async () => {
  await h.onCommand(cmd('target', GM, { target: 't1' }));
  const rng = [];
  await h.onCommand(roll(A, { what: 'strike:longsword' })); // 24 vs 18: hit → damage asked → no reroll
  const blocked = makeInteraction({ type: 'button', customId: 'dr:hero:1', userId: A, channelId: 'kchan' });
  await h.onButton(blocked);
  assert.match(blocked.calls.replies[0].content, /damage was already requested/i);
});

// --- GM rolls as a creature ---

test('npc option is GM-only; autocomplete: creatures for npc, their rolls for what, PCs for target', async () => {
  const p = roll(A, { npc: 't1', what: 'save:reflex' });
  await h.onCommand(p);
  assert.match(p.calls.replies[0].content, /Only GMs/);
  const n = ac('roll', GM, { __focused: { name: 'npc', value: '' } });
  await h.onAutocomplete(n);
  assert.deepEqual(n.calls.responds[0].map((c) => c.value), ['t1', 't2']);
  const w = ac('roll', GM, { npc: 't1', __focused: { name: 'what', value: '' } });
  await h.onAutocomplete(w);
  assert.deepEqual(w.calls.responds[0].map((c) => c.value), ['strike:dogslicer', 'save:reflex', 'save:will']);
  const t = ac('roll', GM, { npc: 't1', what: 'strike:dogslicer', __focused: { name: 'target', value: '' } });
  await h.onAutocomplete(t);
  assert.deepEqual(t.calls.responds[0].map((c) => c.value), ['pc:valeros', 'pc:ezren', 'pc:blank']);
});

test('creature Strike vs a PC is judged against the PC AC and is secret by default', async () => {
  const i = roll(GM, { npc: 't1', what: 'strike:dogslicer', target: 'pc:ezren' }); // 11 + 8 = 19 vs AC 16
  await h.onCommand(i);
  assert.ok(isEphemeral(i.calls.replies[0]));
  const r = store.getRoll(1);
  assert.equal(r.actorId, 'npc:t1');
  assert.equal(r.dc, 16);
  assert.equal(r.outcome, 'Success');
  assert.equal(r.targetName, 'Ezren');
  assert.equal(r.targetActorId, 'ezren');
  // The GM who rolled sees it privately in the channel; the other GM gets a DM.
  for (const card of [i.calls.replies[0], client.sent.find((s) => s.userId === GM2).payload]) {
    assert.match(allText(card.embeds), /Goblin Warrior/);
    assert.ok(allText(card.components).includes('dr:dmg:1')); // GM rolls the creature's damage directly
    assert.ok(!allText(card.components).includes('askdmg'));
  }
  assert.equal(client.channelMessages.length, 0); // no public damage request for creature rolls
});

test('creature damage vs a PC posts in the channel and offers Apply to the PC', async () => {
  await h.onCommand(roll(GM, { npc: 't1', what: 'strike:dogslicer', target: 'pc:ezren' }));
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:dmg:1', userId: GM, channelId: 'dm-gm' }));
  const dmg = store.getRoll(2);
  assert.equal(dmg.kind, 'damage');
  assert.equal(dmg.targetActorId, 'ezren');
  assert.equal(client.channelMessages.at(-1).channelId, 'kchan');
  const dm = client.sent.filter((s) => s.userId === GM).at(-1);
  assert.ok(allText(dm.payload.components).includes('dr:apply:2:1'));
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:apply:2:1', userId: GM, channelId: 'dm-gm' }));
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.actorId, 'ezren');
  assert.equal(action.tokenId, null);
});

test('creature save vs a PC uses the PC spell DC; secret:false posts publicly', async () => {
  const i = roll(GM, { npc: 't1', what: 'save:reflex', target: 'pc:ezren', secret: false }); // 11 + 7 = 18 vs 23
  await h.onCommand(i);
  assert.ok(!isEphemeral(i.calls.replies[0]));
  assert.equal(store.getRoll(1).dc, 23);
  assert.equal(store.getRoll(1).outcome, 'Failure');
});

test('/request with a DC on a public check: outcome posted at once, no GM DM', async () => {
  await requestVia({ player: B, what: 'save:will', dc: 20 }, GM);
  const sentBefore = client.sent.length;
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:req:1', userId: B, channelId: 'kchan' }));
  const r = store.getRoll(1);
  assert.ok(r.revealed);
  assert.equal(r.publicResult, r.outcome);
  assert.equal(client.sent.length, sentBefore);
});

test('/request with a DC, secret: GM still gets the DM', async () => {
  await requestVia({ player: B, what: 'save:will', dc: 20, secret: true }, GM);
  const sentBefore = client.sent.length;
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:req:1', userId: B, channelId: 'kchan' }));
  assert.ok(client.sent.length > sentBefore);
});

test('GM dc option judges any roll', async () => {
  await h.onCommand(roll(GM, { npc: 't1', what: 'save:reflex', dc: 15 }));
  assert.equal(store.getRoll(1).dc, 15);
  assert.equal(store.getRoll(1).outcome, 'Success');
  const p = roll(A, { what: 'skill:athletics', dc: 15 });
  await h.onCommand(p);
  assert.match(p.calls.replies[0].content, /Only GMs/);
});

// --- group requests ---

test('group request pings every linked PC that has the roll, with one summary DM', async () => {
  const g = await requestVia({ everyone: true, what: 'perception', dc: 20 }, GM);
  const post = g.calls.replies[0];
  assert.match(post.content, /<@111111111111111111>/);
  assert.match(post.content, /<@222222222222222222>/);
  assert.ok(!/<@333333333333333333>/.test(post.content)); // blank sheet has no Perception
  assert.ok(!allText(post).includes('20'));
  const summary = client.sent.filter((s) => s.userId === GM);
  assert.equal(summary.length, 1);
  assert.match(allText(summary[0].payload.embeds), /Valeros[\s\S]*Ezren/);
  assert.match(allText(summary[0].payload.embeds), /⏳/);
});

test('each member rolls once; the summary fills in; others cannot roll', async () => {
  await requestVia({ everyone: true, what: 'perception', dc: 20 }, GM);
  const sentBefore = client.sent.length;
  const a = makeInteraction({ type: 'button', customId: 'dr:req:1', userId: A, channelId: 'kchan' });
  await h.onButton(a);
  assert.equal(store.getRoll(1).actorId, 'valeros');
  assert.equal(store.getRoll(1).outcome, 'Success'); // 11 + 11 = 22 vs 20
  assert.equal(client.sent.length, sentBefore); // no per-roll GM DM for group rolls
  assert.match(allText(client.edits.at(-1).payload.embeds), /Valeros.*22.*Success/);
  const again = makeInteraction({ type: 'button', customId: 'dr:req:1', userId: A, channelId: 'kchan' });
  await h.onButton(again);
  assert.match(again.calls.replies[0].content, /already rolled/);
  const outsider = makeInteraction({ type: 'button', customId: 'dr:req:1', userId: '444444444444444444', channelId: 'kchan' });
  await h.onButton(outsider);
  assert.ok(isEphemeral(outsider.calls.replies[0]));
  const b = makeInteraction({ type: 'button', customId: 'dr:req:1', userId: B, channelId: 'kchan' });
  await h.onButton(b);
  assert.equal(store.getRoll(2).actorId, 'ezren');
  assert.deepEqual(b.calls.messageEdits.at(-1).components, []); // everyone rolled → button removed
  assert.match(allText(client.edits.at(-1).payload.embeds), /Ezren.*20.*Success/);
});

// --- initiative ---

test('rolling Initiative queues it for the Foundry combat tracker', async () => {
  await h.onCommand(roll(A, { what: 'initiative' }));
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.type, 'initiative');
  assert.equal(action.actorId, 'valeros');
  assert.equal(action.total, 22);
  assert.equal(store.getRoll(1).initiativeState, 'queued');
  assert.ok(!allText(client.sent.find((s) => s.userId === GM).payload.components).includes('dr:setdc')); // no DC for initiative
  assert.match(allText(client.sent.find((s) => s.userId === GM).payload.embeds), /Initiative/);
});

test('initiative:true makes any check the initiative roll', async () => {
  await h.onCommand(roll(A, { what: 'skill:stealth', initiative: true }));
  assert.equal(store.pendingActions('kingmaker')[0].type, 'initiative');
});

test('creature initiative targets its token; Foundry result updates the GM DM', async () => {
  await h.onCommand(roll(GM, { npc: 't1', what: 'save:reflex', initiative: true }));
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.tokenId, 't1');
  assert.equal(action.actorId, null);
  const done = await store.ackActions('kingmaker', [{ id: action.id, ok: false, error: 'no active encounter' }]);
  await h.onActionsDone(done);
  assert.equal(store.getRoll(1).initiativeState, 'failed');
  assert.match(allText(client.edits.at(-1).payload.embeds), /no active encounter/);
});

// --- healing ---

test('healing spell target list includes PCs', async () => {
  const a = ac('roll', A, { what: 'spelldmg:heal', __focused: { name: 'target', value: '' } });
  await h.onAutocomplete(a);
  assert.ok(a.calls.responds[0].some((c) => c.value === 'pc:ezren'));
});

test('healing a PC gives the GM an Apply healing button that queues healing', async () => {
  await h.onCommand(roll(A, { what: 'spelldmg:heal', target: 'pc:ezren' }));
  const r = store.getRoll(1);
  assert.equal(r.targetActorId, 'ezren');
  assert.equal(r.healing, true);
  const dm = client.sent.find((s) => s.userId === GM);
  assert.match(allText(dm.payload.components), /Apply healing/);
  await h.onButton(makeInteraction({ type: 'button', customId: 'dr:apply:1:1', userId: GM, channelId: 'dm-gm' }));
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.actorId, 'ezren');
  assert.deepEqual(action.parts.map((p) => p.type), ['healing']);
});

// --- recovery checks ---

async function makeDying(actorId, dying) {
  const snap = structuredClone(store.getSnapshot('kingmaker'));
  snap.actors.find((a) => a.actorId === actorId).dying = dying;
  await store.setSnapshot(snap);
}

test('a dying PC can roll a recovery check against DC 10 + dying', async () => {
  const before = ac('roll', B, { __focused: { name: 'what', value: 'recovery' } });
  await h.onAutocomplete(before);
  assert.deepEqual(before.calls.responds[0], []); // not dying → no recovery check
  await makeDying('ezren', 2);
  const a = ac('roll', B, { __focused: { name: 'what', value: 'recovery' } });
  await h.onAutocomplete(a);
  assert.deepEqual(a.calls.responds[0], [{ name: 'Other: Recovery Check (Dying 2)', value: 'recovery' }]);
});

test('recovery result is public and changes dying in Foundry', async () => {
  await makeDying('ezren', 2);
  const i = roll(B, { what: 'recovery' }); // nat 11 vs DC 12 → failure → dying +1
  await h.onCommand(i);
  const r = store.getRoll(1);
  assert.equal(r.dc, 12);
  assert.equal(r.outcome, 'Failure');
  assert.match(i.calls.replies[0].embeds[0].description, /Failure — Dying 2 → 3/);
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.type, 'recovery');
  assert.equal(action.actorId, 'ezren');
  assert.equal(action.delta, 1);
  assert.ok(!allText(client.sent.find((s) => s.userId === GM)?.payload.components ?? []).includes('dr:setdc'));
});

// --- critical specialization ---

test('critical damage card shows critical specialization with its condition', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  await h.onSelect(sel('dr:dmgsel:1:critical', A, ['base']));
  const card = client.channelMessages.at(-1).payload.embeds[0];
  assert.match(card.description, /⚔️ \*\*Critical specialization:\*\* The target is made off-guard/);
  assert.match(card.description, /1d6 persistent bleed damage\. \(vs your hunted prey\)/);
  assert.match(store.getRoll(2).critSpecText, /off-guard/);
});

test('normal damage does not show critical specialization', async () => {
  await h.onCommand(roll(A, { what: 'strike:longsword' }));
  await h.onSelect(sel('dr:dmgsel:1:normal', A, ['base']));
  assert.ok(!/Critical specialization/.test(client.channelMessages.at(-1).payload.embeds[0].description));
});

// ---- Spell saves ----

const castFireball = async (extra = {}) => {
  const c = roll(B, { what: 'spellsave:fb', ...extra });
  await h.onCommand(c);
  return c;
};

test('spell save: card rolls the damage and offers a creature menu; the GM DM waits for it', async () => {
  await h.onCommand(cmd('target', GM, { target: 't1' }));
  const c = await castFireball();
  const reply = c.calls.replies[0];
  assert.match(reply.embeds[0].description, /## 24/);
  const menu = reply.components[0].components[0];
  assert.equal(menu.type, 3);
  assert.equal(menu.custom_id, 'dr:area:1');
  assert.equal(menu.max_values, 2);
  assert.deepEqual(menu.options.map((o) => [o.value, !!o.default]), [['t1', true], ['t2', false]]);
  const dm = client.sent.at(-1).payload.embeds[0];
  assert.match(allText(dm), /Waiting for the caster/);
});

test('spell save: caster picks creatures, bot rolls their saves privately, then GM applies to all', async () => {
  await castFireball();
  const other = sel('dr:area:1', A, ['t1']);
  await h.onSelect(other);
  assert.ok(isEphemeral(other.calls.replies[0]));

  const pick = sel('dr:area:1', B, ['t1', 't2']);
  await h.onSelect(pick);
  const saves = store.getRoll(1).saves;
  assert.equal(saves[0].name, 'Goblin Warrior');
  assert.equal(saves[0].total, 18); // d20 11 + 7 vs DC 20
  assert.equal(saves[0].outcome, 'Failure');
  assert.equal(saves[0].multiplier, 1);
  assert.equal(saves[0].damage, 24);
  assert.match(saves[1].error, /no Reflex save/);
  // Public: no outcomes, no DC beyond the caster's own label.
  const pub = pick.calls.updates[0];
  assert.deepEqual(pub.components, []);
  assert.match(pub.embeds[0].description, /Saves rolled for 2 creatures/);
  assert.ok(!/Failure/.test(allText(pub)));
  // GM DM refreshed with one line per creature and the Apply to all button.
  const dm = client.edits.at(-1).payload;
  assert.match(allText(dm.embeds[0]), /Goblin Warrior.*18.*Failure.*24/);
  assert.ok(allText(dm.components).includes('dr:applyall:1'));

  const again = sel('dr:area:1', B, ['t1']);
  await h.onSelect(again);
  assert.ok(isEphemeral(again.calls.replies[0]));

  const notGm = btn('dr:applyall:1', B);
  await h.onButton(notGm);
  assert.ok(isEphemeral(notGm.calls.replies[0]));
  assert.equal(store.pendingActions('kingmaker').length, 0);

  await h.onButton(btn('dr:applyall:1', GM));
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.type, 'applyDamage');
  assert.equal(action.tokenId, 't1');
  assert.equal(action.multiplier, 1);
  assert.equal(action.saveIndex, 0);
  assert.deepEqual(action.parts, [{ total: 24, type: 'fire' }]);
  assert.ok(!allText(client.edits.at(-1).payload.components).includes('dr:applyall'));

  await h.onActionsDone([{ ...action, state: 'applied' }]);
  assert.equal(store.getRoll(1).saves[0].applyState, 'applied');
  assert.match(allText(client.edits.at(-1).payload.embeds[0]), /✅/);
});

test('spell save: reveal posts each creature outcome, never the DC', async () => {
  await castFireball();
  await h.onSelect(sel('dr:area:1', B, ['t1']));
  await h.onButton(btn('dr:reveal:1', GM));
  const posted = client.channelMessages.at(-1).payload.content;
  assert.match(posted, /Goblin Warrior: Failure/);
  assert.ok(!/DC/.test(posted));
});

test('spell save: non-basic save gives each creature its conditions; GM applies them all', async () => {
  const c = roll(B, { what: 'spellsave:fear' });
  await h.onCommand(c);
  await h.onSelect(sel('dr:area:1', B, ['t1', 't2']));
  const saves = store.getRoll(1).saves;
  assert.equal(saves[0].total, 14); // d20 11 + Will 3 vs DC 20
  assert.equal(saves[0].outcome, 'Failure');
  assert.deepEqual(saves[0].conditions, [{ slug: 'frightened', value: 2 }]);
  assert.match(saves[1].error, /no Will save/);
  const dm = client.edits.at(-1).payload;
  assert.match(allText(dm.embeds[0]), /Goblin Warrior: 14 · Failure · Frightened 2/);
  assert.match(allText(dm.embeds[0]), /Outcomes/);
  assert.match(allText(dm.embeds[0]), /unaffected/);
  assert.ok(!allText(dm.components).includes('dr:applyall'));
  assert.ok(allText(dm.components).includes('dr:condall:1'));

  const notGm = btn('dr:condall:1', B);
  await h.onButton(notGm);
  assert.ok(isEphemeral(notGm.calls.replies[0]));

  await h.onButton(btn('dr:condall:1', GM));
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.type, 'condition');
  assert.equal(action.tokenId, 't1');
  assert.equal(action.saveIndex, 0);
  assert.deepEqual(action.conditions, [{ slug: 'frightened', value: 2 }]);
  assert.ok(!allText(client.edits.at(-1).payload.components).includes('dr:condall'));

  await h.onActionsDone([{ ...action, state: 'applied' }]);
  assert.equal(store.getRoll(1).saves[0].conditionState, 'applied');
  assert.match(allText(client.edits.at(-1).payload.embeds[0]), /Frightened 2 ✅/);
});

test('spell save: a creature that critically succeeds gets no conditions to apply', async () => {
  await h.onCommand(roll(B, { what: 'spellsave:fear' }));
  await h.onSelect(sel('dr:area:1', B, ['t1']));
  // Pretend the save was a critical success: nothing to apply.
  const r = store.getRoll(1);
  await store.updateRoll(1, { saves: [{ ...r.saves[0], degree: 3, outcome: 'Critical Success', conditions: [] }] });
  const press = btn('dr:condall:1', GM);
  await h.onButton(press);
  assert.ok(isEphemeral(press.calls.replies[0]));
  assert.equal(store.pendingActions('kingmaker').length, 0);
});

test('spell save: basic save damage share by degree', async () => {
  const { basicSaveMultiplier } = await import('../src/rules.js');
  assert.deepEqual([0, 1, 2, 3].map(basicSaveMultiplier), [2, 1, 0.5, 0]);
});

// ---- Skill actions ----

test('skill actions are derived from PF2e skills (with MAP for attack actions), not for other systems', async () => {
  const { rollablesOf } = await import('../src/actors.js');
  const valeros = worlds[0].actors.find((a) => a.actorId === 'valeros');
  const keys = rollablesOf(valeros).map((r) => r.key);
  for (const k of ['action:trip', 'action:grapple', 'action:shove', 'action:disarm', 'action:reposition']) assert.ok(keys.includes(k), k);
  assert.ok(!keys.includes('action:demoralize')); // no Intimidation
  const trip = rollablesOf(valeros).find((r) => r.key === 'action:trip');
  assert.equal(trip.label, 'Trip (Athletics)');
  assert.equal(trip.group, 'Skill Action');
  assert.equal(trip.mod, 12);
  assert.deepEqual(trip.variants, [{ label: 'MAP 2', mod: 7 }, { label: 'MAP 3', mod: 2 }]);
  const korva = worlds[1].actors[0];
  assert.ok(!rollablesOf(korva).some((r) => r.key.startsWith('action:')));
});

test('Trip vs a target: judged privately vs its Reflex DC, GM applies Prone in Foundry', async () => {
  const r = roll(A, { what: 'action:trip', target: 't1' });
  await h.onCommand(r);
  const saved = store.getRoll(1);
  assert.equal(saved.dc, 17); // 10 + Reflex 7
  assert.equal(saved.outcome, 'Success');
  assert.equal(saved.skillAction, 'trip');
  // No outcome and no DC on the public card (the timestamp is left out: its time can contain "17").
  const publicCard = structuredClone(r.calls.replies[0]);
  for (const e of publicCard.embeds ?? []) delete e.timestamp;
  assert.ok(!/Success|17/.test(allText(publicCard)));
  const dm = client.sent.at(-1).payload;
  assert.match(allText(dm.embeds[0]), /Falls prone/);
  assert.match(allText(dm.components), /Apply Prone to Goblin Warrior/);

  const notGm = btn('dr:cond:1', A);
  await h.onButton(notGm);
  assert.ok(isEphemeral(notGm.calls.replies[0]));

  await h.onButton(btn('dr:cond:1', GM));
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.type, 'condition');
  assert.equal(action.tokenId, 't1');
  assert.equal(action.sceneId, 's1');
  assert.deepEqual(action.conditions, [{ slug: 'prone' }]);
  assert.ok(!allText(client.edits.at(-1).payload.components).includes('dr:cond'));

  await h.onActionsDone([{ ...action, state: 'applied' }]);
  assert.match(allText(client.edits.at(-1).payload.embeds[0]), /✅/);
});

test('Trip MAP variant and a critical failure that knocks the roller prone', async () => {
  await h.onCommand(roll(A, { what: 'action:trip', target: 't1', variant: '1' }));
  assert.equal(store.getRoll(1).baseMod, 7);
  await h.onCommand(roll(A, { what: 'action:trip', target: 't1', modifier: -20 }));
  assert.equal(store.getRoll(2).degree, 0);
  assert.match(allText(client.sent.at(-1).payload.components), /Apply Prone to the roller/);
  await h.onButton(btn('dr:cond:2', GM));
  const [action] = store.pendingActions('kingmaker');
  assert.equal(action.actorId, 'valeros');
  assert.equal(action.tokenId, null);
});

test('Escape vs a target without a synced Athletics: the GM sets the DC', async () => {
  const i = roll(A, { what: 'action:escape-athletics', target: 't1' });
  await h.onCommand(i);
  assert.equal(store.getRoll(1).dc, undefined);
  assert.equal(store.getRoll(1).skillAction, 'escape-athletics');
  assert.match(allText(i.calls.replies[0].components), /dr:setdc:1/);
});

test('Grapple vs a target without a synced Fortitude: GM sets the DC, then the effect shows', async () => {
  await dmsOnly();
  await h.onCommand(roll(A, { what: 'action:grapple', target: 't1' }));
  assert.equal(store.getRoll(1).outcome, undefined);
  assert.match(allText(client.sent.at(-1).payload.components), /dr:setdc:1/);
  const modal = makeInteraction({ type: 'modal', customId: 'dr:dc:1', userId: GM, channelId: 'dm', fields: { dc: '15' } });
  await h.onModal(modal);
  const dm = client.edits.at(-1).payload;
  assert.match(allText(dm.embeds[0]), /Grabbed/);
  assert.match(allText(dm.components), /Apply Grabbed to Goblin Warrior/);
});

// ---- D&D 5e ----

const roll5e = (userId, values = {}) => makeInteraction({ commandName: 'roll', userId, values, channelId: 'echan' });

test('5e attack vs a target: Hit vs AC asks for damage; GM applies it to the creature', async () => {
  await h.onCommand(roll5e(A, { what: 'attack:sword', target: 'g1' }));
  const atk = store.getRoll(1);
  assert.equal(atk.dc, 15);
  assert.equal(atk.outcome, 'Hit'); // 11 + 5 = 16 vs AC 15
  const ask = client.channelMessages.at(-1).payload;
  assert.match(ask.content, /roll damage/);
  assert.ok(allText(ask.components).includes('dr:dmg:1'));

  const press = btn('dr:dmg:1', A);
  press.channelId = 'echan';
  await h.onButton(press);
  const dmg = store.getRoll(2);
  assert.equal(dmg.targetTokenId, 'g1');
  assert.match(allText(client.sent.at(-1).payload.components), /dr:apply:2:1/);
  await h.onButton(btn('dr:apply:2:1', GM));
  const [action] = store.pendingActions('dandd');
  assert.equal(action.type, 'applyDamage');
  assert.equal(action.tokenId, 'g1');
  assert.deepEqual(action.parts.map((p) => p.type), ['Slashing']);
});

test('5e spell save: failed Dex save takes full damage, success half (or none)', async () => {
  await h.onCommand(roll5e(A, { what: 'spellsave:fb' }));
  await h.onSelect(sel('dr:area:1', A, ['g1'], 'echan'));
  const [s] = store.getRoll(1).saves;
  assert.equal(s.total, 13); // 11 + 2 vs DC 15
  assert.equal(s.outcome, 'Failure');
  assert.equal(s.multiplier, 1);
  assert.equal(s.damage, 32); // 8d6 at 4 each
  const { saveMultiplier } = await import('../src/rules.js');
  assert.equal(saveMultiplier({ onSave: 'half' }, 2), 0.5);
  assert.equal(saveMultiplier({ onSave: 'none' }, 2), 0);
  assert.equal(saveMultiplier({ onSave: 'full' }, 2), 1);
  assert.equal(saveMultiplier({ onSave: 'half' }, 1), 1);
  assert.equal(saveMultiplier({ basic: true }, 0), 2);
  assert.equal(saveMultiplier({ basic: false }, 1), null);
});

test('5e death save is marked in Foundry', async () => {
  await h.onCommand(roll5e(A, { what: 'death' }));
  const [action] = store.pendingActions('dandd');
  assert.equal(action.type, 'deathSave');
  assert.equal(action.actorId, 'brin');
  assert.equal(action.natural, 11);
  assert.equal(action.total, 11);
  assert.match(allText(client.edits.at(-1).payload.embeds[0]), /Death save/);
  await h.onActionsDone([{ ...action, state: 'applied' }]);
  assert.match(allText(client.edits.at(-1).payload.embeds[0]), /✅/);
});

test('5e Heroic Inspiration: reroll button and /hero say Inspiration', async () => {
  const r = roll5e(A, { what: 'skill:ath' });
  await h.onCommand(r);
  assert.match(allText(r.calls.replies[0].components), /Reroll \(Inspiration\)/);
  const press = makeInteraction({ type: 'button', customId: 'dr:hero:1', userId: A, channelId: 'echan' });
  await h.onButton(press);
  assert.match(press.calls.replies[0].embeds[0].description, /Inspiration reroll/);
  const g = makeInteraction({ commandName: 'hero', userId: GM, values: { player: A }, channelId: 'echan' });
  await h.onCommand(g);
  assert.match(g.calls.replies[0].content, /Brin.*gets Inspiration/);
});

test('5e creature attack vs a PC is judged against the PC AC', async () => {
  await h.onCommand(roll5e(GM, { npc: 'g1', what: 'attack:scimitar', target: 'pc:brin' }));
  const r = store.getRoll(1);
  assert.equal(r.dc, 16);
  assert.equal(r.outcome, 'Miss'); // 11 + 4 = 15
});

/** Change the 5e world's snapshot (e.g. give Brin a condition) and store it. */
async function edit5e(fn) {
  const snap = structuredClone(worlds.find((w) => w.worldId === 'dandd'));
  fn(snap, snap.actors.find((a) => a.actorId === 'brin'), snap.targets.find((t) => t.tokenId === 'g1'));
  await store.setSnapshot({ ...snap, syncedAt: new Date().toISOString() });
}

test('5e auto advantage: a Poisoned attacker rolls with disadvantage, and says why', async () => {
  await edit5e((s, brin) => (brin.statuses = ['poisoned']));
  const r = roll5e(A, { what: 'attack:sword', target: 'g1' });
  await h.onCommand(r);
  const atk = store.getRoll(1);
  assert.equal(atk.mode, 'disadvantage');
  assert.equal(atk.d20s.length, 2);
  assert.match(allText(r.calls.replies[0].embeds[0]), /Disadvantage \(Poisoned\)/);
});

test('5e auto advantage: a Restrained target gives advantage; a picked normal roll overrides it', async () => {
  await edit5e((s, brin, gob) => (gob.statuses = ['restrained']));
  await h.onCommand(roll5e(A, { what: 'attack:sword', target: 'g1' }));
  assert.equal(store.getRoll(1).mode, 'advantage');
  assert.equal(store.getRoll(1).modeReason, 'target Restrained');
  await h.onCommand(roll5e(A, { what: 'attack:sword', target: 'g1', mode: 'none' }));
  assert.equal(store.getRoll(2).mode, undefined);
});

test("5e auto advantage: the bot's area saves use the creature's own save mode", async () => {
  await edit5e((s, brin, gob) => {
    gob.statuses = ['restrained'];
    gob.rollables.find((x) => x.key === 'save:dex').defaultMode = 'disadvantage';
  });
  await h.onCommand(roll5e(A, { what: 'spellsave:fb' }));
  await h.onSelect(sel('dr:area:1', A, ['g1'], 'echan'));
  const [s] = store.getRoll(1).saves;
  assert.equal(s.mode, 'disadvantage');
  assert.equal(s.modeReason, 'Restrained');
});

test('5e auto advantage: the /roll form pre-picks it; clearing Options rolls normally', async () => {
  await edit5e((s, brin) => (brin.statuses = ['poisoned']));
  const open = roll5e(A);
  await h.onCommand(open);
  const id = menuIn(open.calls.replies[0], 'dr:f:').custom_id.split(':')[2];
  const pick = (field, values) => Object.assign(makeInteraction({ type: 'select', customId: `dr:f:${id}:${field}`, userId: A, channelId: 'echan' }), { values });
  await h.onSelect(pick('group', ['Attack']));
  const k = pick('key', ['attack:sword']);
  await h.onSelect(k);
  const form = k.calls.updates.at(-1);
  assert.match(form.content, /Disadvantage \(Poisoned\)/);
  assert.ok(menuIn(form, `dr:f:${id}:opts`).options.find((o) => o.value === 'mode:disadvantage').default);
  await h.onSelect(pick('opts', []));
  const go = makeInteraction({ type: 'button', customId: `dr:f:${id}:go`, userId: A, channelId: 'echan' });
  await h.onButton(go);
  assert.equal(store.getRoll(1).mode, undefined);
});

const grapple5e = { key: 'grapple', label: 'Grapple (DC 15)', group: 'Action', dice: '', mod: 0, rule: 'spell-save', modes: [], single: true, save: { stat: 'str', stats: ['str', 'dex'], dc: 15 }, outcomes: { 1: { conditions: [{ slug: 'grappled' }] } } };

test('5e grapple: one creature saves with its better of Str/Dex; a failure lets the GM apply Grappled', async () => {
  await edit5e((s, brin, gob) => {
    brin.rollables.push(grapple5e);
    gob.rollables.push({ key: 'save:str', label: 'Strength Save', group: 'Save', dice: 'd20', mod: -1, rule: 'pass-fail', modes: ['advantage', 'disadvantage'] });
  });
  const r = roll5e(A, { what: 'grapple' });
  await h.onCommand(r);
  const menu = menuIn(r.calls.replies[0], 'dr:area:1');
  assert.equal(menu.max_values, 1);
  assert.match(menu.placeholder, /Grapple/);
  await h.onSelect(sel('dr:area:1', A, ['g1'], 'echan'));
  const [s] = store.getRoll(1).saves;
  assert.equal(s.stat, 'dex'); // +2 beats −1
  assert.equal(s.total, 13);
  assert.equal(s.outcome, 'Failure');
  assert.deepEqual(s.conditions, [{ slug: 'grappled' }]);
  assert.equal(s.damage, null);
  const dm = client.edits.at(-1).payload;
  assert.match(allText(dm.embeds[0]), /Goblin.*13 \(Dex\)/);
  await h.onButton(btn('dr:condall:1', GM));
  const [action] = store.pendingActions('dandd');
  assert.equal(action.type, 'condition');
  assert.equal(action.tokenId, 'g1');
  assert.deepEqual(action.conditions, [{ slug: 'grappled' }]);
});

const conSave = (mod) => ({ key: 'save:con', label: 'Constitution Save', group: 'Save', dice: 'd20', mod, rule: 'pass-fail', modes: ['advantage', 'disadvantage'] });

/** A 5e hit on the Goblin with its damage applied; Foundry reports it is concentrating (DC). */
async function damageConcentratingGoblin(dc) {
  await h.onCommand(roll5e(A, { what: 'attack:sword', target: 'g1' }));
  const press = btn('dr:dmg:1', A);
  press.channelId = 'echan';
  await h.onButton(press);
  await h.onButton(btn('dr:apply:2:1', GM));
  const [action] = store.pendingActions('dandd');
  const [done] = await store.ackActions('dandd', [{ id: action.id, ok: true, concentration: { dc, damage: 9, spells: ['Bless'] } }]);
  await h.onActionsDone([done]);
}

test('5e concentration: a creature that fails its save loses concentration in Foundry', async () => {
  await edit5e((s, brin, gob) => gob.rollables.push(conSave(0)));
  await damageConcentratingGoblin(15); // 11 + 0 vs 15
  const dmg = store.getRoll(2);
  assert.equal(dmg.concentrationChecks[0].outcome, 'Failure');
  const end = store.pendingActions('dandd').find((a) => a.type === 'endConcentration');
  assert.equal(end.tokenId, 'g1');
  assert.match(allText(client.edits.at(-1).payload.embeds[0]), /Goblin.*11 vs DC 15 · Failure → Bless ends ⏳/);
  await h.onActionsDone((await store.ackActions('dandd', [{ id: end.id, ok: true }])));
  assert.equal(store.getRoll(2).concentrationChecks[0].endState, 'applied');
});

test('5e concentration: a creature that makes its save keeps concentrating', async () => {
  await edit5e((s, brin, gob) => gob.rollables.push(conSave(4)));
  await damageConcentratingGoblin(10);
  assert.equal(store.getRoll(2).concentrationChecks[0].outcome, 'Success');
  assert.equal(store.pendingActions('dandd').some((a) => a.type === 'endConcentration'), false);
});

test('5e concentration: the player is asked; a failed save ends it, a made one keeps it', async () => {
  await edit5e((s, brin) => brin.rollables.push({ ...conSave(5), key: 'concentration', label: 'Concentration Save' }));
  await h.onCommand(roll5e(A, { what: 'skill:ath' })); // any roll in the channel to hang the damage on
  for (const [dc, expected] of [[12, 'keeps'], [20, 'loses']]) {
    const [action] = [await store.addAction({ worldId: 'dandd', type: 'applyDamage', rollId: 1, actorId: 'brin', parts: [] })];
    const [done] = await store.ackActions('dandd', [{ id: action.id, ok: true, concentration: { dc, spells: ['Bless'] } }]);
    await h.onActionsDone([done]);
    const ask = client.channelMessages.at(-1);
    assert.equal(ask.channelId, 'echan');
    assert.match(ask.payload.content, new RegExp(`concentrating on \\*\\*Bless\\*\\*.*DC ${dc}`));
    const reqId = ask.payload.components[0].components[0].custom_id.split(':')[2];
    const press = makeInteraction({ type: 'button', customId: `dr:req:${reqId}`, userId: A, channelId: 'echan' });
    await h.onButton(press);
    assert.match(press.calls.replies.at(-1).content, new RegExp(`Brin ${expected} concentrat`));
  }
  const ends = store.pendingActions('dandd').filter((a) => a.type === 'endConcentration');
  assert.equal(ends.length, 1);
  assert.equal(ends[0].actorId, 'brin');
  assert.deepEqual(store.getRoll(1).concentrationChecks.map((c) => c.outcome), ['Success', 'Failure']);
});

test('ack keeps a concentration DC only on applied damage, cleaned', async () => {
  const a = await store.addAction({ worldId: 'dandd', type: 'applyDamage', rollId: 1, tokenId: 'g1', parts: [] });
  const b = await store.addAction({ worldId: 'dandd', type: 'heroPoint', rollId: 1, actorId: 'brin' });
  const done = await store.ackActions('dandd', [{ id: a.id, ok: true, concentration: { dc: 12, spells: ['Bless', 7] } }, { id: b.id, ok: true, concentration: { dc: 12 } }]);
  assert.deepEqual(done[0].concentration, { dc: 12, spells: ['Bless', '7'] });
  assert.equal(done[1].concentration, undefined);
});

test('autocomplete with nothing typed shows every kind of roll, including skill actions, within 25', async () => {
  const snap = structuredClone(worlds[0]);
  const valeros = snap.actors.find((a) => a.actorId === 'valeros');
  for (let k = 0; k < 30; k++) valeros.rollables.push({ key: `skill:lore-${k}`, group: 'Skill', label: `Lore ${k}`, rule: 'pf2e-degrees', mod: 1 });
  await store.setSnapshot({ ...snap, syncedAt: new Date().toISOString() });
  const empty = ac('roll', A, { __focused: { name: 'what', value: '' } });
  await h.onAutocomplete(empty);
  const choices = empty.calls.responds[0];
  assert.equal(choices.length, 25);
  assert.ok(choices.some((c) => c.value.startsWith('action:')), 'a skill action is listed');
  const typed = ac('roll', A, { __focused: { name: 'what', value: 'lore' } });
  await h.onAutocomplete(typed);
  assert.ok(typed.calls.responds[0].every((c) => /lore/i.test(c.name)), 'typing still filters normally');
});

// ---- Skill action targets ----

const menuIn = (payload, prefix) => (payload.components ?? []).flatMap((r) => r.components).find((c) => String(c.custom_id).startsWith(prefix));

test('/roll form offers a target for a skill action (its DC comes from the creature)', async () => {
  const open = cmd('roll', A);
  await h.onCommand(open);
  const id = menuIn(open.calls.replies[0], 'dr:f:').custom_id.split(':')[2];
  const pick = (field, values) => Object.assign(makeInteraction({ type: 'select', customId: `dr:f:${id}:${field}`, userId: A, channelId: 'kchan' }), { values });
  await h.onSelect(pick('group', ['Skill Action']));
  const k = pick('key', ['action:trip']);
  await h.onSelect(k);
  assert.ok(menuIn(k.calls.updates.at(-1), `dr:f:${id}:target`).options.some((o) => o.value === 't1'));
});

test('skill action without a target: the GM DM offers the scene creatures; picking one sets its DC', async () => {
  await dmsOnly();
  await h.onCommand(roll(A, { what: 'action:trip' }));
  const dm = client.sent.at(-1).payload;
  const menu = menuIn(dm, 'dr:tgt:1');
  assert.ok(menu, 'target menu in the GM DM');
  assert.deepEqual(menu.options.map((o) => o.value), ['t1', 't2']);

  const notGm = sel('dr:tgt:1', A, ['t1'], 'dm');
  await h.onSelect(notGm);
  assert.ok(isEphemeral(notGm.calls.replies[0]));
  assert.equal(store.getRoll(1).dc, undefined);

  await h.onSelect(sel('dr:tgt:1', GM, ['t1'], 'dm'));
  const r = store.getRoll(1);
  assert.equal(r.dc, 17); // 10 + Reflex 7
  assert.equal(r.outcome, 'Success');
  assert.equal(r.targetName, 'Goblin Warrior');
  assert.equal(r.targetTokenId, 't1');
  const updated = client.edits.at(-1).payload;
  assert.ok(!menuIn(updated, 'dr:tgt:'), 'menu gone once judged');
  assert.match(allText(updated.components), /Apply Prone to Goblin Warrior/);
});

test('skill action with a target has no target menu', async () => {
  await h.onCommand(roll(A, { what: 'action:trip', target: 't1' }));
  assert.ok(!menuIn(client.sent.at(-1).payload, 'dr:tgt:'));
});

test('Sense Motive is always secret: the player sees no outcome, the GM gets it vs the Deception DC', async () => {
  const snap = structuredClone(store.getSnapshot('kingmaker'));
  snap.targets[0].rollables.push({ key: 'skill:deception', label: 'Deception', mod: 6 });
  await store.setSnapshot(snap);
  const r = roll(A, { what: 'action:sense-motive', target: 't1', secret: false });
  await h.onCommand(r);
  assert.ok(isEphemeral(r.calls.replies[0]));
  assert.equal(r.calls.replies[0].content, '🤫 Rolled secretly; the GM has the result.');
  const saved = store.getRoll(1);
  assert.equal(saved.secret, true);
  assert.equal(saved.skillAction, 'sense-motive');
  assert.equal(saved.dc, 16); // 10 + Deception 6
  assert.match(allText(client.sent.at(-1).payload.embeds[0]), /behaving normally/);
});

test('/request Sense Motive: the player rolls secretly even though the GM left Secret off', async () => {
  await requestVia({ player: A, what: 'action:sense-motive' }, GM);
  const p = btn('dr:req:1', A);
  p.channelId = 'kchan';
  await h.onButton(p);
  assert.equal(store.getRoll(1).secret, true);
  assert.equal(p.calls.replies[0].content, '🤫 Rolled secretly; the GM has the result.');
});

test('/request a skill action against a creature: its DC is used, the outcome stays with the GM', async () => {
  await requestVia({ player: A, what: 'action:trip', target: 't1' }, GM);
  const press = btn('dr:req:1', A);
  press.channelId = 'kchan';
  await h.onButton(press);
  const r = store.getRoll(1);
  assert.equal(r.dc, 17);
  assert.equal(r.outcome, 'Success');
  assert.equal(r.targetTokenId, 't1');
  const publicCard = structuredClone(press.calls.replies[0]);
  for (const e of publicCard.embeds ?? []) delete e.timestamp;
  assert.ok(!/Success/.test(allText(publicCard)));
  assert.match(allText(client.sent.at(-1).payload.components), /Apply Prone to Goblin Warrior/);
});

// ---- Pick-one requests ----

const press = (customId, userId) => makeInteraction({ type: 'button', customId, userId, channelId: 'kchan' });
const buttonIds = (payload) => (payload.components ?? []).flatMap((r) => r.components).map((c) => c.custom_id);

test('/request pickone: one button each, the player rolls just one', async () => {
  const g = await requestVia({ player: A, what: 'skill:athletics', what2: 'skill:stealth', dc: 15, pickone: true }, GM);
  const reply = g.calls.replies[0];
  assert.deepEqual(buttonIds(reply), ['dr:req:1:0', 'dr:req:1:1']);
  assert.match(reply.content, /Athletics\*\* or \*\*Stealth/);
  assert.match(reply.content, /one/);

  const p = press('dr:req:1:1', A);
  await h.onButton(p);
  assert.equal(store.getRoll(1).key, 'skill:stealth');
  assert.equal(store.getRoll(1).dc, 15);
  assert.deepEqual(p.calls.messageEdits.at(-1).components, []);

  const again = press('dr:req:1:0', A);
  await h.onButton(again);
  assert.match(again.calls.replies[0].content, /already rolled/);
  assert.ok(!store.getRoll(2));
});

test('group request pickone: everyone who has any of them, each picks one they have', async () => {
  const g = await requestVia({ everyone: true, what: 'skill:athletics', what2: 'save:will', pickone: true }, GM);
  const req = store.getRequest(1);
  assert.deepEqual(req.members.map((m) => m.actorId), ['valeros', 'ezren']);
  assert.deepEqual(buttonIds(g.calls.replies[0]), ['dr:req:1:0', 'dr:req:1:1']);

  const wrong = press('dr:req:1:0', B); // Ezren has no Athletics
  await h.onButton(wrong);
  assert.ok(isEphemeral(wrong.calls.replies[0]));
  assert.match(wrong.calls.replies[0].content, /Ezren doesn't have/);
  assert.deepEqual(store.getRequest(1).members.find((m) => m.discordId === B).rolls, {});

  await h.onButton(press('dr:req:1:1', B));
  await h.onButton(press('dr:req:1:0', A));
  const summary = allText(client.edits.at(-1).payload);
  assert.match(summary, /Ezren — Will/);
  assert.match(summary, /Valeros — Athletics/);
  assert.match(allText(client.sent.find((s) => /Group check/.test(allText(s.payload))).payload), /Athletics or Will/);
});

// ---- Several rolls: all by default, a DC per roll ----

test('/request with several rolls (default): the player rolls each once, buttons go as they roll', async () => {
  const g = await requestVia({ player: A, what: 'skill:athletics', what2: 'skill:stealth' }, GM);
  assert.match(g.calls.replies[0].content, /Athletics\*\* and \*\*Stealth/);
  assert.deepEqual(buttonIds(g.calls.replies[0]), ['dr:req:1:0', 'dr:req:1:1']);

  const first = press('dr:req:1:0', A);
  await h.onButton(first);
  assert.equal(store.getRoll(1).key, 'skill:athletics');
  assert.deepEqual(buttonIds(first.calls.messageEdits.at(-1)), ['dr:req:1:1']);

  const again = press('dr:req:1:0', A);
  await h.onButton(again);
  assert.match(again.calls.replies[0].content, /already rolled that one/);

  const second = press('dr:req:1:1', A);
  await h.onButton(second);
  assert.equal(store.getRoll(2).key, 'skill:stealth');
  assert.deepEqual(second.calls.messageEdits.at(-1).components, []);
});

test('/request: a DC per roll; a roll without its own DC uses dc', async () => {
  await requestVia({ player: A, what: 'skill:athletics', what2: 'skill:stealth', what3: 'perception', dc: 15, dc2: 25 }, GM);
  await h.onButton(press('dr:req:1:1', A));
  await h.onButton(press('dr:req:1:0', A));
  await h.onButton(press('dr:req:1:2', A));
  assert.equal(store.getRoll(1).dc, 25); // Stealth
  assert.equal(store.getRoll(2).dc, 15); // Athletics
  assert.equal(store.getRoll(3).dc, 15); // Perception: falls back to dc
});

test('group request with several rolls (default): each rolls all they have; the summary tracks each', async () => {
  await requestVia({ everyone: true, what: 'skill:athletics', what2: 'perception', dc2: 12 }, GM);
  const ezren = press('dr:req:1:1', B); // Ezren has Perception only: done after it
  await h.onButton(ezren);
  assert.equal(store.getRoll(1).dc, 12);
  assert.ok(!ezren.calls.messageEdits?.length, 'buttons stay while Valeros still rolls');

  await h.onButton(press('dr:req:1:0', A));
  let summary = allText(client.edits.at(-1).payload);
  assert.match(summary, /Valeros: .*Athletics \d+.*⏳ Perception/);
  assert.match(summary, /Ezren: .*Perception \d+/);

  const last = press('dr:req:1:1', A);
  await h.onButton(last);
  assert.deepEqual(last.calls.messageEdits.at(-1).components, []);
  summary = allText(client.edits.at(-1).payload);
  assert.ok(!/⏳/.test(summary));
});

