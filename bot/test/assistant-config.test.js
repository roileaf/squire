import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAssistantConfig } from '../src/assistant/config.js';
import { commands, commandsFor } from '../src/commands.js';

test('assistant config is off unless ASSISTANT=on', () => {
  for (const env of [{}, { ASSISTANT: 'off' }, { ASSISTANT: '1' }]) {
    assert.deepEqual(loadAssistantConfig(env), { enabled: false });
  }
});

test('assistant config defaults', () => {
  const c = loadAssistantConfig({ ASSISTANT: 'on' });
  assert.equal(c.enabled, true);
  assert.equal(c.stt.url, 'http://127.0.0.1:8790');
  assert.equal(c.stt.model, '');
  assert.equal(c.stt.language, '');
  assert.equal(c.stt.command, '');
  assert.equal(c.llm.provider, 'claude-code');
  assert.equal(c.llm.fast, 'haiku');
  assert.equal(c.llm.deep, 'sonnet');
  assert.equal(c.llm.claudePath, 'claude');
});

test('assistant config: anthropic needs a key', () => {
  assert.throws(() => loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'anthropic' }), /ANTHROPIC_API_KEY/);
  const c = loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'anthropic', ANTHROPIC_API_KEY: 'k' });
  assert.equal(c.llm.provider, 'anthropic');
  assert.equal(c.llm.apiKey, 'k');
});

test('assistant config: unknown provider throws', () => {
  assert.throws(() => loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'gpt' }), /claude-code\|anthropic/);
});

test('assistant config: ASSISTANT_STT_COMMAND lets the bot run the transcriber', () => {
  const c = loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_STT_COMMAND: '  "C:\\py dir\\python.exe" server.py --lang he ' });
  assert.equal(c.stt.command, '"C:\\py dir\\python.exe" server.py --lang he');
});

test('assistant config: trailing slash stripped from STT url', () => {
  const c = loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_STT_URL: 'http://stt.local:9000//' });
  assert.equal(c.stt.url, 'http://stt.local:9000');
});

test('commandsFor adds /assistant only when on', () => {
  const off = commandsFor({});
  const on = commandsFor({ ASSISTANT: 'on' });
  assert.equal(off.length, commands.length);
  assert.equal(on.length, off.length + 1);
  assert.equal(on.at(-1).name, 'assistant');
  assert.deepEqual(on.at(-1).options.map((o) => o.name), ['optout', 'optin']);
});

test('assistant config: anthropic defaults to API model ids', () => {
  const c = loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'anthropic', ANTHROPIC_API_KEY: 'k' });
  assert.equal(c.llm.fast, 'claude-haiku-5-5');
  assert.equal(c.llm.deep, 'claude-sonnet-5-5');
});

test('assistant config: anthropic maps CLI aliases to API model ids', () => {
  const base = { ASSISTANT: 'on', ASSISTANT_LLM: 'anthropic', ANTHROPIC_API_KEY: 'k' };
  const c = loadAssistantConfig({ ...base, ASSISTANT_MODEL_FAST: 'sonnet', ASSISTANT_MODEL_DEEP: 'opus' });
  assert.equal(c.llm.fast, 'claude-sonnet-5-5');
  assert.equal(c.llm.deep, 'claude-opus-5-5');
  assert.equal(loadAssistantConfig({ ...base, ASSISTANT_MODEL_FAST: 'haiku' }).llm.fast, 'claude-haiku-5-5');
  assert.equal(loadAssistantConfig({ ...base, ASSISTANT_MODEL_FAST: 'claude-x-1' }).llm.fast, 'claude-x-1');
});

test('assistant config: claude-code keeps aliases', () => {
  const c = loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_MODEL_FAST: 'opus' });
  assert.equal(c.llm.fast, 'opus');
  assert.equal(c.llm.deep, 'sonnet');
});

test('assistant config: malformed STT url throws', () => {
  assert.throws(() => loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_STT_URL: 'not a url' }), /ASSISTANT_STT_URL/);
});

test('assistant config: openai provider points at a local server by default', () => {
  const c = loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'openai' });
  assert.equal(c.llm.provider, 'openai');
  assert.equal(c.llm.url, 'http://127.0.0.1:11434/v1');
  assert.equal(c.llm.fast, 'gemma3:12b');
  assert.equal(c.llm.deep, 'gemma3:12b');
  const d = loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'openai', ASSISTANT_LLM_URL: 'http://box:1234/v1/', ASSISTANT_LLM_KEY: 'k', ASSISTANT_MODEL_DEEP: 'qwen3:14b' });
  assert.equal(d.llm.url, 'http://box:1234/v1');
  assert.equal(d.llm.apiKey, 'k');
  assert.equal(d.llm.deep, 'qwen3:14b');
  assert.throws(() => loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'openai', ASSISTANT_LLM_URL: 'nope' }), /ASSISTANT_LLM_URL/);
});

test('assistant config: no summary override by default', () => {
  assert.equal(loadAssistantConfig({ ASSISTANT: 'on' }).summary, null);
});

test('assistant config: summary can use its own local model, chunked', () => {
  const c = loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_SUMMARY_LLM: 'openai', ASSISTANT_SUMMARY_MODEL: 'squire-gemma' });
  assert.equal(c.llm.provider, 'claude-code');
  assert.equal(c.summary.llm.provider, 'openai');
  assert.equal(c.summary.llm.url, 'http://127.0.0.1:11434/v1');
  assert.equal(c.summary.model, 'squire-gemma');
  assert.equal(c.summary.chunkChars, 12000);
  const d = loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_SUMMARY_LLM: 'openai', ASSISTANT_SUMMARY_URL: 'http://lm:1/v1', ASSISTANT_SUMMARY_CHUNK_CHARS: '5000' });
  assert.equal(d.summary.llm.url, 'http://lm:1/v1');
  assert.equal(d.summary.model, 'gemma3:12b');
  assert.equal(d.summary.chunkChars, 5000);
  assert.throws(() => loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_SUMMARY_LLM: 'gpt' }), /ASSISTANT_SUMMARY_LLM/);
});

test('assistant config: local models default to a low temperature', () => {
  assert.equal(loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'openai' }).llm.temperature, 0.2);
  assert.equal(loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'openai', ASSISTANT_LLM_TEMPERATURE: '0.6' }).llm.temperature, 0.6);
  assert.equal(loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_SUMMARY_LLM: 'openai' }).summary.llm.temperature, 0.2);
  assert.equal(loadAssistantConfig({ ASSISTANT: 'on' }).llm.temperature, undefined);
});

test('assistant config: ASSISTANT_LLM_THINK=on lets local models think', () => {
  assert.equal(loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'openai' }).llm.think, false);
  assert.equal(loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'openai', ASSISTANT_LLM_THINK: 'on' }).llm.think, true);
});

test('assistant config: no fast-tier override by default', () => {
  assert.equal(loadAssistantConfig({ ASSISTANT: 'on' }).fast, null);
});

test('assistant config: Fast answers can use their own local model', () => {
  const c = loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_FAST_LLM: 'openai', ASSISTANT_FAST_MODEL: 'squire-gemma' });
  assert.equal(c.llm.provider, 'claude-code');
  assert.equal(c.fast.llm.provider, 'openai');
  assert.equal(c.fast.llm.url, 'http://127.0.0.1:11434/v1');
  assert.equal(c.fast.llm.temperature, 0.2);
  assert.equal(c.fast.model, 'squire-gemma');
  assert.equal(loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_FAST_LLM: 'openai', ASSISTANT_FAST_URL: 'http://lm:1/v1' }).fast.llm.url, 'http://lm:1/v1');
  assert.throws(() => loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_FAST_LLM: 'gpt' }), /ASSISTANT_FAST_LLM/);
});

test('assistant config: the folders whose Claude conversations Foundry may continue', () => {
  const at = (v, extra) => loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_CLAUDE_FOLDERS: v, ...extra }).claudeFolders;
  const a = process.platform === 'win32' ? 'C:\\Games\\Kingmaker' : '/games/kingmaker';
  const b = process.platform === 'win32' ? 'D:/Notes' : '/notes';
  assert.deepEqual(at(undefined), []);
  assert.deepEqual(at(` ${a} ; "${b}";`), [a, b]);
  assert.throws(() => at('Kingmaker'), /ASSISTANT_CLAUDE_FOLDERS.*full path/);
  // Only Claude Code can resume its conversations.
  assert.deepEqual(at(a, { ASSISTANT_LLM: 'anthropic', ANTHROPIC_API_KEY: 'k' }), []);
});

test('assistant config: Deep in a Claude conversation uses opus unless set', () => {
  assert.equal(loadAssistantConfig({ ASSISTANT: 'on' }).llm.chat, 'opus');
  assert.equal(loadAssistantConfig({ ASSISTANT: 'on', ASSISTANT_MODEL_CHAT: 'sonnet' }).llm.chat, 'sonnet');
});
