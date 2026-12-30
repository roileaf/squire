import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLlm, AssistantError } from '../src/assistant/llm.js';

const fixture = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const prompt = { system: 'SYS', stable: 'STABLE', volatile: 'VOLATILE', model: 'haiku' };

function cliLlm(mode, extra = {}) {
  process.env.FAKE_MODE = mode;
  return createLlm({ provider: 'claude-code', claudePath: process.execPath, claudeArgs: [fixture], ...extra }, { spawn });
}

async function collect(iterable) {
  const out = [];
  for await (const t of iterable) out.push(t);
  return out;
}

test('streams text deltas', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fake-claude-'));
  process.env.FAKE_ARGV_FILE = path.join(dir, 'argv.json');
  try {
    const out = await collect(cliLlm('deltas').ask(prompt));
    assert.deepEqual(out, ['Hel', 'lo']);
    const { argv, stdin } = JSON.parse(readFileSync(process.env.FAKE_ARGV_FILE, 'utf8'));
    for (const flag of ['-p', '--strict-mcp-config', '--tools', '--include-partial-messages', '--no-session-persistence', '--verbose']) {
      assert.ok(argv.includes(flag), flag);
    }
    assert.equal(argv[argv.indexOf('--tools') + 1], '');
    assert.equal(argv[argv.indexOf('--setting-sources') + 1], '');
    assert.equal(argv[argv.indexOf('--model') + 1], 'haiku');
    assert.equal(argv[argv.indexOf('--system-prompt') + 1], 'SYS');
    assert.equal(argv[argv.indexOf('--output-format') + 1], 'stream-json');
    assert.equal(stdin, 'STABLE\n\nVOLATILE');
  } finally {
    delete process.env.FAKE_ARGV_FILE;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('falls back to result text', async () => {
  assert.deepEqual(await collect(cliLlm('result-only').ask(prompt)), ['Final text']);
});

test('non-zero exit with auth text names setup-token', async () => {
  await assert.rejects(collect(cliLlm('auth-fail').ask(prompt)), (e) => {
    assert.ok(e instanceof AssistantError);
    assert.equal(e.status, 503);
    assert.match(e.message, /claude setup-token/);
    return true;
  });
});

test('spawn ENOENT gives a fix-naming error', async () => {
  const llm = createLlm({ provider: 'claude-code', claudePath: 'definitely-not-claude-xyz' }, { spawn });
  await assert.rejects(collect(llm.ask(prompt)), (e) => {
    assert.ok(e instanceof AssistantError);
    assert.equal(e.status, 503);
    assert.match(e.message, /CLAUDE_PATH/);
    return true;
  });
});

test('aborting the iterator kills the child', async () => {
  let child;
  const spy = (...args) => { child = spawn(...args); return child; };
  const llm = createLlm({ provider: 'claude-code', claudePath: process.execPath, claudeArgs: [fixture] }, { spawn: spy });
  process.env.FAKE_MODE = 'hang';
  for await (const chunk of llm.ask(prompt)) {
    assert.equal(chunk, 'first');
    break;
  }
  const deadline = Date.now() + 2000;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(child.exitCode !== null || child.signalCode !== null, 'child exited');
});

test('abort signal kills the child and ends the stream', async () => {
  let child;
  const spy = (...args) => { child = spawn(...args); return child; };
  const llm = createLlm({ provider: 'claude-code', claudePath: process.execPath, claudeArgs: [fixture] }, { spawn: spy });
  process.env.FAKE_MODE = 'hang';
  const ac = new AbortController();
  const out = [];
  for await (const chunk of llm.ask({ ...prompt, signal: ac.signal })) {
    out.push(chunk);
    ac.abort();
  }
  assert.deepEqual(out, ['first']);
  const deadline = Date.now() + 2000;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(child.exitCode !== null || child.signalCode !== null, 'child exited');
});

test('claude-code health runs --version', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fake-claude-'));
  process.env.FAKE_ARGV_FILE = path.join(dir, 'argv.json');
  try {
    assert.equal(cliLlm('deltas').provider, 'claude-code');
    assert.equal((await cliLlm('deltas').health()).ok, true);
    assert.ok(JSON.parse(readFileSync(process.env.FAKE_ARGV_FILE, 'utf8')).argv.includes('--version'));
    const missing = createLlm({ provider: 'claude-code', claudePath: 'definitely-not-claude-xyz' }, { spawn });
    assert.equal((await missing.health()).ok, false);
  } finally {
    delete process.env.FAKE_ARGV_FILE;
    rmSync(dir, { recursive: true, force: true });
  }
});

function sseResponse(chunks, status = 200) {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

test('anthropic streams SSE and sends cache_control', async () => {
  const ev = (text) => `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}\n\n`;
  const second = ev('lo');
  let seen;
  const fakeFetch = async (url, init) => {
    seen = { url, init };
    return sseResponse([
      'event: message_start\ndata: {"type":"message_start"}\n\n',
      ev('Hel'),
      second.slice(0, 30),
      second.slice(30),
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]);
  };
  const llm = createLlm({ provider: 'anthropic', apiKey: 'test-key' }, { fetch: fakeFetch });
  const out = await collect(llm.ask({ ...prompt, model: 'claude-sonnet-4-5' }));
  assert.deepEqual(out, ['Hel', 'lo']);
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers['x-api-key'], 'test-key');
  assert.equal(seen.init.headers['anthropic-version'], '2023-06-01');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.stream, true);
  assert.equal(body.max_tokens, 4096);
  assert.equal(body.model, 'claude-sonnet-4-5');
  assert.equal(body.system[0].text, 'SYS');
  assert.equal(body.system[1].text, 'STABLE');
  assert.equal(body.system[1].cache_control.type, 'ephemeral');
  assert.deepEqual(body.messages, [{ role: 'user', content: 'VOLATILE' }]);
});

test('anthropic omits the cached block when stable is empty', async () => {
  let body;
  const fakeFetch = async (_url, init) => { body = JSON.parse(init.body); return sseResponse([]); };
  const llm = createLlm({ provider: 'anthropic', apiKey: 'k' }, { fetch: fakeFetch });
  await collect(llm.ask({ ...prompt, stable: '' }));
  assert.equal(body.system.length, 1);
});

test('anthropic 401 names the key', async () => {
  const llm = createLlm({ provider: 'anthropic', apiKey: 'bad' }, { fetch: async () => new Response('{}', { status: 401 }) });
  await assert.rejects(collect(llm.ask(prompt)), (e) => {
    assert.ok(e instanceof AssistantError);
    assert.equal(e.status, 503);
    assert.match(e.message, /ANTHROPIC_API_KEY/);
    return true;
  });
});

test('anthropic other errors carry the status', async () => {
  const llm = createLlm({ provider: 'anthropic', apiKey: 'k' }, { fetch: async () => new Response('{}', { status: 529 }) });
  await assert.rejects(collect(llm.ask(prompt)), (e) => e.status === 502 && /529/.test(e.message));
});

test('anthropic mid-stream error events are thrown', async () => {
  const fakeFetch = async () => sseResponse([
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}\n\n',
    'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
  ]);
  const llm = createLlm({ provider: 'anthropic', apiKey: 'k' }, { fetch: fakeFetch });
  await assert.rejects(collect(llm.ask(prompt)), (e) => e instanceof AssistantError && e.status === 502 && /overloaded_error/.test(e.message));
});

test('synchronous spawn throws become AssistantErrors', async () => {
  const throwing = (code) => () => { throw Object.assign(new Error('boom'), { code }); };
  const run = (code) => collect(createLlm({ provider: 'claude-code', claudePath: 'x' }, { spawn: throwing(code) }).ask(prompt));
  await assert.rejects(run('EINVAL'), (e) => e instanceof AssistantError && e.status === 503 && /CLAUDE_PATH/.test(e.message) && /\.cmd/.test(e.message));
  await assert.rejects(run('ENOENT'), (e) => e instanceof AssistantError && e.status === 503 && /CLAUDE_PATH/.test(e.message));
  await assert.rejects(run('ERR_INVALID_ARG_VALUE'), (e) => e instanceof AssistantError && e.status === 502 && /could not be started/.test(e.message));
});

test('anthropic health needs a key and makes no request', async () => {
  const fetch = async () => { throw new Error('no network'); };
  assert.equal((await createLlm({ provider: 'anthropic', apiKey: 'k' }, { fetch }).health()).ok, true);
  assert.equal((await createLlm({ provider: 'anthropic', apiKey: '' }, { fetch }).health()).ok, false);
});

test('anthropic puts story passages after the cache breakpoint', async () => {
  let body;
  const fakeFetch = async (_url, init) => { body = JSON.parse(init.body); return sseResponse([]); };
  const llm = createLlm({ provider: 'anthropic', apiKey: 'k' }, { fetch: fakeFetch });
  await collect(llm.ask({ ...prompt, story: 'STORY' }));
  assert.deepEqual(body.system.map((b) => b.text), ['SYS', 'STABLE', 'STORY']);
  assert.equal(body.system[0].cache_control, undefined);
  assert.equal(body.system[1].cache_control.type, 'ephemeral');
  assert.equal(body.system[2].cache_control, undefined);
  // no stable block: story still comes last, nothing cached
  await collect(llm.ask({ ...prompt, stable: '', story: 'STORY' }));
  assert.deepEqual(body.system.map((b) => b.text), ['SYS', 'STORY']);
  assert.ok(body.system.every((b) => !b.cache_control));
});

test('anthropic passes maxTokens through', async () => {
  let body;
  const fakeFetch = async (_url, init) => { body = JSON.parse(init.body); return sseResponse([]); };
  const llm = createLlm({ provider: 'anthropic', apiKey: 'k' }, { fetch: fakeFetch });
  await collect(llm.ask({ ...prompt, maxTokens: 8192 }));
  assert.equal(body.max_tokens, 8192);
});

test('anthropic 404 names the model and the env vars', async () => {
  const llm = createLlm({ provider: 'anthropic', apiKey: 'k' }, { fetch: async () => new Response('{"type":"error","error":{"type":"not_found_error"}}', { status: 404 }) });
  await assert.rejects(collect(llm.ask({ ...prompt, model: 'haiku' })), (e) => {
    assert.ok(e instanceof AssistantError);
    assert.equal(e.status, 503);
    assert.match(e.message, /model "haiku" not found/i);
    assert.match(e.message, /ASSISTANT_MODEL_FAST/);
    assert.match(e.message, /ASSISTANT_MODEL_DEEP/);
    return true;
  });
});

test('claude-code sends the story block on stdin between stable and volatile', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'fake-claude-'));
  process.env.FAKE_ARGV_FILE = path.join(dir, 'argv.json');
  try {
    await collect(cliLlm('deltas').ask({ ...prompt, story: 'STORY' }));
    assert.equal(JSON.parse(readFileSync(process.env.FAKE_ARGV_FILE, 'utf8')).stdin, 'STABLE\n\nSTORY\n\nVOLATILE');
  } finally {
    delete process.env.FAKE_ARGV_FILE;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a prompt-too-long failure is not reported as a sign-in problem', async () => {
  await assert.rejects(collect(cliLlm('too-long').ask(prompt)), (e) => {
    assert.ok(e instanceof AssistantError);
    assert.equal(e.status, 502);
    assert.doesNotMatch(e.message, /setup-token/);
    return true;
  });
});

test('openai-compatible: streams chat completion deltas to the local server', async () => {
  const chunk = (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
  const second = chunk('lo');
  let seen;
  const fakeFetch = async (url, init) => {
    seen = { url, init };
    return sseResponse([chunk('Hel'), second.slice(0, 20), second.slice(20), 'data: [DONE]\n\n']);
  };
  const llm = createLlm({ provider: 'openai', url: 'http://127.0.0.1:11434/v1' }, { fetch: fakeFetch });
  const out = await collect(llm.ask({ ...prompt, story: 'STORY', model: 'gemma3:12b', maxTokens: 999 }));
  assert.deepEqual(out, ['Hel', 'lo']);
  assert.equal(seen.url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(seen.init.headers.authorization, undefined);
  const body = JSON.parse(seen.init.body);
  assert.equal(body.model, 'gemma3:12b');
  assert.equal(body.stream, true);
  assert.equal(body.max_tokens, 999);
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'SYS\n\nSTABLE\n\nSTORY' },
    { role: 'user', content: 'VOLATILE' },
  ]);
});

test('openai-compatible: sends a bearer key when set', async () => {
  let headers;
  const llm = createLlm({ provider: 'openai', url: 'http://x/v1', apiKey: 'sk' }, { fetch: async (_u, init) => { headers = init.headers; return sseResponse([]); } });
  await collect(llm.ask(prompt));
  assert.equal(headers.authorization, 'Bearer sk');
});

test('openai-compatible: unreachable server and missing model name the fix', async () => {
  const down = createLlm({ provider: 'openai', url: 'http://127.0.0.1:11434/v1' }, { fetch: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(collect(down.ask(prompt)), (e) => e instanceof AssistantError && e.status === 503 && /127\.0\.0\.1:11434/.test(e.message));
  const missing = createLlm({ provider: 'openai', url: 'http://x/v1' }, { fetch: async () => new Response('{}', { status: 404 }) });
  await assert.rejects(collect(missing.ask({ ...prompt, model: 'gemma3:12b' })), (e) => e.status === 503 && /gemma3:12b/.test(e.message) && /ollama pull/.test(e.message));
  const other = createLlm({ provider: 'openai', url: 'http://x/v1' }, { fetch: async () => new Response('{}', { status: 500 }) });
  await assert.rejects(collect(other.ask(prompt)), (e) => e.status === 502 && /500/.test(e.message));
});

test('openai-compatible: health lists the server models', async () => {
  const ok = createLlm({ provider: 'openai', url: 'http://x/v1' }, { fetch: async (url) => (url === 'http://x/v1/models' ? new Response('{"data":[]}') : new Response('', { status: 404 })) });
  assert.equal((await ok.health()).ok, true);
  const down = createLlm({ provider: 'openai', url: 'http://x/v1' }, { fetch: async () => { throw new Error('down'); } });
  assert.equal((await down.health()).ok, false);
});

test('openai-compatible: sends the temperature and drops <think> blocks', async () => {
  const chunk = (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
  let body;
  const fakeFetch = async (_u, init) => { body = JSON.parse(init.body); return sseResponse([chunk('<thi'), chunk('nk>plan the answer</th'), chunk('ink>\n\nשלום'), chunk(' לך')]); };
  const llm = createLlm({ provider: 'openai', url: 'http://x/v1', temperature: 0.2 }, { fetch: fakeFetch });
  assert.equal((await collect(llm.ask(prompt))).join(''), 'שלום לך');
  assert.equal(body.temperature, 0.2);
});

test('openai-compatible: text without a think block streams unchanged', async () => {
  const chunk = (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
  const llm = createLlm({ provider: 'openai', url: 'http://x/v1' }, { fetch: async () => sseResponse([chunk('<b'), chunk('>hi')]) });
  assert.equal((await collect(llm.ask(prompt))).join(''), '<b>hi');
});

test('openai-compatible: thinking is off unless asked for', async () => {
  const bodies = [];
  const fetch = async (_u, init) => { bodies.push(JSON.parse(init.body)); return sseResponse([]); };
  await collect(createLlm({ provider: 'openai', url: 'http://x/v1' }, { fetch }).ask(prompt));
  await collect(createLlm({ provider: 'openai', url: 'http://x/v1', think: true }, { fetch }).ask(prompt));
  assert.equal(bodies[0].reasoning_effort, 'none');
  assert.equal(bodies[1].reasoning_effort, undefined);
});

test('resume answers in the campaign folder, may only read there, and saves the question without the game text', async () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'fake-claude-')));
  process.env.FAKE_ARGV_FILE = path.join(dir, 'argv.json');
  const run = async (resume) => {
    const seen = [];
    const out = await collect(cliLlm('usage').ask({ ...prompt, stable: '', volatile: 'Where is Oleg?', resume, onUsage: (n) => seen.push(n) }));
    assert.deepEqual(out, ['ok']);
    assert.deepEqual(seen, [4402]);
    return JSON.parse(readFileSync(process.env.FAKE_ARGV_FILE, 'utf8'));
  };
  try {
    const { argv, stdin, fileText, cwd } = await run({ id: 'abc', cwd: dir, root: dir, save: true });
    const after = (flag) => argv[argv.indexOf(flag) + 1];
    assert.equal(after('--resume'), 'abc');
    assert.equal(cwd, dir);
    assert.equal(stdin, 'Where is Oleg?');
    assert.equal(fileText, 'SYS');
    assert.equal(existsSync(after('--system-prompt-file')), false, 'the game text is not left on disk');
    // Claude Code otherwise keeps the first prompt of a conversation and ignores this one.
    assert.equal(after('--system-prompt-snapshot'), 'off');
    assert.equal(after('--tools'), 'Read,Grep');
    assert.equal(after('--permission-mode'), 'dontAsk');
    assert.equal(after('--setting-sources'), 'project');
    assert.ok(argv.includes('--strict-mcp-config'));
    for (const flag of ['--fork-session', '--no-session-persistence', '--system-prompt', '--add-dir']) assert.ok(!argv.includes(flag), flag);

    const copy = (await run({ id: 'abc', cwd: dir, root: path.dirname(dir), save: false })).argv;
    assert.ok(copy.includes('--fork-session') && copy.includes('--no-session-persistence'));
    assert.equal(copy[copy.indexOf('--add-dir') + 1], path.dirname(dir));
  } finally {
    delete process.env.FAKE_ARGV_FILE;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('text before and after a lookup does not run together', async () => {
  assert.equal((await collect(cliLlm('lookup').ask(prompt))).join(''), 'One.\n\nTwo.');
});

test('resume errors say what to do about the conversation', async () => {
  await assert.rejects(collect(cliLlm('too-long').ask({ ...prompt, resume: { id: 'abc', cwd: tmpdir(), root: tmpdir(), save: false } })), (e) => e.status === 413 && /too long/.test(e.message) && /Code tab/.test(e.message));
  await assert.rejects(collect(cliLlm('gone').ask({ ...prompt, resume: { id: 'abc', cwd: tmpdir(), root: tmpdir(), save: false } })), (e) => e.status === 404 && /Choose it again/.test(e.message));
});
