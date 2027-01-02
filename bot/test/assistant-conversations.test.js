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
    at: 1_000_000,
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
    at: 1_000_000,
    turns: [{ question: 'hi\n\nstill me', answer: 'hello\n\n> a scene' }, { question: 'and then?', answer: 'rain' }, { question: 'go on', answer: 'more' }],
    more: false,
  });
});

/** Conversations whose Claude saves what it is sent, as the real one does. */
async function chats(t) {
  const { campaign, projectsDir, save } = await setup(t);
  await fs.mkdir(campaign);
  const calls = [];
  const state = { fail: false };
  const c = createConversations({
    folders: [campaign],
    projectsDir,
    claude: async (args, { cwd, input }) => {
      if (state.fail) throw new Error('no');
      calls.push({ args, cwd, input });
      const which = args[args.indexOf('--session-id') + 1 || args.indexOf('--resume') + 1];
      const dir = path.join(projectsDir, campaign.replace(/[^a-zA-Z0-9]/g, '-'));
      await fs.mkdir(dir, { recursive: true });
      await fs.appendFile(path.join(dir, which + '.jsonl'), [user(campaign, input), claude(campaign, 'Ready.')].join('\n') + '\n');
      return 'Ready.';
    },
  });
  const file = (name) => path.join(campaign, 'chats', name);
  return { c, calls, state, campaign, save, file };
}

const FIRST = 'GM: hi\n\nClaude: hello\n\nGM: and then?\n\nClaude: rain';

test('updating a chat hands over only its new messages, and the file has all of it', async (t) => {
  const { c, calls, campaign, file } = await chats(t);
  const { id: made } = await c.create({ name: 'Dana', text: FIRST });
  assert.deepEqual((await c.chats()).map(({ title, ...x }) => x), [{ id: made, start: FIRST, length: FIRST.length }]);
  const grown = FIRST + '\n\nGM: who came?\n\nClaude: Oleg';
  assert.deepEqual(await c.update({ id: made, text: grown, model: 'opus' }), { id: made, added: 2 });
  const { args, cwd, input } = calls[1];
  assert.equal(args[args.indexOf('--resume') + 1], made);
  assert.equal(args[args.indexOf('--model') + 1], 'opus');
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.ok(!args.includes('--no-session-persistence'));
  assert.equal(cwd, campaign);
  assert.match(input, /GM: who came\?\n\nClaude: Oleg/);
  assert.doesNotMatch(input, /rain/);
  assert.equal(await fs.readFile(file('Dana.md'), 'utf8'), grown + '\n');
  // Again, with nothing new, then with more: only what came since the last time.
  assert.equal((await c.update({ id: made, text: grown })).added, 0);
  assert.equal(calls.length, 2);
  assert.equal((await c.update({ id: made, text: grown + '\n\nGM: why?' })).added, 1);
  assert.doesNotMatch(calls[2].input, /Oleg/);
  // The window shows one chat, without how it was handed over.
  assert.deepEqual((await c.history(made)).turns, [{ question: 'hi', answer: 'hello' }, { question: 'and then?', answer: 'rain' }, { question: 'who came?', answer: 'Oleg' }]);
});

test('an older export changes nothing', async (t) => {
  const { c, calls, file } = await chats(t);
  const { id: made } = await c.create({ name: 'Dana', text: FIRST });
  assert.equal((await c.update({ id: made, text: 'GM: hi\n\nClaude: hello' })).added, 0);
  assert.equal(calls.length, 1);
  assert.equal(await fs.readFile(file('Dana.md'), 'utf8'), FIRST + '\n');
});

test('a message edited in Claude: everything from there on is handed over again, and said to replace it', async (t) => {
  const { c, calls } = await chats(t);
  const { id: made } = await c.create({ name: 'Dana', text: FIRST });
  const r = await c.update({ id: made, text: 'GM: hi\n\nClaude: hello\n\nGM: and the night after?\n\nClaude: snow' });
  assert.equal(r.added, 2);
  assert.match(calls[1].input, /replace/);
  assert.match(calls[1].input, /<chat>\nGM: and the night after\?\n\nClaude: snow\n<\/chat>/);
});

test('another chat is refused, and a failed update can be tried again', async (t) => {
  const { c, calls, state, file } = await chats(t);
  const { id: made } = await c.create({ name: 'Dana', text: FIRST });
  await assert.rejects(c.update({ id: made, text: 'GM: hi\n\nClaude: something else entirely, and long' }), (e) => e.status === 409);
  state.fail = true;
  await assert.rejects(c.update({ id: made, text: FIRST + '\n\nGM: x' }));
  assert.equal(await fs.readFile(file('Dana.md'), 'utf8'), FIRST + '\n');
  state.fail = false;
  assert.equal((await c.update({ id: made, text: FIRST + '\n\nGM: x' })).added, 1);
  assert.equal(calls.length, 2);
});

test('chats added before this, whose conversation does not name the file, are found by their text', async (t) => {
  const { c, campaign, save, file } = await chats(t);
  await fs.mkdir(path.join(campaign, 'chats'));
  await fs.writeFile(file('Dana.md'), FIRST + '\n');
  await fs.writeFile(file('Other.md'), 'GM: other\n');
  const intro = 'Below is a chat the game master had with Claude about this campaign. It continues here, so treat it as the earlier part of this conversation.';
  await save(campaign, 1, [user(campaign, intro + '\n\n<chat>\n' + FIRST + '\n</chat>\n\nReply only with: Ready.'), claude(campaign, 'Ready.'), line({ type: 'custom-title', customTitle: 'Dana' })], 1000);
  await save(campaign, 2, [user(campaign, 'a normal conversation')], 2000);
  assert.deepEqual(await c.chats(), [{ id: id(1), title: 'Dana', start: FIRST, length: FIRST.length }]);
  assert.equal((await c.update({ id: id(1), text: FIRST + '\n\nGM: x' })).added, 1);
  // Still known after that, now by the file's name.
  assert.equal((await c.chats())[0].length, FIRST.length + 7);
  assert.equal((await c.update({ id: id(1), text: FIRST + '\n\nGM: x\n\nClaude: y' })).added, 1);
  await assert.rejects(c.update({ id: id(2), text: FIRST }), (e) => e.status === 404);
  await assert.rejects(c.update({ id: id(9), text: FIRST }), (e) => e.status === 404);
});

test('a lot of new text goes in by its end, with the file for the rest', async (t) => {
  const { c, calls, file } = await chats(t);
  const long = 'GM: START' + 'x'.repeat(300_000);
  const { id: made } = await c.create({ name: 'Dana', text: long });
  assert.deepEqual((await c.chats()).map((x) => [x.id, x.start.length, x.length]), [[made, 2000, long.length]]);
  await c.update({ id: made, text: long + '\n\nClaude: NEWSTART' + 'y'.repeat(200_000) + 'END' });
  assert.ok(calls[1].input.length < 110_000 && calls[1].input.includes('END') && !calls[1].input.includes('NEWSTART'));
  assert.match(calls[1].input, /chats\/Dana\.md/);
  assert.equal((await fs.readFile(file('Dana.md'), 'utf8')).length, long.length + 2 + 8 + 8 + 200_000 + 3 + 1);
});

test('history says when it last changed, and is not read again while it has not', async (t) => {
  const { campaign, save, conversations } = await setup(t);
  const lines = [user(campaign, 'q1'), claude(campaign, 'a1')];
  await save(campaign, 1, lines, 1000);
  const first = await conversations.history(id(1), null);
  assert.equal(first.at, 1_000_000);
  assert.equal(first.turns.length, 1);
  assert.deepEqual(await conversations.history(id(1), first.at), { at: first.at, unchanged: true });
  await save(campaign, 1, [...lines, user(campaign, 'q2'), claude(campaign, 'a2')], 2000);
  assert.equal((await conversations.history(id(1), first.at)).turns.length, 2);
  // Never for a conversation outside the chosen folders.
  const other = path.join(path.dirname(campaign), 'Kingmaker-other');
  await save(other, 2, [user(other, 'secret')], 1000);
  assert.equal(await conversations.history(id(2), 1_000_000), null);
});
