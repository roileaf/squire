import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readAssistantConfig, startAssistant } from '../src/assistant/startup.js';

const ON = { ASSISTANT: 'on' };

test('readAssistantConfig: a bad config disables the assistant instead of throwing', () => {
  const warns = [];
  const cfg = readAssistantConfig({ ASSISTANT: 'on', ASSISTANT_LLM: 'gpt' }, (m) => warns.push(m));
  assert.deepEqual(cfg, { enabled: false });
  assert.equal(warns.length, 1);
  assert.match(warns[0], /^\[squire\] Live assistant disabled: ASSISTANT_LLM must be/);
});

test('readAssistantConfig: good and off configs pass through', () => {
  assert.equal(readAssistantConfig(ON, () => assert.fail('no warn')).enabled, true);
  assert.deepEqual(readAssistantConfig({}, () => assert.fail('no warn')), { enabled: false });
});

test('startAssistant: returns null when off, without loading the runtime', async () => {
  const assistant = await startAssistant({ acfg: { enabled: false }, load: () => assert.fail('not loaded') });
  assert.equal(assistant, null);
});

test('startAssistant: a runtime failure disables the assistant and logs', async () => {
  const warns = [];
  const acfg = readAssistantConfig(ON);
  const assistant = await startAssistant({
    acfg,
    env: ON,
    load: async () => ({ createAssistantRuntime: async () => { throw new Error('opt-out store broken'); } }),
    log: () => assert.fail('no success log'),
    warn: (m) => warns.push(m),
  });
  assert.equal(assistant, null);
  assert.deepEqual(warns, ['[squire] Live assistant disabled: opt-out store broken']);
});

test('startAssistant: a failing import disables the assistant', async () => {
  const warns = [];
  const assistant = await startAssistant({
    acfg: readAssistantConfig(ON),
    load: async () => { throw new Error("Cannot find package '@discordjs/voice'"); },
    warn: (m) => warns.push(m),
  });
  assert.equal(assistant, null);
  assert.match(warns[0], /Live assistant disabled: Cannot find package/);
});

test('startAssistant: success returns the assistant and logs the host', async () => {
  const logs = [];
  const fake = { ok: true };
  let args;
  const assistant = await startAssistant({
    acfg: readAssistantConfig(ON),
    env: ON,
    client: 'client',
    dataDir: 'data',
    load: async () => ({ createAssistantRuntime: async (a) => { args = a; return { assistant: fake }; } }),
    log: (m) => logs.push(m),
    warn: () => assert.fail('no warn'),
  });
  assert.equal(assistant, fake);
  assert.deepEqual(args, { env: ON, client: 'client', dataDir: 'data' });
  assert.match(logs[0], /Live assistant on \(stt: 127\.0\.0\.1:8790, llm: claude-code\)/);
});
