import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTranscript, openTranscript } from '../src/assistant/transcript.js';
import { createOptOutStore } from '../src/assistant/optout.js';

const H = 3600_000;
const D = 24 * H;
const U1 = '111111111111111111';
const U2 = '222222222222222222';

test('lines are kept per world', () => {
  const t = createTranscript({ now: () => 1000 });
  t.add('A', { userId: U1, name: 'Ann', text: 'hi', at: 1000 });
  assert.equal(t.lines('A').length, 1);
  assert.deepEqual(t.lines('B'), []);
});

test('a long session keeps its start; a world goes 7 days after its newest line', () => {
  let now = 0;
  const t = createTranscript({ now: () => now });
  t.add('A', { userId: U1, name: 'Ann', text: 'old', at: 0 });
  now = 10 * H;
  t.add('A', { userId: U1, name: 'Ann', text: 'new', at: now });
  assert.deepEqual(t.lines('A').map((l) => l.text), ['old', 'new'], 'a 10-hour session keeps its start');
  now = 10 * H + 7 * D - 1;
  assert.equal(t.lines('A').length, 2, 'still there just under 7 days after the newest line');
  now = 10 * H + 7 * D + 1;
  assert.deepEqual(t.lines('A'), []);
});

/** A fresh temp data dir per test. */
const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'dr-transcript-'));
const fileOf = (dir) => path.join(dir, 'assistant-transcripts.json');

test('lines are saved to disk and come back after a restart', async () => {
  const dir = await tempDir();
  const a = await openTranscript({ dataDir: dir, now: () => 2000 });
  a.add('w1', { userId: U1, name: 'Ann', text: 'one', at: 1000 });
  a.add('w1', { userId: U2, name: 'Bob', text: 'two', at: 2000 });
  await a.flush();
  const b = await openTranscript({ dataDir: dir, now: () => 3000 });
  assert.deepEqual(b.lines('w1').map((l) => [l.userId, l.name, l.text, l.at]), [[U1, 'Ann', 'one', 1000], [U2, 'Bob', 'two', 2000]]);
  assert.deepEqual((await fs.readdir(dir)).filter((f) => f.endsWith('.tmp')), []);
});

test('adds are written after a short pause, not on every line', async () => {
  const dir = await tempDir();
  const t = await openTranscript({ dataDir: dir, now: () => 1000, debounceMs: 30 });
  t.add('w1', { userId: U1, name: 'Ann', text: 'one', at: 1000 });
  await assert.rejects(fs.readFile(fileOf(dir), 'utf8'), { code: 'ENOENT' });
  await new Promise((r) => setTimeout(r, 80));
  await t.flush();
  assert.deepEqual(JSON.parse(await fs.readFile(fileOf(dir), 'utf8')).w1.map((l) => l.text), ['one']);
});

test('a world whose newest line is older than 7 days is dropped on load', async () => {
  const dir = await tempDir();
  const now = 100 * D;
  await fs.writeFile(fileOf(dir), JSON.stringify({
    old: [{ userId: U1, name: 'Ann', text: 'stale', at: now - 8 * D }],
    fresh: [{ userId: U1, name: 'Ann', text: 'early', at: now - 9 * D }, { userId: U1, name: 'Ann', text: 'late', at: now - D }],
  }));
  const t = await openTranscript({ dataDir: dir, now: () => now });
  assert.deepEqual(t.lines('old'), []);
  assert.deepEqual(t.lines('fresh').map((l) => l.text), ['early', 'late']);
  await t.flush();
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(fileOf(dir), 'utf8'))), ['fresh']);
});

test('clear and opt-out removal reach the file at once', async () => {
  const dir = await tempDir();
  const t = await openTranscript({ dataDir: dir, now: () => 1000, debounceMs: 60_000 });
  t.add('w1', { userId: U1, name: 'Ann', text: 'a', at: 1000 });
  t.add('w2', { userId: U1, name: 'Ann', text: 'b', at: 1000 });
  t.add('w2', { userId: U2, name: 'Bob', text: 'c', at: 1000 });
  t.clear('w1');
  assert.equal(t.removeUser(U1), 1);
  // No flush: the debounce is a minute, so only an immediate write can have put this on disk.
  // Wait for that write (slow when the whole suite runs), far short of the minute. Read only between
  // writes: on Windows an open file can't be replaced, so reading during one could make the save fail.
  let saved = null;
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    if ((await fs.readdir(dir)).some((n) => n.endsWith('.tmp'))) continue;
    saved = await fs.readFile(fileOf(dir), 'utf8').then(JSON.parse, () => null);
    if (saved && !saved.w1 && saved.w2?.length === 1) break;
  }
  assert.ok(saved, 'the file was written');
  assert.deepEqual(Object.keys(saved), ['w2']);
  assert.deepEqual(saved.w2.map((l) => l.text), ['c']);
});

test('a corrupt transcript file is moved aside and the store starts empty', async () => {
  const dir = await tempDir();
  await fs.writeFile(fileOf(dir), '{not json');
  const warns = [];
  const warn = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  let t;
  try {
    t = await openTranscript({ dataDir: dir });
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(t.lines('w1'), []);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /assistant-transcripts\.json/);
  const files = await fs.readdir(dir);
  assert.equal(files.filter((f) => f.startsWith('assistant-transcripts.json.corrupt-')).length, 1);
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
