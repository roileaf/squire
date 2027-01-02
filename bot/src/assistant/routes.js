import { AssistantError } from './llm.js';

const BODY_LIMIT = 1_048_576;
const MAX_WORLD = 200;
const MAX_SHORT = 200;
const MAX_CHAT_NAME = 80;
const MAX_CHAT = 3_000_000;
const MAX_NAME = 60;
const MAX_VOCAB = 200;

// A language name goes straight into the prompt, so only a short plain name passes ("Hebrew", "Brazilian Portuguese").
const LANGUAGE = /^[A-Za-z][A-Za-z -]{1,29}$/;

const text = (v, max) => (typeof v === 'string' && v.trim() && v.length <= max ? v : null);

const MAX_SPELLINGS = 50;
// A spelling replaces a speaker label ("Name: text"), so no line breaks or colons.
const spellingText = (v) => (typeof v === 'string' && v.trim() && v.length <= MAX_NAME && !/[\r\n:]/.test(v) ? v.trim() : null);

/** The GM's name spellings ({ "DANA": "דנה" }), cleaned; anything else gives {}. */
function spellings(v) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [key, value] of Object.entries(v).slice(0, MAX_SPELLINGS)) {
    const k = spellingText(key);
    const s = spellingText(value);
    if (k && s) out[k] = s;
  }
  return out;
}

const MAX_TURNS = 6;
const MAX_TURN_TEXT = 6000;

/** The conversation so far ([{ question, answer }]): the latest whole turns, capped; anything else gives []. */
function turns(v) {
  if (!Array.isArray(v)) return [];
  return v
    .slice(-MAX_TURNS)
    .filter((t) => typeof t?.question === 'string' && typeof t.answer === 'string' && t.answer.trim())
    .map((t) => ({ question: t.question.slice(0, MAX_TURN_TEXT), answer: t.answer.slice(0, MAX_TURN_TEXT) }));
}

function fail(reply, err, req) {
  if (err instanceof AssistantError) return reply.code(err.status).send({ error: err.message });
  // Message only: never log the request body (it holds transcript-derived text).
  req.log?.warn?.(`assistant: ${err?.message ?? 'error'}`);
  return reply.code(500).send({ error: 'assistant failed' });
}

/** /api/assistant/*: the Foundry module's window onto the live assistant service. */
export function registerAssistantRoutes(app, { assistant, requireAuth }) {
  const bad = (reply, msg) => reply.code(400).send({ error: msg });
  const guard = (handler) => async (req, reply) => {
    try {
      return await handler(req, reply);
    } catch (err) {
      return fail(reply, err, req);
    }
  };

  app.get('/api/assistant/channels', { preHandler: requireAuth }, guard(async () => ({ channels: await assistant.channels() })));

  app.post('/api/assistant/listen', { preHandler: requireAuth }, guard(async (req, reply) => {
    const { world, worldTitle, channel, vocabulary } = req.body ?? {};
    if (!text(world, MAX_WORLD) || !text(worldTitle, MAX_WORLD) || !text(channel, MAX_SHORT)) {
      return bad(reply, 'world, worldTitle and channel are required');
    }
    const names = Array.isArray(vocabulary)
      ? vocabulary.filter((v) => typeof v === 'string' && v.trim() && v.length <= MAX_NAME).slice(0, MAX_VOCAB)
      : [];
    return assistant.listen({ world, worldTitle, channelId: channel, vocabulary: names });
  }));

  app.post('/api/assistant/stop', { preHandler: requireAuth }, guard(async (req, reply) => {
    const world = req.body?.world;
    if (!text(world, MAX_WORLD)) return bad(reply, 'world is required');
    await assistant.stop(world);
    return { ok: true };
  }));

  app.post('/api/assistant/clear', { preHandler: requireAuth }, guard(async (req, reply) => {
    const world = req.body?.world;
    if (!text(world, MAX_WORLD)) return bad(reply, 'world is required');
    await assistant.clear(world);
    return { ok: true };
  }));

  app.get('/api/assistant/status', { preHandler: requireAuth }, guard(async (req, reply) => {
    const world = req.query?.world;
    if (!text(world, MAX_WORLD)) return bad(reply, 'world is required');
    return assistant.status(world);
  }));

  // The transcriber: check its health now, or start/stop/restart it when the bot runs it.
  // Only the action name comes from the request; the command itself lives in the bot's .env.
  app.post('/api/assistant/stt/check', { preHandler: requireAuth }, guard(async () => assistant.sttCheck()));
  for (const action of ['start', 'stop', 'restart']) {
    app.post(`/api/assistant/stt/${action}`, { preHandler: requireAuth }, guard(async () => assistant.sttControl(action)));
  }

  // The GM's Claude Code conversations from the folders chosen in the bot's .env.
  app.get('/api/assistant/conversations', { preHandler: requireAuth }, guard(async () => assistant.conversations()));
  app.get('/api/assistant/conversations/:id', { preHandler: requireAuth }, guard(async (req) => assistant.conversationPreview(req.params.id)));
  app.get('/api/assistant/conversations/:id/history', { preHandler: requireAuth }, guard(async (req) => {
    // What the window has already, so an open window can ask often.
    const since = Number(req.query?.since);
    return assistant.conversationHistory(req.params.id, since > 0 ? since : null);
  }));

  // A chat from Claude's data export, to continue as a conversation in the campaign folder.
  app.post('/api/assistant/conversations', { preHandler: requireAuth, bodyLimit: 4 * MAX_CHAT }, guard(async (req, reply) => {
    const name = text(req.body?.name, MAX_CHAT_NAME);
    const chat = text(req.body?.text, MAX_CHAT);
    if (!name || !chat) return bad(reply, 'name and text are required');
    return assistant.importChat({ name: name.trim(), text: chat });
  }));

  // The chats already added, and the new messages of one of them from a newer export.
  app.get('/api/assistant/chats', { preHandler: requireAuth }, guard(async () => assistant.addedChats()));
  app.post('/api/assistant/chats/:id', { preHandler: requireAuth, bodyLimit: 4 * MAX_CHAT }, guard(async (req, reply) => {
    const chat = text(req.body?.text, MAX_CHAT);
    if (!chat) return bad(reply, 'text is required');
    return assistant.updateChat({ id: req.params.id, text: chat });
  }));

  app.post('/api/assistant/summary', { preHandler: requireAuth }, guard(async (req, reply) => {
    const world = req.body?.world;
    if (!text(world, MAX_WORLD)) return bad(reply, 'world is required');
    // The GM can switch the local summary model off per world; anything but false keeps it on.
    return { summary: await assistant.summary(world, { local: req.body?.local !== false, names: spellings(req.body?.names) }) };
  }));

  app.post('/api/assistant/ask', { preHandler: requireAuth, bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const { world, question, quick, target, depth, context, local, language, names, history, conversation } = req.body ?? {};
    if (!text(world, MAX_WORLD)) return bad(reply, 'world is required');
    // No length limit of its own: BODY_LIMIT covers it.
    if (question != null && typeof question !== 'string') return bad(reply, 'question must be text');

    if (conversation && !text(conversation, MAX_SHORT)) return bad(reply, 'conversation must be an id');

    const controller = new AbortController();
    let promptTokens = 0;
    let by = null;
    // The response's close (not the request's, which fires once the body is read) means the client went away.
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) controller.abort();
    });
    const iterator = assistant
      .ask({
        world,
        question: question ?? '',
        quick: typeof quick === 'string' ? quick.slice(0, MAX_SHORT) : undefined,
        target: typeof target === 'string' ? target.slice(0, MAX_SHORT) : undefined,
        depth: depth === 'deep' ? 'deep' : 'fast',
        context: context && typeof context === 'object' ? context : {},
        local: local !== false,
        language: typeof language === 'string' && LANGUAGE.test(language) ? language : undefined,
        names: spellings(names),
        history: turns(history),
        conversation: conversation || undefined,
        signal: controller.signal,
        onPrompt: (tokens, answeredBy) => {
          promptTokens = tokens;
          by = answeredBy ?? null;
        },
      })
      [Symbol.asyncIterator]();

    try {
      // Pull the first chunk before hijacking so an early failure can still be a normal JSON reply.
      let step;
      try {
        step = await iterator.next();
      } catch (err) {
        return fail(reply, err, req);
      }

      reply.hijack();
      const raw = reply.raw;
      // The CORS plugin already put its headers on the reply; carry them onto the raw response.
      raw.writeHead(200, {
        ...reply.getHeaders(),
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
        // Estimated prompt size, for the window's usage readout.
        'x-squire-prompt-tokens': String(promptTokens),
        // Which model answered, for the window's answer header.
        ...(by?.model ? { 'x-squire-model': String(by.model).replace(/[^\w.:\-/ ]/g, '').slice(0, 60), 'x-squire-local': by.local ? '1' : '0' } : {}),
        // Whether the question and answer went into the Claude conversation it continues.
        ...(typeof by?.saved === 'boolean' ? { 'x-squire-saved': by.saved ? '1' : '0' } : {}),
        'access-control-expose-headers': 'x-squire-prompt-tokens, x-squire-model, x-squire-local, x-squire-saved',
      });
      try {
        while (!step.done && !raw.destroyed) {
          raw.write(step.value);
          step = await iterator.next();
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          req.log?.warn?.(`assistant: ${err?.message ?? 'error'}`);
          const msg = err instanceof AssistantError ? err.message : 'assistant failed';
          if (!raw.destroyed) raw.write(`\n\n⚠️ ${msg}`);
        }
      }
      raw.end();
    } finally {
      // Stop a still-running generator (client gone); swallow anything it throws on the way out.
      await iterator.return?.().catch(() => {});
    }
  });
}
