import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createAssistant } from '../src/assistant/service.js';
import { createTranscript } from '../src/assistant/transcript.js';
import { AssistantError } from '../src/assistant/llm.js';

const U1 = '111111111111111111';
const U2 = '222222222222222222';
const VC = '333333333333333333';

const VoiceConnectionStatus = { Ready: 'ready', Disconnected: 'disconnected', Signalling: 'signalling', Connecting: 'connecting' };

function setup({ entersState, members, summarizer, fastLlm, provider = 'fake', transcriber, sttProcess, conversations } = {}) {
  const nameGate = { wait: null };
  const sent = [];
  const presence = [];
  const channel = {
    id: VC,
    name: 'Table',
    isVoiceBased: () => true,
    members: new Map(members ?? [[U1, { id: U1, user: { bot: false } }], ['bot', { id: 'bot', user: { bot: true } }]]),
    send: async (text) => sent.push(text),
  };
  const guild = {
    id: '444444444444444444',
    voiceAdapterCreator: () => {},
    channels: { cache: new Map([[VC, channel]]), fetch: async () => null },
    members: {
      fetch: async (id) => {
        if (nameGate.wait) await nameGate.wait;
        return { displayName: id === U1 ? 'Alice' : 'Bob' };
      },
    },
  };
  channel.guild = guild;
  const client = {
    guilds: { cache: new Map([[guild.id, guild]]) },
    user: { setPresence: (p) => presence.push(p) },
  };
  const unsub = [];
  const connections = [];
  const voice = {
    VoiceConnectionStatus,
    EndBehaviorType: { AfterSilence: 1 },
    entersState: entersState ?? (async () => {}),
    joinVoiceChannel(opts) {
      const connection = new EventEmitter();
      connection.opts = opts;
      connection.destroyed = false;
      connection.destroy = () => {
        connection.destroyed = true;
      };
      connection.receiver = { speaking: new EventEmitter(), subscribe: () => new EventEmitter() };
      connections.push(connection);
      return connection;
    },
  };
  const prompts = [];
  const gate = { wait: null };
  const llm = {
    provider,
    async *ask(args) {
      prompts.push(args);
      if (gate.wait) await gate.wait;
      yield 'one ';
      yield 'two';
    },
  };
  const transcript = createTranscript();
  const optSet = [];
  const optedOut = new Set();
  const optOut = { has: (id) => optedOut.has(id), set: async (id, v) => {
      optSet.push([id, v]);
      if (v) optedOut.add(id);
      else optedOut.delete(id);
    }, list: () => [] };
  const assistant = createAssistant({
    client,
    voice,
    makeDecoder: () => ({ decode: () => Buffer.alloc(48000 * 4), delete() {} }),
    transcriber: transcriber ?? { transcribe: async () => 'hello', status: () => ({ ok: true }) },
    sttProcess,
    llm,
    transcript,
    optOut,
    models: { fast: 'haiku', deep: 'sonnet', chat: 'opus' },
    summarizer,
    fastLlm,
    conversations,
  });
  return { assistant, sent, presence, voice, connections, prompts, transcript, optSet, channel, unsub, gate, nameGate };
}

const listenArgs = (extra) => ({ world: 'w1', worldTitle: 'Kingmaker', channelId: VC, ...extra });
const collect = async (it) => {
  let out = '';
  for await (const c of it) out += c;
  return out;
};

test('channels lists voice channels with human members', async () => {
  const { assistant } = setup();
  assert.deepEqual(await assistant.channels(), [{ id: VC, name: 'Table', members: 1 }]);
});

test('listen posts the consent notice and sets presence', async () => {
  const { assistant, sent, presence, connections } = setup();
  const res = await assistant.listen(listenArgs());
  assert.equal(res.ok, true);
  assert.equal(connections[0].opts.selfDeaf, false);
  assert.equal(connections[0].opts.selfMute, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Squire is listening/);
  assert.match(sent[0], /\*Kingmaker\*/);
  assert.match(sent[0], /`\/assistant optout`/);
  // Players are told the text is kept until the summary is saved, at most 7 days.
  assert.match(sent[0], /until the session summary is saved \(at most 7 days\)/);
  assert.doesNotMatch(sent[0], /deleted when the session ends/);
  assert.deepEqual(presence[0], { activities: [{ name: 'Listening for the GM', type: 2 }] });
  assert.equal(assistant.status('w1').listening, true);
});

test('listen times out with 504 when never Ready', async () => {
  const { assistant, connections } = setup({ entersState: async () => Promise.reject(new Error('x')) });
  await assert.rejects(assistant.listen(listenArgs()), (e) => e instanceof AssistantError && e.status === 504);
  assert.equal(connections[0].destroyed, true);
});

test('listen from another world is refused with 409', async () => {
  const { assistant } = setup();
  await assistant.listen(listenArgs());
  await assert.rejects(
    assistant.listen(listenArgs({ world: 'w2', worldTitle: 'Other' })),
    (e) => e.status === 409 && e.message === 'already listening for Kingmaker',
  );
});

test('same world listening again stops the first session', async () => {
  const { assistant, connections } = setup();
  await assistant.listen(listenArgs());
  await assistant.listen(listenArgs());
  assert.equal(connections[0].destroyed, true);
  assert.equal(assistant.status('w1').listening, true);
});

test('status for another world shows nothing', async () => {
  const { assistant, transcript } = setup();
  await assistant.listen(listenArgs());
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'hi', at: Date.now() });
  const s = assistant.status('w2');
  assert.equal(s.listening, false);
  assert.deepEqual(s.lines, []);
  assert.equal(assistant.status('w1').lines.length, 1);
});

test('ask uses fast model and includes transcript', async () => {
  const { assistant, transcript, prompts } = setup();
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'we open the door', at: Date.now() });
  const out = await collect(assistant.ask({ world: 'w1', question: 'what now?' }));
  assert.equal(out, 'one two');
  assert.equal(prompts[0].model, 'haiku');
  assert.match(prompts[0].volatile, /\[/);
  assert.match(prompts[0].volatile, /Alice/);
  assert.match(prompts[0].volatile, /we open the door/);
});

test('ask from another world sees no transcript', async () => {
  const { assistant, transcript, prompts } = setup();
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'secret', at: Date.now() });
  await collect(assistant.ask({ world: 'w2', question: 'q' }));
  assert.match(prompts[0].volatile, /\(no recent talk\)/);
  assert.match(prompts[0].volatile, /Earlier table talk[^\n]*\n\(none\)/);
  assert.doesNotMatch(prompts[0].volatile, /secret/);
});

test('fast window excludes lines older than 10 minutes, deep includes them', async () => {
  const { assistant, transcript, prompts } = setup();
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'old talk', at: Date.now() - 20 * 60_000 });
  await collect(assistant.ask({ world: 'w1', question: 'q' }));
  await collect(assistant.ask({ world: 'w1', question: 'q', depth: 'deep' }));
  assert.doesNotMatch(prompts[0].volatile, /old talk/);
  assert.match(prompts[1].volatile, /old talk/);
});

test('deep uses deep model', async () => {
  const { assistant, prompts } = setup();
  await collect(assistant.ask({ world: 'w1', question: 'q', depth: 'deep' }));
  assert.equal(prompts[0].model, 'sonnet');
});

test('the NPC prompt always uses the deep model, keeping the fast window', async () => {
  const { assistant, transcript, prompts } = setup();
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'old talk', at: Date.now() - 20 * 60_000 });
  await collect(assistant.ask({ world: 'w1', quick: 'npc', target: 'Bokken' }));
  await collect(assistant.ask({ world: 'w1', quick: 'here' }));
  assert.equal(prompts[0].model, 'sonnet');
  assert.doesNotMatch(prompts[0].volatile, /old talk/);
  assert.equal(prompts[1].model, 'haiku');
});

test('optout mid-session removes lines and unsubscribes', async () => {
  const { assistant, transcript, optSet } = setup();
  await assistant.listen(listenArgs());
  const now = Date.now();
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: now });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'b', at: now });
  transcript.add('w1', { userId: U2, name: 'Bob', text: 'c', at: now });
  // Spy on the receiver through the connection's speaking emitter: unsubscribe of an inactive user is a no-op,
  // so also verify the service-level effects.
  const replies = [];
  await assistant.onCommand({
    user: { id: U1 },
    options: { getSubcommand: () => 'optout' },
    reply: async (r) => replies.push(r),
  });
  assert.deepEqual(optSet, [[U1, true]]);
  assert.equal(transcript.lines('w1').filter((l) => l.userId === U1).length, 0);
  assert.equal(transcript.lines('w1').length, 1);
  assert.equal(replies[0].flags, 64);
  assert.match(replies[0].content, /2/);
});

test('optout unsubscribes an actively speaking user', async () => {
  const { assistant, connections } = setup();
  await assistant.listen(listenArgs());
  const stream = new EventEmitter();
  let destroyed = false;
  stream.destroy = () => {
    destroyed = true;
    stream.emit('close');
  };
  connections[0].receiver.subscribe = () => stream;
  connections[0].receiver.speaking.emit('start', U1);
  await assistant.onCommand({ user: { id: U1 }, options: { getSubcommand: () => 'optout' }, reply: async () => {} });
  assert.equal(destroyed, true);
});

test('optin clears the opt-out', async () => {
  const { assistant, optSet } = setup();
  const replies = [];
  await assistant.onCommand({ user: { id: U1 }, options: { getSubcommand: () => 'optin' }, reply: async (r) => replies.push(r) });
  assert.deepEqual(optSet, [[U1, false]]);
  assert.equal(replies[0].flags, 64);
});

test('late joiner gets a mention notice', async () => {
  const { assistant, sent } = setup();
  await assistant.listen(listenArgs());
  sent.length = 0;
  await assistant.onVoiceStateUpdate(
    { channelId: null },
    { channelId: VC, member: { id: U2, user: { bot: false } } },
  );
  assert.equal(sent.length, 1);
  assert.match(sent[0], new RegExp(`<@${U2}>`));
  assert.match(sent[0], /Squire is listening/);
  // bots and other channels are ignored
  await assistant.onVoiceStateUpdate({ channelId: null }, { channelId: VC, member: { id: 'b', user: { bot: true } } });
  await assistant.onVoiceStateUpdate({ channelId: null }, { channelId: 'other', member: { id: U2, user: { bot: false } } });
  assert.equal(sent.length, 1);
});

test('stop keeps the transcript for a recess; listening again carries on from it', async () => {
  const { assistant, transcript, presence, connections } = setup();
  await assistant.listen(listenArgs());
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'before the break', at: Date.now() });
  await assistant.stop('w1');
  assert.equal(connections[0].destroyed, true);
  assert.deepEqual(presence.at(-1), { activities: [] });
  assert.equal(assistant.status('w1').listening, false);
  assert.deepEqual(transcript.lines('w1').map((l) => l.text), ['before the break']);
  // The Foundry window still shows what was heard during the break.
  assert.equal(assistant.status('w1').lines.length, 1);
  assert.match(assistant.status('w1').lines[0], /before the break/);
  assert.deepEqual(assistant.status('w2').lines, []);

  await assistant.listen(listenArgs());
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'after the break', at: Date.now() });
  assert.deepEqual(transcript.lines('w1').map((l) => l.text), ['before the break', 'after the break']);
});

test('stop after a finished summary keeps the transcript; saving the summary clears it', async () => {
  const { assistant, transcript } = setup();
  await assistant.listen(listenArgs());
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  await assistant.summary('w1');
  await assistant.stop('w1');
  assert.equal(transcript.lines('w1').length, 1);
  // The Foundry window clears when the GM saves the summary (or presses New session).
  assistant.clear('w1');
  assert.equal(transcript.lines('w1').length, 0);
});

test('a summary while not listening keeps the transcript, so it can be summarised again', async () => {
  const { assistant, transcript } = setup();
  await assistant.listen(listenArgs());
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  await assistant.stop('w1');
  assert.equal(await assistant.summary('w1'), 'one two');
  assert.equal(transcript.lines('w1').length, 1);
  assert.equal(await assistant.summary('w1'), 'one two');
  assert.equal(transcript.lines('w1').length, 1);
});

test('summary before stop keeps the transcript after it returns', async () => {
  const { assistant, transcript, gate } = setup();
  // summary requested, then stop while it runs
  await assistant.listen(listenArgs());
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'b', at: Date.now() });
  let release;
  gate.wait = new Promise((r) => (release = r));
  const p = assistant.summary('w1');
  await assistant.stop('w1');
  assert.equal(transcript.lines('w1').length, 1);
  release();
  assert.equal(await p, 'one two');
  assert.equal(transcript.lines('w1').length, 1);
});

test('a failed summary keeps the transcript so the GM can retry', async () => {
  const failing = { provider: 'openai', async *ask() { throw new Error('stream interrupted'); } };
  const { assistant, transcript } = setup({ summarizer: { llm: failing, model: 'm' } });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  await assert.rejects(assistant.summary('w1'), /stream interrupted/);
  assert.equal(transcript.lines('w1').length, 1);
});

test('summary on empty transcript is 400', async () => {
  const { assistant } = setup();
  await assert.rejects(assistant.summary('w1'), (e) => e.status === 400 && e.message === 'Nothing was transcribed yet.');
});

test('summary uses the deep model', async () => {
  const { assistant, transcript, prompts } = setup();
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  await assistant.summary('w1');
  assert.equal(prompts[0].model, 'sonnet');
});

test('disconnect that cannot recover stops listening', async () => {
  let calls = 0;
  const { assistant, connections } = setup({
    entersState: async (_c, status) => {
      if (status === VoiceConnectionStatus.Ready) return;
      calls++;
      throw new Error('timeout');
    },
  });
  await assistant.listen(listenArgs());
  connections[0].emit('stateChange', {}, { status: VoiceConnectionStatus.Disconnected });
  for (let i = 0; i < 20 && assistant.status('w1').listening; i++) await new Promise((r) => setImmediate(r));
  assert.equal(assistant.status('w1').listening, false);
  assert.equal(calls, 6); // 3 tries x (Signalling + Connecting)
  assert.equal(connections[0].destroyed, true);
});

test('disconnect that recovers keeps listening', async () => {
  const { assistant, connections } = setup();
  await assistant.listen(listenArgs());
  connections[0].emit('stateChange', {}, { status: VoiceConnectionStatus.Disconnected });
  await new Promise((r) => setImmediate(r));
  assert.equal(assistant.status('w1').listening, true);
});

const quiet = async (fn) => {
  const warns = [];
  const warn = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    await fn();
  } finally {
    console.warn = warn;
  }
  return warns;
};

test('listen aborts with 403 when the consent notice cannot be posted', async () => {
  const { assistant, channel, connections, presence, transcript } = setup();
  channel.send = async () => {
    throw new Error('Missing Permissions');
  };
  await quiet(async () => {
    await assert.rejects(assistant.listen(listenArgs()), (e) => {
      assert.ok(e instanceof AssistantError);
      assert.equal(e.status, 403);
      assert.match(e.message, /must be able to post in this voice channel's chat/);
      assert.match(e.message, /announce/);
      return true;
    });
  });
  assert.equal(connections[0].destroyed, true);
  assert.equal(assistant.status('w1').listening, false);
  assert.deepEqual(presence, []);
  // the slot is free again: another world can listen
  channel.send = async () => {};
  assert.equal((await assistant.listen(listenArgs({ world: 'w2', worldTitle: 'Other' }))).ok, true);
  assert.equal(transcript.lines('w1').length, 0);
});

test('a failing late-joiner notice is only logged', async () => {
  const { assistant, channel } = setup();
  await assistant.listen(listenArgs());
  channel.send = async () => {
    throw new Error('Missing Permissions');
  };
  const warns = await quiet(() =>
    assistant.onVoiceStateUpdate({ channelId: null }, { channelId: VC, member: { id: U2, user: { bot: false } } }),
  );
  assert.equal(warns.length, 1);
  assert.equal(assistant.status('w1').listening, true);
});

test('a synchronous throw after the claim frees the slot', async () => {
  const { assistant, voice } = setup();
  const join = voice.joinVoiceChannel;
  voice.joinVoiceChannel = () => {
    throw new Error('adapter broke');
  };
  await quiet(async () => {
    await assert.rejects(assistant.listen(listenArgs()), /adapter broke/);
  });
  voice.joinVoiceChannel = join;
  assert.equal((await assistant.listen(listenArgs({ world: 'w2', worldTitle: 'Other' }))).ok, true);
});

test('stop before the connection exists logs nothing', async () => {
  const { assistant, channel } = setup();
  let release;
  const gateFetch = new Promise((r) => (release = r));
  channel.guild.channels.fetch = async () => {
    await gateFetch;
    return null;
  };
  let pending;
  const warns = await quiet(async () => {
    pending = assistant.listen(listenArgs({ channelId: '555555555555555555' }));
    await new Promise((r) => setImmediate(r));
    await assistant.stop('w1');
  });
  release();
  await assert.rejects(pending, (e) => e.status === 409);
  assert.deepEqual(warns, []);
});

test('summary asks for a larger output budget', async () => {
  const { assistant, transcript, prompts } = setup();
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  await assistant.summary('w1');
  assert.equal(prompts[0].maxTokens, 8192);
});

test('overlapping listen calls: second world is refused while the first is joining', async () => {
  let release;
  const wait = new Promise((r) => (release = r));
  const { assistant, connections } = setup({ entersState: () => wait });
  const first = assistant.listen(listenArgs());
  await assert.rejects(assistant.listen(listenArgs({ world: 'w2', worldTitle: 'Other' })), (e) => e.status === 409);
  release();
  await first;
  assert.equal(connections.length, 1);
  assert.equal(assistant.status('w1').listening, true);
});

test('overlapping listen for the same world leaves a single live connection', async () => {
  let release;
  const wait = new Promise((r) => (release = r));
  const { assistant, connections } = setup({ entersState: () => wait });
  const first = assistant.listen(listenArgs());
  const second = assistant.listen(listenArgs());
  release();
  const results = await Promise.allSettled([first, second]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(connections.filter((c) => !c.destroyed).length, 1);
  assert.equal(assistant.status('w1').listening, true);
});

test('stop during a pending listen abandons the join', async () => {
  let release;
  const wait = new Promise((r) => (release = r));
  const { assistant, connections, sent } = setup({ entersState: () => wait });
  const pending = assistant.listen(listenArgs());
  await new Promise((r) => setImmediate(r));
  await assistant.stop('w1');
  release();
  await assert.rejects(pending, (e) => e.status === 409);
  assert.equal(connections[0].destroyed, true);
  assert.equal(assistant.status('w1').listening, false);
  assert.equal(sent.length, 0);
});

async function speak(connections, user) {
  const stream = new EventEmitter();
  stream.destroy = () => stream.emit('close');
  connections[0].receiver.subscribe = () => stream;
  connections[0].receiver.speaking.emit('start', user);
  stream.emit('data', Buffer.alloc(1));
  stream.emit('end');
}

test('a line finishing after stop is not added to the transcript', async () => {
  const { assistant, transcript, connections, nameGate } = setup();
  await assistant.listen(listenArgs());
  let release;
  nameGate.wait = new Promise((r) => (release = r));
  await speak(connections, U1);
  await new Promise((r) => setImmediate(r));
  await assistant.stop('w1');
  release();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(transcript.lines('w1').length, 0);
});

test('a line finishing after opt-out is not added to the transcript', async () => {
  const { assistant, transcript, connections, nameGate } = setup();
  await assistant.listen(listenArgs());
  let release;
  nameGate.wait = new Promise((r) => (release = r));
  await speak(connections, U1);
  await new Promise((r) => setImmediate(r));
  await assistant.onCommand({ user: { id: U1 }, options: { getSubcommand: () => 'optout' }, reply: async () => {} });
  release();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(transcript.lines('w1').length, 0);
});

test('a summary from an old session keeps the transcript after re-listen on the same world', async () => {
  const { assistant, transcript, gate } = setup();
  await assistant.listen(listenArgs());
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  let release;
  gate.wait = new Promise((r) => (release = r));
  const p = assistant.summary('w1');
  await assistant.stop('w1');
  await assistant.listen(listenArgs());
  release();
  await p;
  assert.equal(transcript.lines('w1').length, 1);
});

test('concurrent summaries keep the transcript', async () => {
  const { assistant, transcript, gate } = setup();
  await assistant.listen(listenArgs());
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  let release1, release2;
  gate.wait = new Promise((r) => (release1 = r));
  const p1 = assistant.summary('w1');
  gate.wait = new Promise((r) => (release2 = r));
  const p2 = assistant.summary('w1');
  await assistant.stop('w1');
  release1();
  await p1;
  assert.equal(transcript.lines('w1').length, 1);
  release2();
  await p2;
  assert.equal(transcript.lines('w1').length, 1);
});

test('clear empties the transcript without stopping', async () => {
  const { assistant, transcript } = setup();
  await assistant.listen(listenArgs());
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'old talk', at: Date.now() });
  assistant.clear('w1');
  assert.equal(transcript.lines('w1').length, 0);
  assert.equal(assistant.status('w1').listening, true);
});

test('ask reports an estimate of the prompt size', async () => {
  const { assistant } = setup();
  let tokens;
  await collect(assistant.ask({ world: 'w1', question: 'what now?', onPrompt: (t) => (tokens = t) }));
  assert.ok(Number.isInteger(tokens) && tokens > 0);
});

test('ask sends the last few minutes as Right now and older lines as earlier talk', async () => {
  const { assistant, transcript, prompts } = setup();
  const t = Date.now();
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'we fiddle with potions', at: t - 6 * 60_000 });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'what is that chain', at: t - 20_000 });
  await collect(assistant.ask({ world: 'w1', question: 'q' }));
  const v = prompts[0].volatile;
  const nowAt = v.indexOf('Right now in the scene');
  assert.ok(nowAt > 0);
  assert.match(v.slice(nowAt), /what is that chain/);
  assert.doesNotMatch(v.slice(nowAt), /potions/);
  assert.match(v.slice(0, nowAt), /potions/);
});

test('after a quiet spell the last lines still count as Right now', async () => {
  const { assistant, transcript, prompts } = setup();
  const t = Date.now();
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'first thing', at: t - 9 * 60_000 });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'second thing', at: t - 8 * 60_000 });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'last thing', at: t - 7 * 60_000 });
  await collect(assistant.ask({ world: 'w1', question: 'q' }));
  const v = prompts[0].volatile;
  const nowPart = v.slice(v.indexOf('Right now in the scene'));
  assert.match(nowPart, /second thing/);
  assert.match(nowPart, /last thing/);
  assert.doesNotMatch(nowPart, /first thing/);
});

test('listen keeps a cleaned vocabulary for the session', async () => {
  const env = setup();
  await env.assistant.listen(listenArgs({ vocabulary: ['Bokken', ' Oleg ', 'Bokken', ''] }));
  assert.equal(env.assistant.vocabulary('w1'), 'Bokken, Oleg');
});

test('summary uses the summary model and provider when one is set', async () => {
  const asked = [];
  const local = { provider: 'openai', async *ask(args) { asked.push(args); yield 'local'; } };
  const { assistant, transcript, prompts } = setup({ summarizer: { llm: local, model: 'gemma3:12b' } });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  assert.equal(await assistant.summary('w1'), 'local');
  assert.equal(prompts.length, 0);
  assert.equal(asked[0].model, 'gemma3:12b');
});

test('long transcripts are summarised in parts, then merged', async () => {
  const asked = [];
  const local = { provider: 'openai', async *ask(args) { asked.push(args); yield `notes${asked.length}`; } };
  const { assistant, transcript } = setup({ summarizer: { llm: local, model: 'm', chunkChars: 200 } });
  const at = Date.now();
  for (let i = 0; i < 10; i++) transcript.add('w1', { userId: U1, name: 'Alice', text: `line ${i} ${'x'.repeat(40)}`, at: at + i });
  const out = await assistant.summary('w1');
  const parts = asked.slice(0, -1);
  assert.ok(parts.length >= 3, `parts: ${parts.length}`);
  for (const p of parts) assert.ok(p.volatile.length < 1200);
  assert.match(parts[0].volatile, /line 0/);
  assert.doesNotMatch(parts[0].volatile, /line 9/);
  assert.match(parts.at(-1).volatile, /line 9/);
  const merge = asked.at(-1);
  for (let i = 1; i <= parts.length; i++) assert.ok(merge.volatile.includes(`notes${i}`));
  assert.equal(merge.maxTokens, 8192);
  assert.equal(out, `notes${asked.length}`);
});

test('table chatter is left out of the summary, and the transcript itself is untouched', async () => {
  const asked = [];
  const local = { provider: 'openai', async *ask(args) { asked.push(args); yield 'x'; } };
  const { assistant, transcript } = setup({ summarizer: { llm: local, model: 'm' } });
  const at = Date.now();
  transcript.add('w1', { userId: U1, name: 'GM', text: 'Bokken asks for blue flowers from the swamp.', at });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'Whose turn is it? Anyone want pizza?', at: at + 1 });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'I rolled 18. We agree to help Bokken.', at: at + 2 });
  const stored = transcript.lines('w1');
  await assistant.summary('w1');
  const sent = asked[0].volatile;
  assert.match(sent, /blue flowers/);
  assert.match(sent, /We agree to help Bokken/);
  assert.doesNotMatch(sent, /pizza|Whose turn|rolled 18/);
  assert.equal(stored[1].text, 'Whose turn is it? Anyone want pizza?');
});

test('a transcript that is all chatter is still summarised as it is', async () => {
  const asked = [];
  const local = { provider: 'openai', async *ask(args) { asked.push(args); yield 'x'; } };
  const { assistant, transcript } = setup({ summarizer: { llm: local, model: 'm' } });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'Anyone want pizza?', at: Date.now() });
  await assistant.summary('w1');
  assert.match(asked[0].volatile, /pizza/);
});

test('a short transcript is summarised in one call even with chunking on', async () => {
  const asked = [];
  const local = { provider: 'openai', async *ask(args) { asked.push(args); yield 'x'; } };
  const { assistant, transcript } = setup({ summarizer: { llm: local, model: 'm', chunkChars: 10000 } });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  await assistant.summary('w1');
  assert.equal(asked.length, 1);
});

test('summary output loses stray Markdown: bold, headings and star bullets', async () => {
  const md = { provider: 'openai', async *ask() { yield '## Draft\n\n**Places:**\n*   the hut\n  * nested **bold** word\n- kept'; } };
  const { assistant, transcript } = setup({ summarizer: { llm: md, model: 'm' } });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  assert.equal(await assistant.summary('w1'), 'Draft\n\nPlaces:\n- the hut\n  - nested bold word\n- kept');
});

test('summary heading markers become "## " headings, GM-only ones with a lock', async () => {
  const text = '**[1] מה קרה**\n- הם הלכו.\n## [5] חוטים פתוחים:\n- מי?\n[6] Improvised facts (עובדות מומצאות)\n- אלדריק.';
  const md = { provider: 'openai', async *ask() { yield text; } };
  const { assistant, transcript } = setup({ summarizer: { llm: md, model: 'm' } });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  assert.equal(await assistant.summary('w1'), '## מה קרה\n- הם הלכו.\n## 🔒 חוטים פתוחים\n- מי?\n## 🔒 עובדות מומצאות\n- אלדריק.');
});

test('summary prompt numbers the headings and marks names as written', async () => {
  const { assistant, transcript, prompts } = setup();
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  await assistant.summary('w1');
  assert.match(prompts[0].volatile, /\[5\] Open threads/);
  assert.match(prompts[0].volatile, /\[6\] Improvised facts/);
  assert.match(prompts[0].system, /never transliterate/i);
});

test('summary and ask use the GM\'s name spellings for speakers', async () => {
  const { assistant, transcript, prompts } = setup();
  transcript.add('w1', { userId: U1, name: 'DANA', text: 'we go', at: Date.now() });
  transcript.add('w1', { userId: U2, name: 'Bob', text: 'we fight the hydra', at: Date.now() });
  await assistant.summary('w1', { names: { dana: 'דנה' } });
  await collect(assistant.ask({ world: 'w1', question: 'q', names: { Dana: 'דנה' } }));
  for (const p of prompts) {
    assert.match(p.volatile, /דנה: we go/);
    assert.doesNotMatch(p.volatile, /DANA/);
    assert.match(p.volatile, /Bob: we fight the hydra/);
  }
  // The stored transcript keeps the Discord name.
  assert.equal(transcript.lines('w1')[0].name, 'DANA');
});

test('a spelling that is no speaker\'s goes to the summary as a character\'s', async () => {
  const { assistant, transcript, prompts } = setup();
  transcript.add('w1', { userId: U1, name: 'DANA', text: 'we open the door', at: Date.now() });
  await assistant.summary('w1', { names: { dana: 'דנה', Ed: 'אד' } });
  assert.match(prompts[0].volatile, /Ed = אד/);
  assert.doesNotMatch(prompts[0].volatile, /dana = /i, 'a speaker is respelled in the talk itself');
});

test('summary output loses clock times the model copied from the table talk', async () => {
  const text = '- ברגע הסיום (09:38), הוחלט לקחת את קסטן.\n- הסשן הסתיים ב-09:43.\n- [20:00:01] אולג מדבר.\n- Ended at 21:15:30 sharp.\n- DC 23, 3 days, 20 bandits.';
  const md = { provider: 'openai', async *ask() { yield text; } };
  const { assistant, transcript } = setup({ summarizer: { llm: md, model: 'm' } });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  assert.equal(await assistant.summary('w1'), '- ברגע הסיום, הוחלט לקחת את קסטן.\n- הסשן הסתיים.\n- אולג מדבר.\n- Ended sharp.\n- DC 23, 3 days, 20 bandits.');
});

test('summary output keeps only the translated heading and drops single-star italics', async () => {
  const text = '*זוהי טיוטה.*\n\nWhat happened (מה קרה)\n- אולג מדבר.\n\nOpen threads (עניינים פתוחים)\n- *האייל* נעלם.\nPlaces (a list)';
  const md = { provider: 'openai', async *ask() { yield text; } };
  const { assistant, transcript } = setup({ summarizer: { llm: md, model: 'm' } });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  assert.equal(await assistant.summary('w1'), 'זוהי טיוטה.\n\nמה קרה\n- אולג מדבר.\n\nעניינים פתוחים\n- האייל נעלם.\nPlaces (a list)');
});

test('part notes too long for one merge are merged in rounds first', async () => {
  const asked = [];
  const local = { provider: 'openai', async *ask(args) { asked.push(args); yield `N${asked.length}${'-'.repeat(120)}`; } };
  const { assistant, transcript } = setup({ summarizer: { llm: local, model: 'm', chunkChars: 300 } });
  const at = Date.now();
  for (let i = 0; i < 40; i++) transcript.add('w1', { userId: U1, name: 'Alice', text: `line ${i} ${'x'.repeat(40)}`, at: at + i });
  await assistant.summary('w1');
  const merges = asked.filter((a) => /Notes on part/.test(a.volatile));
  assert.ok(merges.length >= 2, `merges: ${merges.length}`);
  const final = asked.at(-1);
  assert.match(final.volatile, /DRAFT/);
  assert.equal(final.maxTokens, 8192);
  for (const m of merges.slice(0, -1)) assert.doesNotMatch(m.volatile, /DRAFT/);
  // every merge input stays near the chunk size (notes are 124 chars, so at most two fit with room)
  for (const m of merges) assert.ok((m.volatile.match(/Notes on part/g) || []).length <= 3);
});

test('a local (openai) provider gets the compact prompt', async () => {
  const { assistant, prompts } = setup({ provider: 'openai' });
  await collect(assistant.ask({ world: 'w1', quick: 'here' }));
  assert.match(prompts[0].volatile, /^## Task/);
  const { assistant: cloud, prompts: cloudPrompts } = setup();
  await collect(cloud.ask({ world: 'w1', quick: 'here' }));
  assert.doesNotMatch(cloudPrompts[0].volatile, /^## Task/);
});

test('with a Fast-tier model, quick buttons and Fast questions go local; NPC and Deep stay on the main model', async () => {
  const local = [];
  const fastLlm = { llm: { provider: 'openai', async *ask(args) { local.push(args); yield 'local'; } }, model: 'squire-gemma' };
  const { assistant, prompts } = setup({ fastLlm });
  assert.equal(await collect(assistant.ask({ world: 'w1', quick: 'here' })), 'local');
  await collect(assistant.ask({ world: 'w1', question: 'q' }));
  assert.equal(local.length, 2);
  assert.equal(local[0].model, 'squire-gemma');
  assert.match(local[0].volatile, /^## Task/);
  await collect(assistant.ask({ world: 'w1', quick: 'npc', target: 'Bokken' }));
  await collect(assistant.ask({ world: 'w1', question: 'q', depth: 'deep' }));
  assert.equal(local.length, 2);
  assert.deepEqual(prompts.map((p) => p.model), ['sonnet', 'sonnet']);
  assert.doesNotMatch(prompts[0].volatile, /^## Task/);
});

test('ask tells onPrompt which model answers', async () => {
  const fastLlm = { llm: { provider: 'openai', async *ask() { yield 'local'; } }, model: 'squire-gemma' };
  const { assistant } = setup({ fastLlm });
  const seen = [];
  await collect(assistant.ask({ world: 'w1', quick: 'here', onPrompt: (t, m) => seen.push(m) }));
  await collect(assistant.ask({ world: 'w1', question: 'q', local: false, onPrompt: (t, m) => seen.push(m) }));
  assert.deepEqual(seen, [{ model: 'squire-gemma', local: true }, { model: 'haiku', local: false }]);
});

test('local: false sends quick buttons and Fast questions to the main model instead', async () => {
  const local = [];
  const fastLlm = { llm: { provider: 'openai', async *ask(args) { local.push(args); yield 'local'; } }, model: 'squire-gemma' };
  const { assistant, prompts } = setup({ fastLlm });
  await collect(assistant.ask({ world: 'w1', quick: 'here', local: false }));
  assert.equal(local.length, 0);
  assert.equal(prompts.length, 1);
  assert.doesNotMatch(prompts[0].volatile, /^## Task/);
});

test('local: false summarises on the main deep model in one call', async () => {
  const asked = [];
  const summarizer = { llm: { provider: 'openai', async *ask(args) { asked.push(args); yield 'local'; } }, model: 'm', chunkChars: 10 };
  const { assistant, transcript, prompts } = setup({ summarizer });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a long enough line', at: Date.now() });
  await assistant.summary('w1', { local: false });
  assert.equal(asked.length, 0);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].model, 'sonnet');
});

test('ask passes the chosen language into the prompt', async () => {
  const { assistant, prompts } = setup();
  await collect(assistant.ask({ world: 'w1', quick: 'here', language: 'Hebrew' }));
  assert.match(prompts[0].volatile, /in Hebrew/);
});

test('status names the local models that are set up', () => {
  const llm = { provider: 'openai', async *ask() {} };
  const { assistant } = setup({ summarizer: { llm, model: 'squire-moe' }, fastLlm: { llm, model: 'squire-gemma' } });
  assert.deepEqual(assistant.status('w1').local, { summary: 'squire-moe', fast: 'squire-gemma' });
  assert.deepEqual(setup().assistant.status('w1').local, { summary: null, fast: null });
});

test('summary output loses Hebrew vowel marks but keeps maqaf and letters', async () => {
  const md = { provider: 'openai', async *ask() { yield 'דֵּיוּחַ קְצָר על בית־הספר'; } };
  const { assistant, transcript } = setup({ summarizer: { llm: md, model: 'm' } });
  transcript.add('w1', { userId: U1, name: 'Alice', text: 'a', at: Date.now() });
  assert.equal(await assistant.summary('w1'), 'דיוח קצר על בית־הספר');
});

test('flush writes the saved transcript (the bot calls it before shutting down)', async () => {
  const { assistant, transcript } = setup();
  let flushed = 0;
  transcript.flush = async () => { flushed++; };
  await assistant.flush();
  assert.equal(flushed, 1);
});

const fakeTranscriber = () => {
  const t = { resets: 0, checks: 0 };
  return Object.assign(t, {
    transcribe: async () => 'hello',
    status: () => ({ ok: true, dropped: 0 }),
    check: async () => { t.checks++; return { up: true }; },
    reset: () => { t.resets++; },
  });
};

const fakeProcess = () => {
  const p = { calls: [], current: 'running' };
  return Object.assign(p, {
    state: () => p.current,
    start: async () => { p.calls.push('start'); },
    stop: async () => { p.calls.push('stop'); },
    restart: async () => { p.calls.push('restart'); },
  });
};

test('status says whether the bot runs the transcriber, and its state', () => {
  const plain = setup({ transcriber: fakeTranscriber() });
  assert.deepEqual(plain.assistant.status('w1').stt, { ok: true, dropped: 0, managed: false, process: null });
  const run = setup({ transcriber: fakeTranscriber(), sttProcess: fakeProcess() });
  assert.deepEqual(run.assistant.status('w1').stt, { ok: true, dropped: 0, managed: true, process: 'running' });
});

test('sttCheck asks the transcriber and returns its status', async () => {
  const transcriber = fakeTranscriber();
  const { assistant } = setup({ transcriber });
  const r = await assistant.sttCheck();
  assert.equal(transcriber.checks, 1);
  assert.equal(r.up, true);
  assert.equal(r.stt.ok, true);
});

test('sttControl starts, stops and restarts a transcriber the bot runs; start and restart clear the warning', async () => {
  const transcriber = fakeTranscriber();
  const proc = fakeProcess();
  const { assistant } = setup({ transcriber, sttProcess: proc });
  await assistant.sttControl('start');
  await assistant.sttControl('stop');
  const r = await assistant.sttControl('restart');
  assert.deepEqual(proc.calls, ['start', 'stop', 'restart']);
  assert.equal(transcriber.resets, 2);
  assert.equal(r.stt.process, 'running');
});

test('sttControl refuses (409) when the bot does not run the transcriber, or for an unknown action', async () => {
  const { assistant } = setup({ transcriber: fakeTranscriber() });
  await assert.rejects(assistant.sttControl('start'), (err) => err.status === 409 && /ASSISTANT_STT_COMMAND/.test(err.message));
  const run = setup({ transcriber: fakeTranscriber(), sttProcess: fakeProcess() });
  await assert.rejects(run.assistant.sttControl('rm -rf'), (err) => err.status === 400);
});

test('close stops a transcriber the bot runs', async () => {
  const proc = fakeProcess();
  const { assistant } = setup({ transcriber: fakeTranscriber(), sttProcess: proc });
  await assistant.close();
  assert.deepEqual(proc.calls, ['stop']);
  await setup().assistant.close();
});

test('ask puts the conversation so far in the prompt', async () => {
  const { assistant, prompts } = setup();
  await collect(assistant.ask({ world: 'w1', question: 'and why?', history: [{ question: 'Who is Oleg?', answer: 'A trapper.' }] }));
  assert.match(prompts[0].volatile, /GM: Who is Oleg\?/);
  assert.match(prompts[0].volatile, /You: A trapper\./);
});

test('a connected conversation is continued and saved on the main model, quick buttons and local settings included', async () => {
  const local = { model: 'gemma', llm: { provider: 'openai', async *ask() { yield 'local'; } } };
  const place = { id: 'good', cwd: '/k', root: '/k', files: ['CLAUDE.md'] };
  let open = false;
  const { assistant, prompts, gate } = setup({ fastLlm: local, conversations: { get: async (id) => (id === 'good' ? place : null), isOpen: async () => open, list: async () => [{ id: 'good' }], preview: async () => [] } });
  const seen = [];
  const ask = (extra) => collect(assistant.ask({ world: 'w1', quick: 'next', conversation: 'good', onPrompt: (n, by) => seen.push([n, by.model, by.local, by.saved]), ...extra }));
  assert.equal(await ask(), 'one two');
  assert.deepEqual(prompts[0].resume, { id: 'good', cwd: '/k', root: '/k', save: true });
  // One step above the usual models: smaller ones don't keep up the conversation's own way of answering.
  assert.equal(prompts[0].model, 'sonnet');
  await ask({ depth: 'deep' });
  assert.equal(prompts.pop().model, 'opus');
  seen.pop();
  assert.match(prompts[0].system, /CLAUDE\.md/);
  prompts[0].onUsage(90000);
  assert.deepEqual(seen.at(-1), [90000, 'sonnet', false, true]);
  // Open in Claude Desktop, or another answer still being written: two writers would garble it, so answer from a copy.
  open = true;
  await ask();
  assert.equal(prompts[1].resume.save, false);
  assert.equal(seen.at(-1)[3], false);
  open = false;
  let release;
  gate.wait = new Promise((r) => { release = r; });
  const both = [ask(), ask()];
  await new Promise((r) => setTimeout(r, 20));
  release();
  await Promise.all(both);
  // Which of the two starts first doesn't matter; exactly one may write.
  assert.deepEqual(prompts.slice(2).map((p) => p.resume.save).sort(), [false, true]);
  await ask();
  assert.equal(prompts.at(-1).resume.save, true);

  await assert.rejects(ask({ conversation: 'bad' }), (e) => e.status === 404);
  await collect(assistant.ask({ world: 'w1', question: 'q', local: false }));
  assert.equal(prompts.at(-1).resume, undefined);
  assert.deepEqual(await assistant.conversations(), { configured: true, conversations: [{ id: 'good' }] });
});

test('without chosen folders no conversation can be listed, previewed or continued', async () => {
  const { assistant, prompts } = setup();
  assert.deepEqual(await assistant.conversations(), { configured: false, conversations: [] });
  await assert.rejects(assistant.conversationPreview('x'), (e) => e.status === 404);
  await assert.rejects(assistant.conversationHistory('x'), (e) => e.status === 404);
  await assert.rejects(assistant.importChat({ name: 'n', text: 't' }), (e) => e.status === 404);
  await assert.rejects(collect(assistant.ask({ world: 'w1', question: 'q', conversation: 'x' })), (e) => e.status === 404);
  assert.equal(prompts.length, 0);
});

test('a chat is updated on the conversation model, never while it is open or being answered', async () => {
  const place = { id: 'good', cwd: '/k', root: '/k', files: [] };
  const seen = [];
  let open = true;
  const { assistant, gate } = setup({ conversations: { get: async () => place, isOpen: async () => open, chats: async () => [{ id: 'good' }], update: async (u) => { seen.push(u); return { id: u.id, added: 3 }; } } });
  const update = () => assistant.updateChat({ id: 'good', text: 't' });
  assert.deepEqual(await assistant.addedChats(), { chats: [{ id: 'good' }] });
  await assert.rejects(update(), (e) => e.status === 409 && /Close/.test(e.message));
  open = false;
  let release;
  gate.wait = new Promise((r) => { release = r; });
  const answer = collect(assistant.ask({ world: 'w1', question: 'q', conversation: 'good' }));
  await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(update(), (e) => e.status === 409);
  release();
  await answer;
  assert.deepEqual(await update(), { id: 'good', added: 3 });
  assert.deepEqual(seen, [{ id: 'good', text: 't', model: 'opus' }]);
  const none = setup().assistant;
  assert.deepEqual(await none.addedChats(), { chats: [] });
  await assert.rejects(none.updateChat({ id: 'x', text: 't' }), (e) => e.status === 404);
});
