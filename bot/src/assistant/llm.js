import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { localFetch } from './local-fetch.js';

export class AssistantError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = 'AssistantError';
    this.status = status;
  }
}

// Sign-in failures only; must not match e.g. "Prompt is too long: N tokens".
const AUTH_RE = /not logged in|log ?in|authenticat|oauth|expired|setup-token|invalid api key/i;
const ASK_MAX_TOKENS = 4096;
const NOT_FOUND = 'Claude Code was not found. Install it on the bot machine or set CLAUDE_PATH.';
const TOO_LONG = 'This Claude conversation is too long to continue here. Try Deep, or ask Claude in the Code tab to summarise it and start a new conversation from that.';
const GONE = "That Claude conversation is no longer on the bot's computer. Choose it again.";
const NOT_SIGNED_IN = 'Claude Code is not signed in or its sign-in expired. Run "claude setup-token" on the bot machine.';

/**
 * What a question in a saved conversation runs with: in its campaign folder, reading (only) there, with the
 * folder's CLAUDE.md. dontAsk refuses anything outside the folder, whatever the table talk says.
 * save: add the question and answer to the conversation; otherwise answer from a copy that is thrown away.
 */
function resumeArgs({ id, cwd, root, save }, promptFile) {
  return [
    '--resume', id,
    ...(save ? [] : ['--fork-session', '--no-session-persistence']),
    '--tools', 'Read,Grep', '--permission-mode', 'dontAsk',
    '--setting-sources', 'project',
    ...(root === cwd ? [] : ['--add-dir', root]),
    // Without this, Claude Code keeps sending the prompt the conversation started with.
    '--system-prompt-snapshot', 'off',
    '--system-prompt-file', promptFile,
  ];
}

// Claude Code CLI, streaming. The prompt goes on stdin; never use a shell.
async function* askClaudeCode(cfg, prompt) {
  if (!prompt.resume) {
    yield* streamClaudeCode(cfg, prompt, ['--setting-sources', '', '--no-session-persistence', '--tools', '', '--system-prompt', prompt.system]);
    return;
  }
  // The game text is too long for a command line, and as the system prompt it isn't saved in the conversation.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'squire-'));
  try {
    const file = path.join(dir, 'prompt.txt');
    await fs.writeFile(file, prompt.system, { mode: 0o600 });
    yield* streamClaudeCode(cfg, prompt, resumeArgs(prompt.resume, file));
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function* streamClaudeCode({ claudePath, claudeArgs, spawn }, { stable, story, volatile, model, signal, resume, onUsage }, extra) {
  const args = [
    ...claudeArgs,
    '-p', '--model', model,
    '--strict-mcp-config',
    ...extra,
    '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
  ];
  let child;
  try {
    child = spawn(claudePath, args, { stdio: ['pipe', 'pipe', 'pipe'], ...(resume ? { cwd: resume.cwd } : {}) });
  } catch (err) {
    if (err?.code === 'ENOENT') throw new AssistantError(NOT_FOUND, 503);
    if (err?.code === 'EINVAL') {
      throw new AssistantError('CLAUDE_PATH must point to the Claude Code executable (for example claude.exe), not a .cmd or .bat shim.', 503);
    }
    throw new AssistantError('Claude Code could not be started.', 502);
  }

  const queue = [];
  let wake = null;
  let finished = false;
  let spawnError = null;
  let exitCode = null;
  let exitSignal = null;
  let stderr = '';
  let buffer = '';
  let gotDelta = false;
  let newMessage = false;
  let resultText = '';
  let aborted = false;
  const notify = () => { if (wake) { const w = wake; wake = null; w(); } };
  const kill = () => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
    }
  };
  const onAbort = () => { aborted = true; kill(); };

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return; }
    if (msg?.type === 'stream_event' && msg.event?.type === 'message_start') {
      // A new message after looking something up: keep it apart from what was said before.
      newMessage = gotDelta;
      const u = msg.event.message?.usage;
      if (u) onUsage?.((u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0));
    } else if (msg?.type === 'stream_event' && msg.event?.type === 'content_block_delta' && msg.event.delta?.type === 'text_delta') {
      const text = msg.event.delta.text;
      if (text) { queue.push(newMessage ? `\n\n${text}` : text); newMessage = false; gotDelta = true; }
    } else if (msg?.type === 'result' && typeof msg.result === 'string') {
      resultText = msg.result;
    }
  };

  child.on('error', (err) => { spawnError = err; finished = true; notify(); });
  child.on('close', (code, sig) => {
    if (buffer) { handleLine(buffer); buffer = ''; }
    exitCode = code; exitSignal = sig; finished = true; notify();
  });
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      handleLine(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
    }
    notify();
  });
  // stderr is only used to classify errors; it may echo prompt text, so it is never logged.
  child.stderr?.on('data', (chunk) => { if (stderr.length < 8192) stderr += chunk; });
  child.stdin?.on('error', () => {});

  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    child.stdin?.end([stable, story, volatile].filter(Boolean).join('\n\n'));
    for (;;) {
      if (queue.length) { yield queue.shift(); continue; }
      if (finished) break;
      await new Promise((r) => { wake = r; });
    }
    if (spawnError) {
      if (spawnError.code === 'ENOENT') throw new AssistantError(NOT_FOUND, 503);
      throw new AssistantError('Claude Code could not be started.', 502);
    }
    if (aborted) return;
    if (exitCode !== 0) {
      if (AUTH_RE.test(stderr) || AUTH_RE.test(resultText)) throw new AssistantError(NOT_SIGNED_IN, 503);
      if (resume && /too long/i.test(`${stderr}${resultText}`)) throw new AssistantError(TOO_LONG, 413);
      if (resume && /no conversation found/i.test(`${stderr}${resultText}`)) throw new AssistantError(GONE, 404);
      throw new AssistantError(`Claude Code failed (exit ${exitCode ?? exitSignal}).`, 502);
    }
    if (!gotDelta && resultText) yield resultText;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    kill();
  }
}

/** Runs Claude Code once and resolves to what it printed; rejects on any failure. */
export function runClaude({ claudePath, spawn = nodeSpawn }, args, { cwd, input = '', timeoutMs = 180_000 } = {}) {
  return new Promise((resolve, reject) => {
    const failed = () => reject(new AssistantError('Claude Code could not do this. Check that it is signed in on the bot machine.', 502));
    let child;
    try {
      child = spawn(claudePath, args, { cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      return failed();
    }
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => { out += c; });
    child.stdin.on('error', () => {});
    child.on('error', () => { clearTimeout(timer); failed(); });
    child.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(out); else failed(); });
    child.stdin.end(input);
  });
}

function claudeCodeHealth({ claudePath, claudeArgs, spawn }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    let child;
    try {
      child = spawn(claudePath, [...claudeArgs, '--version'], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      return resolve({ ok: false, detail: 'Claude Code could not be started.' });
    }
    const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* gone */ } done({ ok: false, detail: 'Claude Code --version timed out.' }); }, 10000);
    child.stdout?.resume();
    child.stderr?.resume();
    child.on('error', (err) => done({ ok: false, detail: err.code === 'ENOENT' ? NOT_FOUND : 'Claude Code could not be started.' }));
    child.on('close', (code) => done(code === 0 ? { ok: true, detail: 'Claude Code found.' } : { ok: false, detail: `Claude Code --version failed (exit ${code}).` }));
  });
}

async function* askAnthropic({ apiKey, fetch }, { system, stable, story, volatile, model, maxTokens = ASK_MAX_TOKENS, signal }) {
  // Cache breakpoint after rules + world/notes/scene only; story passages change per question, so they follow it.
  const systemBlocks = [{ type: 'text', text: system }];
  if (stable) systemBlocks.push({ type: 'text', text: stable, cache_control: { type: 'ephemeral' } });
  if (story) systemBlocks.push({ type: 'text', text: story });
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        stream: true,
        system: systemBlocks,
        messages: [{ role: 'user', content: volatile }],
      }),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) return;
    throw new AssistantError('Could not reach the Anthropic API.', 502);
  }
  if (res.status === 401) throw new AssistantError('The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.', 503);
  if (res.status === 404) {
    throw new AssistantError(
      `Anthropic model "${model}" not found. Set ASSISTANT_MODEL_FAST / ASSISTANT_MODEL_DEEP to an Anthropic API model id (for example claude-haiku-5-5).`,
      503,
    );
  }
  if (!res.ok) throw new AssistantError(`Anthropic API error ${res.status}.`, 502);
  if (!res.body) return;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = (line) => {
    if (!line.startsWith('data:')) return null;
    let msg;
    try { msg = JSON.parse(line.slice(5).trim()); } catch { return null; }
    if (msg?.type === 'error') {
      throw new AssistantError(`Anthropic API error: ${msg.error?.type || 'unknown'}.`, 502);
    }
    if (msg?.type === 'content_block_delta' && typeof msg.delta?.text === 'string') return msg.delta.text;
    return null;
  };
  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (signal?.aborted) return;
        throw new AssistantError('The Anthropic stream was interrupted.', 502);
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const text = parse(buffer.slice(0, nl).replace(/\r$/, ''));
        buffer = buffer.slice(nl + 1);
        if (text) yield text;
      }
    }
    const tail = parse(buffer.trim());
    if (tail) yield tail;
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
  }
}

// Any OpenAI-compatible chat server (Ollama, LM Studio, llama.cpp), streaming.
/** Drops a leading <think>…</think> block (reasoning models) from a text stream. */
async function* withoutThinking(chunks) {
  let head = '';
  let decided = false;
  for await (const chunk of chunks) {
    if (decided) { yield chunk; continue; }
    head += chunk;
    const trimmed = head.trimStart();
    if (!trimmed.startsWith('<think>')) {
      if ('<think>'.startsWith(trimmed)) continue; // could still become <think>
      decided = true;
      yield head;
      continue;
    }
    const end = head.indexOf('</think>');
    if (end < 0) continue;
    decided = true;
    const rest = head.slice(end + '</think>'.length).replace(/^\s+/, '');
    if (rest) yield rest;
  }
  if (!decided && head && !head.trimStart().startsWith('<think>')) yield head;
}

async function* askOpenAi({ url, apiKey, fetch, temperature, think }, { system, stable, story, volatile, model, maxTokens = ASK_MAX_TOKENS, signal }) {
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  let res;
  try {
    res = await fetch(`${url}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        stream: true,
        ...(temperature != null ? { temperature } : {}),
        // Reasoning models (Qwen 3.x) think for many seconds first; too slow at the table.
        ...(think ? {} : { reasoning_effort: 'none' }),
        messages: [
          { role: 'system', content: [system, stable, story].filter(Boolean).join('\n\n') },
          { role: 'user', content: volatile },
        ],
      }),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) return;
    if (err?.code === 'MODEL_TIMEOUT') throw new AssistantError('The local model server did not answer for 30 minutes. Restart Ollama (or your server) and try again.', 504);
    throw new AssistantError(`Could not reach the local model server at ${url}. Is Ollama (or your server) running?`, 503);
  }
  if (res.status === 401 || res.status === 403) throw new AssistantError('The model server rejected the key. Check ASSISTANT_LLM_KEY.', 503);
  if (res.status === 404) {
    throw new AssistantError(`Model "${model}" is not on the model server. For Ollama run "ollama pull ${model}", or set the model name in .env.`, 503);
  }
  if (!res.ok) throw new AssistantError(`Model server error ${res.status}.`, 502);
  if (!res.body) return;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = (line) => {
    if (!line.startsWith('data:')) return null;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return null;
    let msg;
    try { msg = JSON.parse(data); } catch { return null; }
    if (msg?.error) throw new AssistantError('Model server error during the answer.', 502);
    const text = msg?.choices?.[0]?.delta?.content;
    return typeof text === 'string' && text ? text : null;
  };
  try {
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch {
        if (signal?.aborted) return;
        throw new AssistantError('The model server stream was interrupted.', 502);
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const text = parse(buffer.slice(0, nl).replace(/\r$/, ''));
        buffer = buffer.slice(nl + 1);
        if (text) yield text;
      }
    }
    const tail = parse(buffer.trim());
    if (tail) yield tail;
  } finally {
    try { await reader.cancel(); } catch { /* already closed */ }
  }
}

async function openAiHealth({ url, apiKey, fetch }) {
  try {
    const res = await fetch(`${url}/models`, { headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {}, signal: AbortSignal.timeout(5000) });
    try { await res.body?.cancel?.(); } catch { /* nothing to free */ }
    return res.ok ? { ok: true, detail: 'Model server reachable.' } : { ok: false, detail: `Model server answered ${res.status}.` };
  } catch {
    return { ok: false, detail: `Model server not reachable at ${url}.` };
  }
}

export function createLlm(llmConfig = {}, { spawn = nodeSpawn, fetch } = {}) {
  const { provider, apiKey, url, claudePath = 'claude', claudeArgs = [] } = llmConfig;
  if (provider === 'openai') {
    // A local model can take minutes before its first word (long summaries); the built-in fetch gives up at 5.
    const server = { url, apiKey, fetch: fetch ?? localFetch, temperature: llmConfig.temperature, think: llmConfig.think };
    return { provider, ask: (req) => withoutThinking(askOpenAi(server, req)), health: () => openAiHealth(server) };
  }
  if (provider === 'anthropic') {
    return {
      provider,
      ask: (req) => askAnthropic({ apiKey, fetch: fetch ?? globalThis.fetch }, req),
      health: async () => (apiKey ? { ok: true, detail: 'API key configured.' } : { ok: false, detail: 'ANTHROPIC_API_KEY is not set.' }),
    };
  }
  const cli = { claudePath: claudePath || 'claude', claudeArgs, spawn };
  return {
    provider,
    ask: (req) => askClaudeCode(cli, req),
    health: () => claudeCodeHealth(cli),
  };
}
