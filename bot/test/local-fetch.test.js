import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { localFetch } from '../src/assistant/local-fetch.js';
import { createLlm } from '../src/assistant/llm.js';

/** A local server for one test; handler(req, res) answers. Resolves to { url, close }. */
function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) });
    });
  });
}

test('localFetch posts the body and streams the reply, even when the headers come late', async () => {
  let got = '';
  const srv = await serve((req, res) => {
    req.on('data', (c) => { got += c; });
    req.on('end', () => setTimeout(() => {
      res.writeHead(201, { 'content-type': 'text/plain' });
      res.write('one ');
      res.end('two');
    }, 300));
  });
  try {
    const res = await localFetch(`${srv.url}/x`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' });
    assert.equal(res.status, 201);
    assert.equal(res.ok, true);
    assert.equal(got, '{"a":1}');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    assert.equal(text, 'one two');
  } finally {
    await srv.close();
  }
});

test('localFetch rejects when the server is not there, and when the signal aborts', async () => {
  const srv = await serve(() => { /* never answers */ });
  const { url } = srv;
  try {
    const controller = new AbortController();
    const pending = localFetch(`${url}/slow`, { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending);
  } finally {
    await srv.close();
  }
  await assert.rejects(localFetch(`${url}/gone`));
});

test('localFetch gives up on a server that goes silent for longer than its timeout', async () => {
  const srv = await serve(() => { /* accepts, never answers */ });
  try {
    await assert.rejects(localFetch(`${srv.url}/stuck`, { timeoutMs: 50 }), { code: 'MODEL_TIMEOUT' });
  } finally {
    await srv.close();
  }
});

test('a model server that never answers ends the ask with a clear error, not a hang', async () => {
  const srv = await serve(() => { /* accepts, never answers */ });
  try {
    const llm = createLlm({ provider: 'openai', url: srv.url }, { fetch: (url, opts) => localFetch(url, { ...opts, timeoutMs: 50 }) });
    await assert.rejects(async () => { for await (const _ of llm.ask({ system: 's', volatile: 'v', model: 'm' })) { /* none */ } }, /did not answer/);
  } finally {
    await srv.close();
  }
});

test('a local model server is asked without the built-in fetch (its 5-minute wait for a reply cut long summaries off)', async () => {
  const srv = await serve((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"Summary "}}]}\n\n');
      res.end('data: {"choices":[{"delta":{"content":"text"}}]}\n\ndata: [DONE]\n\n');
    });
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => Promise.reject(new Error('built-in fetch used'));
  try {
    const llm = createLlm({ provider: 'openai', url: srv.url });
    let text = '';
    for await (const chunk of llm.ask({ system: 's', volatile: 'v', model: 'm' })) text += chunk;
    assert.equal(text, 'Summary text');
  } finally {
    globalThis.fetch = realFetch;
    await srv.close();
  }
});
