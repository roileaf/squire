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
  return { campaign, projectsDir, save, conversations: createConversations({ folders: [campaign], projectsDir, claude: async () => '[]' }) };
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

test('get and preview refuse anything outside the chosen folders', async (t) => {
  const { campaign, save, conversations } = await setup(t);
  await save(campaign, 1, [user(campaign, 'hi')], 1000);
  const other = path.join(path.dirname(campaign), 'work');
  await save(other, 2, [user(other, 'secret')], 1000);
  await fs.mkdir(path.join(campaign, 'chats'), { recursive: true });
  await fs.mkdir(path.join(campaign, '.git'), { recursive: true });
  for (const f of ['CLAUDE.md', 'chats/Dana.md', '.git/config', '.env']) await fs.writeFile(path.join(campaign, f), 'x');
  assert.deepEqual(await conversations.get(id(1)), { id: id(1), cwd: campaign, root: campaign, files: ['chats/Dana.md', 'CLAUDE.md'] });
  for (const bad of [id(2), id(9), '../x', '', undefined]) {
    assert.equal(await conversations.get(bad), null);
    assert.equal(await conversations.preview(bad), null);
    assert.equal(await conversations.history(bad), null);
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

test('a conversation whose first message is a whole chat is still found', async (t) => {
  const { campaign, save, conversations } = await setup(t);
  const chat = 'א'.repeat(200_000);
  await save(campaign, 1, [line({ type: 'queue-operation', content: chat }), JSON.stringify({ type: 'user', message: { role: 'user', content: chat }, cwd: campaign }), line({ type: 'custom-title', customTitle: 'Dana' })], 1000);
  assert.equal((await conversations.list())[0]?.title, 'Dana');
});

test('knows which conversations are open in Claude right now', async () => {
  const make = (claude) => createConversations({ folders: [path.resolve('/x')], projectsDir: path.resolve('/no'), claude });
  const c = make(async (args) => { assert.deepEqual(args, ['agents', '--json']); return JSON.stringify([{ sessionId: 'a' }]); });
  assert.equal(await c.isOpen('a'), true);
  assert.equal(await c.isOpen('b'), false);
  // Can't tell: treat it as open, so nothing is written over it.
  assert.equal(await make(async () => { throw new Error('old version'); }).isOpen('a'), true);
});

test('a chat becomes a file in the campaign folder and a conversation that has read it', async (t) => {
  const { campaign, projectsDir } = await setup(t);
  await fs.mkdir(campaign);
  const calls = [];
  const c = createConversations({ folders: [campaign], projectsDir, claude: async (args, opts) => { calls.push({ args, ...opts }); return 'Ready.'; } });
  const made = await c.create({ name: 'Dana: the ford?', text: 'GM: hi\n\nClaude: hello' });
  assert.equal(made.title, 'Dana: the ford?');
  assert.equal(await fs.readFile(path.join(campaign, 'chats', 'Dana the ford.md'), 'utf8'), 'GM: hi\n\nClaude: hello\n');
  const [{ args, cwd, input }] = calls;
  assert.equal(args[args.indexOf('--session-id') + 1], made.id);
  assert.equal(args[args.indexOf('--name') + 1], 'Dana: the ford?');
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.equal(cwd, campaign);
  assert.match(input, /Claude: hello/);
  assert.doesNotMatch(input, /latest part/);

  // The same name again never overwrites; a very long chat goes in by its end, with the file for the rest.
  await c.create({ name: 'Dana: the ford?', text: `START${'x'.repeat(300_000)}END` });
  assert.deepEqual((await fs.readdir(path.join(campaign, 'chats'))).sort(), ['Dana the ford (2).md', 'Dana the ford.md']);
  assert.ok(calls[1].input.length < 110_000 && calls[1].input.includes('END') && !calls[1].input.includes('START'));
  assert.match(calls[1].input, /latest part[\s\S]*Dana the ford \(2\)\.md/);
});

test('names stay inside the chats folder, and a failed start leaves no file', async (t) => {
  const { campaign, projectsDir } = await setup(t);
  await fs.mkdir(campaign);
  let fail = false;
  const c = createConversations({ folders: [campaign], projectsDir, claude: async () => { if (fail) throw new Error('no'); return ''; } });
  for (const name of ['../../evil', 'con', '???']) await c.create({ name, text: 'x' });
  assert.deepEqual((await fs.readdir(path.join(campaign, 'chats'))).sort(), ['_con.md', 'chat.md', 'evil.md']);
  fail = true;
  await assert.rejects(c.create({ name: 'later', text: 'x' }));
  assert.equal((await fs.readdir(path.join(campaign, 'chats'))).length, 3);
});

test('history gives whole questions and answers, oldest first', async (t) => {
  const { campaign, save, conversations } = await setup(t);
  const long = 'z'.repeat(5000);
  await save(campaign, 1, [
    user(campaign, 'Who is the miller? <system-reminder>INSERTED</system-reminder>'),
    claude(campaign, 'Let me look.'),
    user(campaign, [{ type: 'tool_result', content: 'TOOL' }]),
    claude(campaign, long),
    user(campaign, 'cancelled, never answered'),
    user(campaign, `and why? ${long}`),
    claude(campaign, 'Because.'),
  ], 1000);
  assert.deepEqual(await conversations.history(id(1)), {
    turns: [{ question: 'Who is the miller?', answer: `Let me look.\n\n${long}` }, { question: `and why? ${long}`, answer: 'Because.' }],
    more: false,
  });
});

test('history shows only the latest part of a long conversation, and says there is more', async (t) => {
  const { campaign, save, conversations } = await setup(t);
  await save(campaign, 1, Array.from({ length: 100 }, (_, i) => [user(campaign, `q${i}`), claude(campaign, `a${i}`)]).flat(), 1000);
  const { turns, more } = await conversations.history(id(1));
  assert.equal(more, true);
  assert.equal(turns.length, 30);
  assert.deepEqual(turns.at(-1), { question: 'q99', answer: 'a99' });
});

test('history of a chat that was brought in shows the chat itself, not how it was handed over', async (t) => {
  const { campaign, projectsDir, save } = await setup(t);
  await fs.mkdir(campaign);
  let handed;
  const c = createConversations({ folders: [campaign], projectsDir, claude: async (args, { input }) => { handed = input; return ''; } });
  await c.create({ name: 'Dana', text: 'GM: hi\n\nstill me\n\nClaude: hello\n\n> a scene\n\nGM: and then?\n\nClaude: rain' });
  await save(campaign, 1, [user(campaign, handed), claude(campaign, 'Ready.'), user(campaign, 'go on'), claude(campaign, 'more')], 1000);
  assert.deepEqual(await c.history(id(1)), {
    turns: [{ question: 'hi\n\nstill me', answer: 'hello\n\n> a scene' }, { question: 'and then?', answer: 'rain' }, { question: 'go on', answer: 'more' }],
    more: false,
  });
});
