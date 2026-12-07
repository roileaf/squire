import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTranscript } from '../src/assistant/transcript.js';
import { createOptOutStore } from '../src/assistant/optout.js';

const H = 3600_000;
const U1 = '111111111111111111';
const U2 = '222222222222222222';

test('lines are kept per world', () => {
  const t = createTranscript({ now: () => 1000 });
  t.add('A', { userId: U1, name: 'Ann', text: 'hi', at: 1000 });
  assert.equal(t.lines('A').length, 1);
  assert.deepEqual(t.lines('B'), []);
});

test('old lines are pruned on the next add', () => {
  let now = 0;
  const t = createTranscript({ now: () => now });
  t.add('A', { userId: U1, name: 'Ann', text: 'old', at: 0 });
  now = 5 * H;
  t.add('A', { userId: U1, name: 'Ann', text: 'mid', at: now });
  assert.deepEqual(t.lines('A').map((l) => l.text), ['old', 'mid'], 'a 5-hour session keeps its start');
  now = 7 * H;
  t.add('A', { userId: U1, name: 'Ann', text: 'new', at: now });
  assert.deepEqual(t.lines('A').map((l) => l.text), ['mid', 'new']);
});

test('sinceMs filters', () => {
  const t = createTranscript({ now: () => 10_000 });
  t.add('A', { userId: U1, name: 'Ann', text: 'one', at: 1000 });
  t.add('A', { userId: U1, name: 'Ann', text: 'two', at: 5000 });
  t.add('A', { userId: U1, name: 'Ann', text: 'three', at: 9000 });
  assert.deepEqual(t.lines('A', { sinceMs: 5000 }).map((l) => l.text), ['two', 'three']);
});

test('removeUser deletes across worlds and returns the count', () => {
  const t = createTranscript({ now: () => 100 });
  t.add('A', { userId: U1, name: 'Ann', text: 'a1', at: 1 });
  t.add('A', { userId: U2, name: 'Bob', text: 'a2', at: 2 });
  t.add('B', { userId: U1, name: 'Ann', text: 'b1', at: 3 });
  assert.equal(t.removeUser(U1), 2);
  assert.deepEqual(t.lines('A').map((l) => l.text), ['a2']);
  assert.deepEqual(t.lines('B'), []);
  assert.equal(t.removeUser(U1), 0);
});

test('clear empties one world', () => {
  const t = createTranscript({ now: () => 100 });
  t.add('A', { userId: U1, name: 'Ann', text: 'a', at: 1 });
  t.add('B', { userId: U1, name: 'Ann', text: 'b', at: 2 });
  t.clear('A');
  assert.deepEqual(t.lines('A'), []);
  assert.equal(t.lines('B').length, 1);
});

test('format gives [HH:MM:SS] Name: text in local time', () => {
  const t = createTranscript();
  const at = new Date(2026, 0, 2, 3, 4, 5).getTime();
  const out = t.format([
    { userId: U1, name: 'Ann', text: 'hello there', at },
    { userId: U2, name: 'Bob', text: 'bye', at: new Date(2026, 0, 2, 13, 14, 15).getTime() },
  ]);
  assert.equal(out, '[03:04:05] Ann: hello there\n[13:14:15] Bob: bye');
  assert.equal(t.format([]), '');
});

test('opt-out persists across reload and can be removed', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dr-optout-'));
  const a = await createOptOutStore(dir);
  assert.equal(a.has(U1), false);
  await a.set(U1, true);
  assert.equal(a.has(U1), true);

  const b = await createOptOutStore(dir);
  assert.equal(b.has(U1), true);
  assert.deepEqual(b.list(), [U1]);
  const raw = JSON.parse(await fs.readFile(path.join(dir, 'assistant-optout.json'), 'utf8'));
  assert.deepEqual(raw, [U1]);

  await b.set(U1, false);
  assert.equal(b.has(U1), false);
  const c = await createOptOutStore(dir);
  assert.deepEqual(c.list(), []);
  assert.deepEqual((await fs.readdir(dir)).filter((f) => f.endsWith('.tmp')), []);
});

test('a corrupt opt-out file is treated as empty and moved aside', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dr-optout-'));
  await fs.writeFile(path.join(dir, 'assistant-optout.json'), '{not json');
  const warns = [];
  const warn = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  let store;
  try {
    store = await createOptOutStore(dir);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(store.list(), []);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /assistant-optout\.json/);
  const files = await fs.readdir(dir);
  const aside = files.filter((f) => f.startsWith('assistant-optout.json.corrupt-'));
  assert.equal(aside.length, 1);
  assert.equal(await fs.readFile(path.join(dir, aside[0]), 'utf8'), '{not json');
  assert.equal(files.includes('assistant-optout.json'), false);
  await store.set(U1, true);
  assert.deepEqual((await createOptOutStore(dir)).list(), [U1]);
});
