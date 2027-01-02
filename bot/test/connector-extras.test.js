import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { createConnector } from '../src/connector.js';
import { listOf, titleOf } from '../src/connector-card.js';
import { openChoice } from '../src/connector-choice.js';
import { foundryContext } from '../src/connector-foundry.js';
import { comfyConfig, createPainter } from '../src/comfy.js';

const KEY = 'k'.repeat(40);
const CONVERSATIONS = [{ id: 'id-dana', title: 'Dana roleplay' }, { id: 'id-dan', title: 'Dan' }, { id: 'id-plots', title: 'Dana plots' }];

function setup(options = {}) {
  const asked = [];
  let chosen = null;
  const choice = { get: () => chosen, set: async (id) => { chosen = id; } };
  const assistant = {
    conversations: async () => ({ conversations: CONVERSATIONS }),
    async* ask(a) { asked.push(a); a.onPrompt?.(1, { saved: true }); yield 'The rain stops.'; },
  };
  const app = createConnector({ assistant, key: KEY, choice, log: { log() {}, warn() {} }, ...options });
  const rpc = async (method, params, session = 'cards-1') => (await app.inject({ method: 'POST', url: '/mcp', headers: { 'x-api-key': KEY, 'mcp-session-id': session }, payload: { jsonrpc: '2.0', id: 1, method, params } })).json();
  const call = async (name, args = {}, session) => (await rpc('tools/call', { name, arguments: args }, session)).result;
  return { rpc, call, asked, chosen: () => chosen };
}

test('the last conversation is used when none is named; a named one wins and is remembered', async () => {
  const { call, asked, chosen } = setup();
  await call('squire_send', { conversation: 'Dan', message: 'a' });
  await call('squire_send', { message: 'b' });
  await call('squire_send', { conversation: 'plots', message: 'c' });
  await call('squire_send', { message: 'd' });
  assert.deepEqual(asked.map((a) => a.conversation), ['id-dan', 'id-dan', 'id-plots', 'id-plots']);
  assert.equal(chosen(), 'id-plots');
});

test('with no conversation to go by, nothing is sent and the card offers them all', async () => {
  const { call, asked } = setup();
  for (const args of [{ message: 'x' }, { conversation: 'dana', message: 'x' }, { conversation: 'Bo', message: 'x' }]) {
    const { content } = await call('squire_send', args);
    assert.deepEqual(listOf(content[0].text), CONVERSATIONS.map((c) => ({ title: c.title, current: false })));
    assert.match(content[1].text, /Nothing was sent/);
  }
  assert.equal(asked.length, 0);
});

test('the list marks the chosen conversation, and a tap in the card chooses one', async () => {
  const { rpc, call, asked } = setup();
  const { tools } = (await rpc('tools/list')).result;
  assert.deepEqual(tools.map((t) => t.name), ['squire_conversations', 'squire_choose', 'squire_send']);
  assert.ok(tools[0]._meta.ui.resourceUri);
  assert.ok(!(await call('squire_choose', { conversation: 'Dana plots' })).isError);
  assert.equal((await call('squire_choose', { conversation: 'nobody' })).isError, true);
  const list = listOf((await call('squire_conversations')).content[0].text);
  assert.deepEqual(list.filter((c) => c.current).map((c) => c.title), ['Dana plots']);
  const { content } = await call('squire_send', { message: 'x' });
  assert.equal(asked[0].conversation, 'id-plots');
  assert.equal(titleOf(content), 'Dana plots');
  assert.equal(listOf('The rain stops.'), null);
  assert.equal(titleOf([{ type: 'text', text: 'Hi.' }]), '');
});

test('the choice survives a restart, and a broken file is no choice', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'squire-choice-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const choice = await openChoice(dir);
  assert.equal(choice.get(), null);
  await choice.set('id-dan');
  assert.equal((await openChoice(dir)).get(), 'id-dan');
  await fs.writeFile(path.join(dir, 'connector.json'), '{oops');
  assert.equal((await openChoice(dir)).get(), null);
});

const SNAPSHOT = {
  worldId: 'w', worldTitle: 'Made up', system: 'pf2e', syncedAt: '2027-01-02T10:00:00.000Z',
  actors: [{ name: 'Uri', ac: 21, heroPoints: { value: 1, max: 3 }, sheet: 'HP 12/40\nItems: Rope' }, { name: 'Noa', ac: 18 }],
};
const SCENE = { name: 'Old mill', syncedAt: '2027-01-02T10:00:00.000Z', tokens: [{ name: '?', gmName: 'Ogre' }, { name: 'Uri' }, { name: '?', gmName: null }] };
const ENTRIES = [
  { name: 'Force Barrage', type: 'spell', text: 'Darts of force.' },
  { name: 'Force', text: 'no' },
  { name: 'Grab an Edge', text: 'You try to grab.' },
  { name: 'Door', text: 'no' },
];

test('a question from Claude brings the characters, the scene and the rules it names', () => {
  const { world, sections } = foundryContext({ snapshot: SNAPSHOT, scene: SCENE, entries: ENTRIES, question: 'אורי מטיל force barrage ליד הדלת' });
  assert.deepEqual(world, { title: 'Made up', system: 'pf2e' });
  const text = (title) => sections.find((s) => s.title.startsWith(title))?.text;
  assert.match(text('Player characters'), /Uri[\s\S]*AC 21[\s\S]*HP 12\/40[\s\S]*Noa/);
  assert.match(text('Scene'), /Old mill[\s\S]*Ogre, Uri$/);
  assert.match(text('Rules'), /^Force Barrage \(spell\)\nDarts of force\.$/);
  assert.match(sections[0].title, /2027-01-02 10:00/);
  assert.equal(foundryContext({ snapshot: SNAPSHOT, question: 'hi' }).sections.length, 1);
  assert.equal(foundryContext({ snapshot: null, question: 'hi' }), undefined);
});

test('the connector sends that along, and answers without it when it fails', async () => {
  const context = { sections: [{ title: 'Scene', text: 'mill' }] };
  const good = setup({ foundry: (q) => (q === 'x' ? context : null) });
  await good.call('squire_send', { conversation: 'Dan', message: 'x' });
  assert.equal(good.asked[0].context, context);
  const bad = setup({ foundry: () => { throw new Error('no'); } });
  assert.equal((await bad.call('squire_send', { conversation: 'Dan', message: 'x' })).content[0].text, 'The rain stops.');
});

/** A made-up ComfyUI: takes one workflow and has its picture ready at the second look. */
async function comfy(t, { fail = false } = {}) {
  const canvas = createCanvas(1024, 1024);
  const g = canvas.getContext('2d');
  for (let i = 0; i < 20_000; i++) { g.fillStyle = `hsl(${(i * 47) % 360} 70% 50%)`; g.fillRect((i * 89) % 1024, (i * 53) % 1024, 9, 9); }
  const png = canvas.toBuffer('image/png');
  const seen = { workflows: [], looks: 0 };
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const json = (v, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (req.url === '/prompt') { seen.workflows.push(JSON.parse(body).prompt); return json({ prompt_id: 'p1' }); }
    if (req.url === '/history/p1') {
      if (++seen.looks < 2) return json({});
      return json({ p1: fail ? { status: { status_str: 'error' }, outputs: {} } : { status: { status_str: 'success' }, outputs: { 9: { images: [{ filename: 'a b.png', subfolder: '', type: 'output' }] } } } });
    }
    if (req.url.startsWith('/view?') && new URL(req.url, 'http://x').searchParams.get('filename') === 'a b.png') { res.writeHead(200); return res.end(png); }
    return json({}, 404);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

const WORKFLOW = JSON.stringify({ 1: { class_type: 'T', inputs: { text: 'art: %prompt%' } }, 2: { class_type: 'K', inputs: { seed: '%seed%' } } });

test('a picture is made with the GM\'s own workflow and comes back small enough for the card', async (t) => {
  const { url, seen } = await comfy(t);
  const painter = createPainter({ url, workflow: WORKFLOW, pollMs: 5 });
  const { data, mimeType } = await painter.paint('a "quoted"\nmill');
  assert.equal(seen.workflows[0][1].inputs.text, 'art: a "quoted"\nmill');
  assert.ok(Number.isInteger(seen.workflows[0][2].inputs.seed));
  assert.equal(mimeType, 'image/jpeg');
  assert.ok(data.length < 130_000, String(data.length));
  assert.deepEqual([...Buffer.from(data, 'base64').subarray(0, 2)], [0xff, 0xd8]);
});

test('picture problems are told in plain words', async (t) => {
  const { url } = await comfy(t, { fail: true });
  await assert.rejects(createPainter({ url, workflow: WORKFLOW, pollMs: 5 }).paint('x'), /ComfyUI could not make/);
  await assert.rejects(createPainter({ url: 'http://127.0.0.1:1', workflow: WORKFLOW, pollMs: 5 }).paint('x'), /isn't running/);
  assert.throws(() => createPainter({ url, workflow: '{"1":{}}' }), /%prompt%/);
  assert.throws(() => createPainter({ url, workflow: 'x%prompt%' }), /workflow/i);
  assert.equal(comfyConfig({}), null);
  assert.throws(() => comfyConfig({ COMFY_URL: 'http://127.0.0.1:8188' }), /COMFY_WORKFLOW/);
  assert.deepEqual(comfyConfig({ COMFY_URL: 'http://127.0.0.1:8188/', COMFY_WORKFLOW: 'w.json' }), { url: 'http://127.0.0.1:8188', file: 'w.json' });
});

test('the picture tool is there only with ComfyUI set up, and a slow picture is fetched, not made twice', async () => {
  assert.equal((await setup().rpc('tools/call', { name: 'squire_picture', arguments: { description: 'x' } })).error.code, -32602);
  let done;
  const painted = [];
  const painter = { paint: (d) => { painted.push(d); return new Promise((r) => { done = r; }); } };
  const { rpc, call } = setup({ painter, waitMs: 20 });
  assert.ok((await rpc('tools/list')).result.tools.some((tool) => tool.name === 'squire_picture'));
  assert.match((await call('squire_picture', { description: 'a mill' })).content[0].text, /still/i);
  done({ data: 'QUJD', mimeType: 'image/jpeg' });
  await new Promise((r) => setTimeout(r, 5));
  const { content } = await call('squire_picture', { description: 'a mill' });
  assert.deepEqual(content[0], { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' });
  assert.deepEqual(painted, ['a mill']);
  assert.equal((await call('squire_picture', { description: ' ' })).isError, true);
});
