import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import Fastify from 'fastify';
import { CARD, CARD_MIME, CARD_URI, TITLE_MARK, listText } from './connector-card.js';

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
  'When the user asks to send something on Squire, use squire_send and show its answer word for word as your reply, unless the tool says a card already shows it.',
  'If they ask to keep talking to Squire, send each of their next messages the same way until they say to stop.',
  "Squire remembers the conversation used last. When they don't name one, leave it out instead of asking.",
].join(' ');

// Both names of the key: some of Claude's apps may still look for the older one.
const SHOWN_IN_CARD = { ui: { resourceUri: CARD_URI }, 'ui/resourceUri': CARD_URI };

const TOOLS = [
  {
    name: 'squire_conversations',
    title: 'List Squire conversations',
    description: "Shows the user's Squire conversations, newest first, to pick the one that messages go to. Use it when they want to see, pick or change the conversation.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: SHOWN_IN_CARD,
  },
  {
    name: 'squire_choose',
    title: 'Choose a Squire conversation',
    description: 'Sets the Squire conversation that messages go to from now on. It sends nothing.',
    inputSchema: {
      type: 'object',
      properties: { conversation: { type: 'string', description: "The conversation's name, or a part of it that fits only one" } },
      required: ['conversation'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'squire_send',
    title: 'Send a message on Squire',
    description: [
      "Sends the user's message to one of their Squire conversations and returns Squire's answer. Both are saved in that conversation.",
      "Send the user's own words, complete and unchanged; don't answer, translate or improve them yourself.",
      'Apps with cards show the answer to the user themselves, and the result then ends with "Status: shown in a card". In that case do not repeat, summarize or comment on any part of it: your whole reply is "☝️", plus, if the status says so, that it was not saved.',
      "Without that status, show Squire's answer word for word as your whole reply: all of it, in its language and formatting, without an introduction, summary or comment.",
      'It can take a few minutes. Send each message once.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        conversation: { type: 'string', description: "Only when the user names one: the conversation's name, or a part of it that fits only one. Left out, the message goes to the one used last." },
        message: { type: 'string', description: "The user's message, word for word" },
      },
      required: ['message'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    _meta: SHOWN_IN_CARD,
  },
];

/** Only there when the bot has a ComfyUI. */
const PICTURE_TOOL = {
  name: 'squire_picture',
  title: 'Make a picture with ComfyUI',
  description: "Makes a picture with the image generator on the user's own computer. Use it only when the user asks for a picture. It can take a few minutes. Ask for each picture once.",
  inputSchema: {
    type: 'object',
    properties: { description: { type: 'string', description: 'What the picture shows, in English and in detail: who and what is in it, the place, the light and the style' } },
    required: ['description'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  _meta: SHOWN_IN_CARD,
};

const UI = 'io.modelcontextprotocol/ui';
const METHODS = ['ping', 'tools/list', 'tools/call', 'resources/list', 'resources/templates/list', 'resources/read'];
const CARD_RESOURCE = { uri: CARD_URI, name: 'squire_scene', title: 'Squire', mimeType: CARD_MIME };

// The card shows nothing for these texts, so their first words have to stay the same there.
const STILL_PAINTING = 'ComfyUI is still working on the picture. Call squire_picture again with exactly the same description to get it. It will not be made twice.';
const STILL_WRITING = 'Squire is still writing. Call squire_send again with exactly the same conversation and message to get the answer. The message will not be sent twice.';
const NOT_SAVED = '(Note from Squire, tell the user: this message and answer were not saved, because the conversation is open in Claude Code or busy. Close it there to save again.)';

const LIST_SHOWN = "Status: shown in a card. The user sees these names on the screen and can tap one, so they need not be written out. The reply is one short line, in the user's language, asking them to tap one.";
const PICTURE_SHOWN = 'Status: shown in a card. The user has this picture on the screen. The reply is just "☝️".';
const NOTHING_SENT = '(Nothing was sent, because it is not clear which conversation the message is for. Ask the user to pick one. Once they have, call squire_send again with the same message.)';

const cardShowsIt = (saved, title) => [
  'Status: shown in a card. The user has this whole answer on the screen, so, as the description of squire_send says, do not repeat it.',
  saved ? 'The reply is just "☝️".' : 'The reply is "☝️" and, in the user\'s language, that the message and answer were not saved and why.',
  "Only if the user later says they can't see the answer, write it out word for word.",
].join(' ') + TITLE_MARK + title;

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

const NO_CHOICE = { get: () => null, set: async () => {} };

/**
 * world() gives the campaign whose table talk goes along, or ''; foundry(question) what the bot knows from Foundry;
 * choice remembers the conversation; painter makes pictures, if there is one.
 * Not listening; the caller calls .listen().
 */
export function createConnector({ assistant, key, world = () => '', foundry = () => undefined, choice = NO_CHOICE, painter = null, waitMs = WAIT_MS, log = console }) {
  const expected = digest(key);
  const allowed = (req) => {
    const given = String(req.headers.authorization || req.headers['x-api-key'] || '').replace(/^Bearer /i, '');
    return timingSafeEqual(digest(given), expected);
  };

  /** Messages being answered, and answers not fetched yet: a repeated call gets the answer, not a second one. */
  const pending = new Map();

  /** The conversation of a name; without a name, the one used last. Never a guess. */
  async function find(name) {
    const { conversations } = await assistant.conversations();
    const wanted = String(name ?? '').trim().toLowerCase();
    if (!wanted) return { hit: conversations.find((c) => c.id === choice.get()) ?? null, conversations };
    const titled = conversations.filter((c) => c.title.toLowerCase() === wanted);
    const partly = conversations.filter((c) => c.title.toLowerCase().includes(wanted));
    const hit = conversations.find((c) => c.id === wanted) ?? titled[0] ?? (partly.length === 1 ? partly[0] : null);
    return { hit, conversations };
  }

  async function remember(id) {
    try {
      await choice.set(id);
    } catch {
      log.warn('[squire] connector: the chosen conversation could not be saved');
    }
  }

  const listed = (conversations) => listText(conversations.map((c) => ({ title: c.title, current: c.id === choice.get() })));

  async function list({ cards }) {
    const { conversations } = await find('');
    if (!conversations.length) return say('There are no Squire conversations yet.');
    return say(listed(conversations), ...(cards ? [LIST_SHOWN] : []));
  }

  async function choose({ conversation }) {
    const { hit } = conversation ? await find(conversation) : {};
    if (!hit) return refuse('There is no one conversation with that name. squire_conversations shows them.');
    await remember(hit.id);
    return say(`Messages for Squire now go to "${hit.title}".`);
  }

  async function fromFoundry(question) {
    try {
      return (await foundry(question)) ?? undefined;
    } catch {
      log.warn('[squire] connector: answering without what Foundry sent, because it could not be read');
      return undefined;
    }
  }

  async function answer(conversation, question) {
    try {
      let text = '';
      let saved = true;
      const onPrompt = (tokens, by) => { saved = by?.saved !== false; };
      const context = await fromFoundry(question);
      for await (const piece of assistant.ask({ world: world(), question, depth: 'deep', conversation, context, onPrompt })) text += piece;
      if (!text.trim()) return refuse('Squire gave no answer. Try again.');
      return saved ? say(text) : say(text, NOT_SAVED);
    } catch (err) {
      log.warn(`[squire] connector: ${err?.name === 'AssistantError' ? err.message : 'an answer failed'}`);
      return refuse(err?.name === 'AssistantError' ? err.message : 'Squire could not answer. Try again.');
    }
  }

  async function paint(description) {
    try {
      const { data, mimeType } = await painter.paint(description);
      return { content: [{ type: 'image', data, mimeType }] };
    } catch (err) {
      log.warn(`[squire] connector: ${err?.name === 'AssistantError' ? err.message : 'a picture failed'}`);
      return refuse(err?.name === 'AssistantError' ? err.message : 'The picture could not be made. Try again.');
    }
  }

  /** The result of make(), or null when it takes too long; asking again with the same id then gets that same one. */
  async function inTime(id, make, onDelivered) {
    let entry = pending.get(id);
    if (!entry) {
      entry = { result: make() };
      pending.set(id, entry);
      entry.result.then(() => setTimeout(() => { if (pending.get(id) === entry) pending.delete(id); }, KEEP_MS).unref());
    }
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, waitMs, null); });
    const result = await Promise.race([entry.result, late]);
    clearTimeout(timer);
    if (result) onDelivered(() => { if (pending.get(id) === entry) pending.delete(id); });
    return result;
  }

  const withNote = (result, note) => ({ content: [...result.content, ...say(note).content] });

  async function send({ conversation, message }, { cards, onDelivered }) {
    const question = typeof message === 'string' ? message.trim() : '';
    if (!question) return refuse('The message is empty.');
    const { hit, conversations } = await find(conversation);
    if (!hit) return conversations.length ? say(listed(conversations), NOTHING_SENT, ...(cards ? [LIST_SHOWN] : [])) : refuse('There are no Squire conversations yet.');
    await remember(hit.id);
    const result = await inTime(`${hit.id}\n${question}`, () => answer(hit.id, question), onDelivered);
    if (!result) return say(STILL_WRITING);
    return cards && !result.isError ? withNote(result, cardShowsIt(result.content.length === 1, hit.title)) : result;
  }

  async function picture({ description }, { cards, onDelivered }) {
    const wanted = typeof description === 'string' ? description.trim() : '';
    if (!wanted) return refuse('Describe the picture.');
    const result = await inTime(`picture\n${wanted}`, () => paint(wanted), onDelivered);
    if (!result) return say(STILL_PAINTING);
    return cards && !result.isError ? withNote(result, PICTURE_SHOWN) : result;
  }

  /** What kind of request it was, never what was in it: shows whether an app knows about the card and fetched it. */
  function note({ method, params }) {
    const kind = method === 'initialize'
      ? `initialize (${params?.capabilities?.extensions?.[UI] ? 'shows cards' : 'no cards'})`
      : METHODS.includes(method) ? method : 'unknown request';
    log.log(`[squire] connector: ${kind}`);
  }

  async function handle({ method, params }, call) {
    if (method === 'initialize') {
      const protocolVersion = VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0];
      return { protocolVersion, capabilities: { tools: {}, resources: {}, extensions: { [UI]: {} } }, serverInfo: { name: 'squire', title: 'Squire', version: '1.0.0' }, instructions: INSTRUCTIONS };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list') return { tools: painter ? [...TOOLS, PICTURE_TOOL] : TOOLS };
    if (method === 'resources/list') return { resources: [CARD_RESOURCE] };
    if (method === 'resources/templates/list') return { resourceTemplates: [] };
    if (method === 'resources/read') {
      if (params?.uri !== CARD_URI) throw Object.assign(new Error('Resource not found'), { code: -32002 });
      return { contents: [{ uri: CARD_URI, mimeType: CARD_MIME, text: CARD, _meta: { ui: { permissions: { clipboardWrite: {} }, prefersBorder: true } } }] };
    }
    if (method === 'tools/call') {
      const args = params?.arguments ?? {};
      if (params?.name === 'squire_conversations') return list(call);
      if (params?.name === 'squire_choose') return choose(args);
      if (params?.name === 'squire_send') return send(args, call);
      if (params?.name === 'squire_picture' && painter) return picture(args, call);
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
    note(body);
    // Only the first request says whether the app shows cards. The session id brings that back with each later one.
    if (body.method === 'initialize') reply.header('mcp-session-id', `${body.params?.capabilities?.extensions?.[UI] ? 'cards' : 'text'}-${randomUUID()}`);
    const cards = String(req.headers['mcp-session-id'] ?? '').startsWith('cards-');
    try {
      // Only forgotten once it really went out: a dropped connection can ask again.
      const result = await handle(body, { cards, onDelivered: (done) => reply.raw.once('finish', done) });
      return { jsonrpc: '2.0', id: body.id, result };
    } catch (err) {
      if (!err?.code) log.warn('[squire] connector: a request failed');
      return { jsonrpc: '2.0', id: body.id, error: { code: err?.code ?? -32603, message: err?.code ? err.message : 'Internal error' } };
    }
  });
  return app;
}