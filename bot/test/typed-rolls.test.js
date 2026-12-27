import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createStore } from '../src/store.js';
import { createHandlers } from '../src/handlers.js';
import { loadConfig } from '../src/config.js';
import { typedRolls, canReadMessages } from '../src/typed-rolls.js';
import { makeClient } from './fakes.js';

const worlds = JSON.parse(readFileSync(new URL('./fixtures/worlds.json', import.meta.url)));
const A = '111111111111111111';
let store;
let h;
const build = (extra = {}) => createHandlers({ store, gmIds: new Set(), rng: () => 0.5, client: makeClient(), log: { warn() {}, error() {} }, ...extra });

beforeEach(async () => {
  store = await createStore(await fs.mkdtemp(path.join(os.tmpdir(), 'dr-tr-')));
  for (const w of worlds) await store.setSnapshot({ ...structuredClone(w), syncedAt: new Date().toISOString() });
  h = build();
});

function message(content, extra = {}) {
  const replies = [];
  return {
    replies,
    content,
    author: { id: A, username: 'val', displayName: 'Val', bot: false },
    guildId: 'guild1',
    channelId: 'kchan',
    channel: { id: 'kchan', parentId: null },
    reply: async (p) => {
      replies.push(p);
      return { id: `m${replies.length}`, channelId: 'kchan' };
    },
    ...extra,
  };
}

test('typedRolls: the rolls in a pasted message', () => {
  assert.deepEqual(typedRolls('/r 1d20+5+2 "comodities2"'), ['1d20+5+2 "comodities2"']);
  assert.deepEqual(typedRolls('  /R 1d20\n/r 2d6 "ore"\nthanks'), ['1d20', '2d6 "ore"']);
  for (const other of ['', 'hello', '/roll x', '/r', '/random 1d20', 'try /r 1d20', 'hi\n/r 1d20']) assert.deepEqual(typedRolls(other), [], other);
  assert.equal(typedRolls(Array(30).fill('/r 1d20').join('\n')).length, 10);
});

test('a pasted /r is rolled as a reply, saved for the campaign, and pings nobody', async () => {
  const m = message('/r 1d20+5+2 "comodities2"');
  await h.onMessage(m);
  assert.equal(m.replies.length, 1);
  assert.equal(m.replies[0].embeds[0].title, '🎲 comodities2');
  assert.deepEqual(m.replies[0].allowedMentions, { parse: [], repliedUser: false });
  const roll = store.getRoll(1);
  assert.deepEqual([roll.formula, roll.worldId, roll.discordId, roll.messageId], ['1d20+5+2', 'kingmaker', A, 'm1']);
});

test('several pasted lines roll in order; a bad one says so and the rest still roll', async () => {
  const m = message('/r 1d20 "a"\n/r banana\n/r 1d6 "b"');
  await h.onMessage(m);
  assert.equal(m.replies.length, 3);
  assert.match(m.replies[1].content, /Bad formula/);
  assert.equal(m.replies[1].flags, undefined, 'a normal message cannot be answered privately');
  assert.deepEqual([store.getRoll(1).label, store.getRoll(2).label], ['a', 'b']);
});

test('chat, bots, private messages and other channels are left alone', async () => {
  const bot = message('/r 1d20');
  bot.author.bot = true;
  const others = [message('hello'), bot, message('/r 1d20', { guildId: null })];
  for (const m of others) await h.onMessage(m);
  const elsewhere = message('/r 1d20');
  await build({ allowedChannels: new Set(['other']) }).onMessage(elsewhere);
  for (const m of [...others, elsewhere]) assert.equal(m.replies.length, 0);
  assert.equal(store.getRoll(1), undefined);
});

test('a reply Discord refuses does not throw', async () => {
  const refuse = async () => {
    throw new Error('Missing Permissions');
  };
  await h.onMessage(message('/r 1d20', { reply: refuse }));
  await h.onMessage(message('/r banana', { reply: refuse }));
});

test('canReadMessages: Message Content Intent on, for a small or a verified bot', () => {
  assert.equal(canReadMessages(0), false);
  assert.equal(canReadMessages(undefined), false);
  assert.equal(canReadMessages(1 << 18), true);
  assert.equal(canReadMessages((1 << 19) | (1 << 23)), true);
});

test('TYPED_ROLLS is off unless set to on', () => {
  const env = { DISCORD_TOKEN: 't', DISCORD_CLIENT_ID: 'c', DISCORD_GUILD_ID: 'g', FOUNDRY_TOKEN: 'f', FOUNDRY_ORIGIN: 'o', GM_DISCORD_IDS: '1' };
  assert.equal(loadConfig(env).typedRolls, false);
  assert.equal(loadConfig({ ...env, TYPED_ROLLS: 'on' }).typedRolls, true);
});
