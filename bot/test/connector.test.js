import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createConnector, connectorConfig } from '../src/connector.js';

const KEY = 'k'.repeat(40);
const CONVERSATIONS = [{ id: 'id-dana', title: 'Dana roleplay', at: 3 }, { id: 'id-dan', title: 'Dan', at: 2 }, { id: 'id-dana-2', title: 'Dana plots', at: 1 }];

function setup({ ask, waitMs } = {}) {
  const asked = [];
  const warnings = [];
  const notes = [];
  const assistant = {
    conversations: async () => ({ configured: true, conversations: CONVERSATIONS }),
    async* ask(a) {
      asked.push(a);
      a.onPrompt?.(10, { model: 'opus', saved: true });
      if (ask) yield* ask(a);
      else { yield 'The rain '; yield 'stops.'; }
    },
  };
  const app = createConnector({ assistant, key: KEY, world: () => 'kingmaker', waitMs, log: { warn: (m) => warnings.push(m), log: (m) => notes.push(m) } });
  const post = (payload, headers = {}) => app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${KEY}`, ...headers }, payload });
  const rpc = async (method, params, headers) => (await post({ jsonrpc: '2.0', id: 1, method, params }, headers)).json();
  const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
  return { app, post, rpc, call, asked, warnings, notes };
}

test('nothing works without the key', async () => {
  const { app, post, asked } = setup();
  const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'squire_send', arguments: { conversation: 'Dan', message: 'x' } } };
  for (const authorization of ['', 'Bearer ', `Bearer ${'x'.repeat(40)}`, `Bearer ${KEY}x`]) {
    const res = await post(body, { authorization });
    assert.equal(res.statusCode, 401);
    assert.ok(!res.body.includes('Dana'));
  }
  assert.equal((await post(body, { authorization: '', 'x-api-key': KEY })).statusCode, 200);
  // Claude's form may or may not add "Bearer" itself.
  assert.equal((await post({ ...body, method: 'ping' }, { authorization: KEY })).statusCode, 200);
  // A web page in somebody's browser is not Claude.
  assert.equal((await post(body, { origin: 'https://evil.example' })).statusCode, 403);
  assert.equal((await app.inject({ method: 'GET', url: '/mcp', headers: { authorization: `Bearer ${KEY}` } })).statusCode, 405);
  assert.equal((await app.inject({ method: 'GET', url: '/api/health' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'GET', url: '/api/health', headers: { authorization: `Bearer ${KEY}` } })).statusCode, 404);
  assert.equal(asked.length, 1);
});

test('speaks the protocol: start, notifications, ping, tools, unknown methods', async () => {
  const { post, rpc } = setup();
  const start = (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'c', version: '1' } })).result;
  assert.equal(start.protocolVersion, '2025-06-18');
  assert.equal(start.serverInfo.name, 'squire');
  assert.deepEqual(start.capabilities, { tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/ui': {} } });
  assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25');
  const note = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(note.statusCode, 202);
  assert.equal(note.body, '');
  assert.deepEqual((await rpc('ping')).result, {});
  const { tools } = (await rpc('tools/list')).result;
  assert.deepEqual(tools.map((t) => t.name), ['squire_conversations', 'squire_choose', 'squire_send']);
  assert.deepEqual(tools[2].inputSchema.required, ['message']);
  assert.match(tools[2].description, /word for word/);
  assert.equal((await rpc('nope')).error.code, -32601);
  assert.equal((await rpc('tools/call', { name: 'nope' })).error.code, -32602);
  assert.equal((await post([])).json().error.code, -32600);
});

test('an answer comes with a card that can copy the scene', async () => {
  const { rpc, post } = setup();
  const { tools } = (await rpc('tools/list')).result;
  const uri = tools[2]._meta.ui.resourceUri;
  // The older name of the same key, which Claude's own example still sends.
  assert.equal(tools[2]._meta['ui/resourceUri'], uri);
  assert.equal(tools[1]._meta, undefined);
  const { resources } = (await rpc('resources/list')).result;
  assert.deepEqual(resources.map((r) => [r.uri, r.mimeType]), [[uri, 'text/html;profile=mcp-app']]);
  const { contents } = (await rpc('resources/read', { uri })).result;
  assert.equal(contents.length, 1);
  assert.equal(contents[0].uri, uri);
  assert.equal(contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.match(contents[0].text, /^<!doctype html>/i);
  assert.deepEqual(contents[0]._meta.ui.permissions, { clipboardWrite: {} });
  assert.deepEqual((await rpc('resources/templates/list')).result, { resourceTemplates: [] });
  assert.equal((await rpc('resources/read', { uri: 'file:///etc/passwd' })).error.code, -32002);
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri } }, { authorization: 'x' })).statusCode, 401);
});

test('an app that shows the card is told not to repeat the answer; any other still gets it to show', async () => {
  const { post, asked } = setup();
  const start = (extensions) => post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { capabilities: { extensions } } });
  const send = async (session) => (await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'squire_send', arguments: { conversation: 'Dan', message: 'x' } } }, session ? { 'mcp-session-id': session } : {})).json().result.content.map((c) => c.text);
  const cards = (await start({ 'io.modelcontextprotocol/ui': {} })).headers['mcp-session-id'];
  const plain = (await start({})).headers['mcp-session-id'];
  const [answer, hint] = await send(cards);
  assert.equal(answer, 'The rain stops.');
  assert.match(hint, /card[\s\S]*not repeat/i);
  assert.doesNotMatch(hint, /not saved/);
  assert.notEqual(cards, (await start({ 'io.modelcontextprotocol/ui': {} })).headers['mcp-session-id']);
  for (const session of [plain, undefined, 'made-up']) assert.deepEqual(await send(session), ['The rain stops.']);
  assert.equal(asked.length, 4);
});

test('a message goes to the chosen conversation as it is, and its answer comes back whole', async () => {
  const { call, asked } = setup();
  const r = await call('squire_send', { conversation: 'dana ROLEPLAY', message: '  I open the door.\n' });
  assert.deepEqual(r, { content: [{ type: 'text', text: 'The rain stops.' }] });
  const { world, question, depth, conversation } = asked[0];
  assert.deepEqual({ world, question, depth, conversation }, { world: 'kingmaker', question: 'I open the door.', depth: 'deep', conversation: 'id-dana' });
});

test('finds a conversation by id, name or part of one; an unclear name is asked about, never guessed', async () => {
  const { call, asked } = setup();
  for (const conversation of ['id-dana-2', 'Dan', 'plots']) assert.ok(!(await call('squire_send', { conversation, message: 'x' })).isError);
  assert.deepEqual(asked.map((a) => a.conversation), ['id-dana-2', 'id-dan', 'id-dana-2']);
  for (const conversation of ['dana', 'Bo', '', undefined]) {
    const r = await call('squire_send', { conversation, message: 'x' });
    assert.match(r.content[0].text, /Dana roleplay[\s\S]*Dana plots/);
    assert.match(r.content[1].text, /Nothing was sent/);
  }
  assert.equal((await call('squire_send', { conversation: 'Dan', message: ' ' })).isError, true);
  assert.equal(asked.length, 3);
  assert.match((await call('squire_conversations', {})).content[0].text, /Dana roleplay[\s\S]*Dan\n[\s\S]*Dana plots/);
});

test('a slow answer is fetched with the same message, without sending it twice', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { call, asked } = setup({ waitMs: 20, ask: async function* () { await gate; yield 'Done.'; } });
  const send = () => call('squire_send', { conversation: 'Dan', message: 'continue' });
  assert.match((await send()).content[0].text, /still writing[\s\S]*same/i);
  assert.match((await send()).content[0].text, /still writing/i);
  release();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await send()).content[0].text, 'Done.');
  assert.equal(asked.length, 1);
  // Delivered: the same words again are a new message.
  assert.equal((await send()).content[0].text, 'Done.');
  assert.equal(asked.length, 2);
});

test('says so when an answer was not saved, and when Squire fails; nothing of the chat is logged', async () => {
  const unsaved = setup({ ask: async function* (a) { a.onPrompt(1, { saved: false }); yield 'Hi.'; } });
  const r = await unsaved.call('squire_send', { conversation: 'Dan', message: 'x' });
  assert.equal(r.content[0].text, 'Hi.');
  assert.match(r.content[1].text, /not saved/);
  const inCard = (await unsaved.post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'squire_send', arguments: { conversation: 'Dan', message: 'y' } } }, { 'mcp-session-id': 'cards-1' })).json().result.content;
  assert.match(inCard[2].text, /card[\s\S]*not saved/);
  const failing = setup({ ask: async function* () { throw Object.assign(new Error('Claude Code is not signed in.'), { name: 'AssistantError', status: 503 }); } });
  const f = await failing.call('squire_send', { conversation: 'Dan', message: 'SECRET PLOT' });
  assert.equal(f.isError, true);
  assert.match(f.content[0].text, /not signed in/);
  const broken = setup({ ask: async function* () { throw new Error('C:\\Users\\someone\\x'); } });
  const b = await broken.call('squire_send', { conversation: 'Dan', message: 'SECRET PLOT' });
  assert.doesNotMatch(b.content[0].text, /someone/);
  assert.ok(![...failing.warnings, ...broken.warnings].join().includes('SECRET'));
  // A failed message can be sent again.
  await failing.call('squire_send', { conversation: 'Dan', message: 'SECRET PLOT' });
  assert.equal(failing.asked.length, 2);
});

test('the log tells what Claude asked for, and nothing of what was said', async () => {
  const { rpc, call, notes, warnings } = setup();
  await rpc('initialize', { clientInfo: { name: 'claude\nfake line' }, capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [] } } } });
  await rpc('initialize', {});
  await rpc('tools/list');
  await call('squire_send', { conversation: 'Dan', message: 'SECRET PLOT' });
  await rpc('SECRET METHOD');
  assert.deepEqual(notes.map((n) => n.replace('[squire] connector: ', '')), ['initialize (shows cards)', 'initialize (no cards)', 'tools/list', 'tools/call', 'unknown request']);
  assert.ok(![...notes, ...warnings].join().includes('SECRET'));
});

test('it is off unless a long key is set', () => {
  assert.equal(connectorConfig({}), null);
  assert.throws(() => connectorConfig({ CONNECTOR_KEY: 'short' }), /32/);
  assert.deepEqual(connectorConfig({ CONNECTOR_KEY: ` ${KEY} ` }), { key: KEY, port: 8788 });
  assert.equal(connectorConfig({ CONNECTOR_KEY: KEY, CONNECTOR_PORT: '9000' }).port, 9000);
});