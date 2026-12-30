import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createConversations } from '../src/assistant/conversations.js';

const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const line = (o) => JSON.stringify(o);
const user = (cwd, text, extra = {}) => line({ type: 'user', cwd, message: { role: 'user', content: text }, ...extra });
const claude = (cwd, text) => line({ type: 'assistant', cwd, message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'HIDDEN' }, { type: 'text', text }] } });

/** A Claude home with one campaign folder allowed and other work next to it. */
async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'conv-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const campaign = path.join(root, 'Kingmaker');
  const projectsDir = path.join(root, 'projects');
  const save = async (cwd, n, lines, at) => {
    const dir = path.join(projectsDir, cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${id(n)}.jsonl`);
    await fs.writeFile(file, lines.join('\n') + '\n');
    await fs.utimes(file, at, at);
    return file;
  };
  return { campaign, projectsDir, save, conversations: createConversations({ folders: [campaign], projectsDir }) };
}

test('lists only conversations started in the chosen folders, newest first', async (t) => {
  const { campaign, save, conversations } = await setup(t);
  await save(campaign, 1, [user(campaign, 'old plans'), line({ type: 'ai-title', aiTitle: 'Old plans' })], 1000);
  await save(path.join(campaign, 'chapter 2'), 2, [user(path.join(campaign, 'chapter 2'), 'x'), line({ type: 'ai-title', aiTitle: 'Auto' }), line({ type: 'custom-title', customTitle: 'Chapter two' })], 3000);
  await save(campaign, 3, [user(campaign, 'Who is  the miller?\nTell me')], 2000);
  // Same start of the name, and a name that encodes to the same folder: both are other folders.
  await save(`${campaign} work`, 4, [user(`${campaign} work`, 'secret work')], 4000);
  await save(path.join(path.dirname(campaign), 'Kingmaker-chapter 2'), 5, [user(path.join(path.dirname(campaign), 'Kingmaker-chapter 2'), 'secret work')], 5000);
  const list = await conversations.list();
  assert.deepEqual(list.map((c) => [c.id, c.title]), [[id(2), 'Chapter two'], [id(3), 'Who is the miller? Tell me'], [id(1), 'Old plans']]);
  assert.equal(list[0].at, 3000 * 1000);
  assert.ok(!JSON.stringify(list).includes(campaign.slice(0, 5)), 'paths stay on the bot');
});

test('has and preview refuse anything outside the chosen folders', async (t) => {
  const { campaign, save, conversations } = await setup(t);
  await save(campaign, 1, [user(campaign, 'hi')], 1000);
  const other = path.join(path.dirname(campaign), 'work');
  await save(other, 2, [user(other, 'secret')], 1000);
  assert.equal(await conversations.has(id(1)), true);
  for (const bad of [id(2), id(9), '../x', '', undefined]) {
    assert.equal(await conversations.has(bad), false);
    assert.equal(await conversations.preview(bad), null);
  }
});

test('preview shows the end as typed: no thinking, tool results or inserted text', async (t) => {
  const { campaign, save, conversations } = await setup(t);
  await save(campaign, 1, [
    user(campaign, 'first <system-reminder>INSERTED</system-reminder>'),
    claude(campaign, 'answer'),
    user(campaign, [{ type: 'tool_result', content: 'TOOL' }]),
    user(campaign, 'META', { isMeta: true }),
    'not json',
    user(campaign, 'last'),
  ], 1000);
  assert.deepEqual(await conversations.preview(id(1)), [
    { who: 'gm', text: 'first' },
    { who: 'claude', text: 'answer' },
    { who: 'gm', text: 'last' },
  ]);
});

test('a very long conversation is read from its start and end only', async (t) => {
  const { campaign, save, conversations } = await setup(t);
  const filler = Array.from({ length: 3000 }, () => claude(campaign, 'z'.repeat(1000)));
  await save(campaign, 1, [user(campaign, 'start'), ...filler, user(campaign, 'the end'), line({ type: 'ai-title', aiTitle: 'Long one' })], 1000);
  assert.equal((await conversations.list())[0].title, 'Long one');
  assert.equal((await conversations.preview(id(1))).at(-1).text, 'the end');
});

test('no Claude folder on this computer: an empty list', async () => {
  const c = createConversations({ folders: [path.resolve('/x')], projectsDir: path.resolve('/nowhere/at/all') });
  assert.deepEqual(await c.list(), []);
});
