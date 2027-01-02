import { createHash, timingSafeEqual } from 'node:crypto';
import Fastify from 'fastify';

// A connector for Claude's apps (MCP over HTTP): "send this on Squire" in any Claude chat puts the message in one of
// the GM's Squire conversations and brings Squire's answer back. It has its own port and key, so only this can be
// made public, never the rest of the bot. Messages and answers are never logged.

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MIN_KEY = 32;
const BODY_LIMIT = 1_048_576;
/** Claude gives up on a tool after 240 s; before that it is told to ask again. */
const WAIT_MS = 200_000;
/** How long an answer nobody fetched is kept. */
const KEEP_MS = 30 * 60_000;

const INSTRUCTIONS = [
  "Squire is the user's game master assistant. Its conversations are about their tabletop campaign.",
  'When the user asks to send something on Squire, use squire_send and show its answer word for word as your reply.',
  'If they ask to keep talking to Squire, send each of their next messages the same way until they say to stop.',
].join(' ');

const TOOLS = [
  {
    name: 'squire_conversations',
    title: 'List Squire conversations',
    description: "Lists the names of the user's Squire conversations, newest first. Use it when you don't know which one they mean.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'squire_send',
    title: 'Send a message on Squire',
    description: [
      "Sends the user's message to one of their Squire conversations and returns Squire's answer. Both are saved in that conversation.",
      "Send the user's own words, complete and unchanged; don't answer, translate or improve them yourself.",
      "Then show Squire's answer word for word as your whole reply: all of it, in its language and formatting, without an introduction, summary or comment.",
      'It can take a few minutes. Send each message once.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        conversation: { type: 'string', description: "The conversation's name, or a part of it that fits only one" },
        message: { type: 'string', description: "The user's message, word for word" },
      },
      required: ['conversation', 'message'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

const STILL_WRITING = 'Squire is still writing. Call squire_send again with exactly the same conversation and message to get the answer. The message will not be sent twice.';
const NOT_SAVED = '(Note from Squire, tell the user: this message and answer were not saved, because the conversation is open in Claude Code or busy. Close it there to save again.)';

/** Settings from the bot's .env, or null when the connector is off. */
export function connectorConfig(env) {
  const key = String(env.CONNECTOR_KEY ?? '').trim();
  if (!key) return null;
  if (key.length < MIN_KEY) throw new Error(`CONNECTOR_KEY must be at least ${MIN_KEY} characters`);
  return { key, port: Number(env.CONNECTOR_PORT) || 8788 };
}

const digest = (s) => createHash('sha256').update(s).digest();
const say = (...texts) => ({ content: texts.map((text) => ({ type: 'text', text })) });
const refuse = (text) => ({ ...say(text), isError: true });

/** world() gives the campaign whose table talk goes along, or ''. Not listening; the caller calls .listen(). */
export function createConnector({ assistant, key, world = () => '', waitMs = WAIT_MS, log = console }) {
  const expected = digest(key);
  const allowed = (req) => {
    const given = String(req.headers.authorization || req.headers['x-api-key'] || '').replace(/^Bearer /i, '');
    return timingSafeEqual(digest(given), expected);
  };

  /** Messages being answered, and answers not fetched yet: a repeated call gets the answer, not a second one. */
  const pending = new Map();

  async function find(name) {
    const { conversations } = await assistant.conversations();
    const wanted = String(name ?? '').trim().toLowerCase();
    const titled = conversations.filter((c) => c.title.toLowerCase() === wanted);
    const partly = wanted ? conversations.filter((c) => c.title.toLowerCase().includes(wanted)) : [];
    const hit = conversations.find((c) => c.id === wanted) ?? titled[0] ?? (partly.length === 1 ? partly[0] : null);
    return { hit, names: conversations.map((c) => c.title).join('\n') };
  }

  async function answer(conversation, question) {
    try {
      let text = '';
      let saved = true;
      const onPrompt = (tokens, by) => { saved = by?.saved !== false; };
      for await (const piece of assistant.ask({ world: world(), question, depth: 'deep', conversation, onPrompt })) text += piece;
      if (!text.trim()) return refuse('Squire gave no answer. Try again.');
      return saved ? say(text) : say(text, NOT_SAVED);
    } catch (err) {
      log.warn(`[squire] connector: ${err?.name === 'AssistantError' ? err.message : 'an answer failed'}`);
      return refuse(err?.name === 'AssistantError' ? err.message : 'Squire could not answer. Try again.');
    }
  }

  async function send({ conversation, message }, onDelivered) {
    const { hit, names } = await find(conversation);
    if (!hit) return refuse(`Which conversation? Ask the user if it isn't clear. These are there:\n${names || '(none)'}`);
    const question = typeof message === 'string' ? message.trim() : '';
    if (!question) return refuse('The message is empty.');
    const id = `${hit.id}\n${question}`;
    let entry = pending.get(id);
    if (!entry) {
      entry = { result: answer(hit.id, question) };
      pending.set(id, entry);
      entry.result.then(() => setTimeout(() => { if (pending.get(id) === entry) pending.delete(id); }, KEEP_MS).unref());
    }
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs, null); });
    const result = await Promise.race([entry.result, late]);
    clearTimeout(timer);
    if (!result) return say(STILL_WRITING);
    onDelivered(() => { if (pending.get(id) === entry) pending.delete(id); });
    return result;
  }

  async function handle({ method, params }, onDelivered) {
    if (method === 'initialize') {
      const protocolVersion = VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0];
      return { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'squire', title: 'Squire', version: '1.0.0' }, instructions: INSTRUCTIONS };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: TOOLS };
    if (method === 'tools/call') {
      if (params?.name === 'squire_conversations') return say((await find('')).names || 'There are no Squire conversations yet.');
      if (params?.name === 'squire_send') return send(params.arguments ?? {}, onDelivered);
      throw Object.assign(new Error('Unknown tool'), { code: -32602 });
    }
    throw Object.assign(new Error('Unknown method'), { code: -32601 });
  }

  const app = Fastify({ logger: false, bodyLimit: BODY_LIMIT });
  app.addHook('onRequest', async (req, reply) => {
    // Claude calls from its servers; a page in a browser always names itself.
    const { origin } = req.headers;
    if (origin && !/^https:\/\/claude\.(ai|com)$/.test(origin)) return reply.code(403).send();
    if (!allowed(req)) return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'unauthorized' });
  });
  // Every answer is one plain reply, so there is no stream to open and no session to close.
  app.route({ method: ['GET', 'DELETE'], url: '/mcp', handler: (req, reply) => reply.code(405).header('allow', 'POST').send() });
  app.post('/mcp', async (req, reply) => {
    const body = req.body;
    if (!body || Array.isArray(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
      return reply.code(400).send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
    }
    if (body.id === undefined || body.id === null) return reply.code(202).send();
    try {
      // Only forgotten once it really went out: a dropped connection can ask again.
      const result = await handle(body, (done) => reply.raw.once('finish', done));
      return { jsonrpc: '2.0', id: body.id, result };
    } catch (err) {
      if (!err?.code) log.warn('[squire] connector: a request failed');
      return { jsonrpc: '2.0', id: body.id, error: { code: err?.code ?? -32603, message: err?.code ? err.message : 'Internal error' } };
    }
  });
  return app;
}