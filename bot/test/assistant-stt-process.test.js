import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createSttProcess, parseCommand } from '../src/assistant/stt-process.js';

const flush = () => new Promise((r) => setImmediate(r));

/** Hand-run timers: `run()` fires everything due, in order. */
function fakeTimers() {
  let next = 1;
  const pending = new Map();
  return {
    setTimeout: (fn, ms) => { const id = next++; pending.set(id, { fn, ms }); return id; },
    clearTimeout: (id) => { pending.delete(id); },
    delays: () => [...pending.values()].map((t) => t.ms),
    async run() {
      const due = [...pending.entries()];
      pending.clear();
      for (const [, t] of due) await t.fn();
      await flush();
    },
  };
}

function rig({ healthy = false, spawnThrows = false } = {}) {
  const children = [];
  const killed = [];
  const logs = [];
  const timers = fakeTimers();
  const h = { up: healthy };
  const spawn = (exe, args, opts) => {
    if (spawnThrows) throw Object.assign(new Error('nope'), { code: 'ENOENT' });
    const c = new EventEmitter();
    c.pid = 1000 + children.length;
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    c.exe = exe;
    c.args = args;
    c.opts = opts;
    children.push(c);
    return c;
  };
  const proc = createSttProcess({
    command: '"C:\\Some Dir\\python.exe" server.py --model m --lang he',
    health: async () => ({ up: h.up }),
    spawn,
    killTree: async (pid) => { killed.push(pid); },
    writeLog: (s) => logs.push(String(s)),
    timers,
    restartDelayMs: 30_000,
    pollMs: 2_000,
  });
  return { proc, children, killed, logs, timers, h };
}

test('parseCommand keeps quoted parts whole', () => {
  assert.deepEqual(parseCommand('"C:\\A B\\py.exe" s.py --x "two words"  y'), ['C:\\A B\\py.exe', 's.py', '--x', 'two words', 'y']);
  assert.deepEqual(parseCommand('   '), []);
});

test('start spawns the command once, hidden, with its arguments', async () => {
  const r = rig();
  await r.proc.start();
  await r.proc.start();
  assert.equal(r.children.length, 1);
  assert.equal(r.children[0].exe, 'C:\\Some Dir\\python.exe');
  assert.deepEqual(r.children[0].args, ['server.py', '--model', 'm', '--lang', 'he']);
  assert.equal(r.children[0].opts.windowsHide, true);
  assert.equal(r.proc.state(), 'loading');
});

test('loading turns into running once /health answers', async () => {
  const r = rig();
  await r.proc.start();
  await r.timers.run();
  assert.equal(r.proc.state(), 'loading');
  r.h.up = true;
  await r.timers.run();
  assert.equal(r.proc.state(), 'running');
});

test('the process output goes to the log', async () => {
  const r = rig();
  await r.proc.start();
  r.children[0].stdout.write('listening on 127.0.0.1:8790\n');
  await flush();
  assert.ok(r.logs.some((l) => l.includes('listening on')));
  assert.ok(r.logs.some((l) => l.includes('starting whisper')));
});

test('an unexpected exit waits 30 s, then starts it again', async () => {
  const r = rig();
  await r.proc.start();
  r.children[0].emit('exit', 1);
  assert.equal(r.proc.state(), 'waiting');
  assert.ok(r.timers.delays().includes(30_000));
  await r.timers.run();
  assert.equal(r.children.length, 2);
  assert.equal(r.proc.state(), 'loading');
});

test('stop while waiting cancels the pending start', async () => {
  const r = rig();
  await r.proc.start();
  r.children[0].emit('exit', 1);
  await r.proc.stop();
  await r.timers.run();
  assert.equal(r.children.length, 1);
  assert.equal(r.proc.state(), 'stopped');
});

test('stop kills the whole process tree and does not restart it', async () => {
  const r = rig();
  await r.proc.start();
  await r.proc.stop();
  assert.deepEqual(r.killed, [1000]);
  r.children[0].emit('exit', 1);
  await r.timers.run();
  assert.equal(r.children.length, 1);
  assert.equal(r.proc.state(), 'stopped');
});

test('restart while loading leaves exactly one process', async () => {
  const r = rig();
  await r.proc.start();
  await r.proc.restart();
  assert.deepEqual(r.killed, [1000]);
  assert.equal(r.children.length, 2);
  r.children[0].emit('exit', 1);
  await r.timers.run();
  assert.equal(r.children.length, 2);
  assert.equal(r.proc.state(), 'loading');
});

test('a command that cannot start does not throw and retries later', async () => {
  const r = rig({ spawnThrows: true });
  await r.proc.start();
  assert.equal(r.proc.state(), 'waiting');
  assert.ok(r.logs.some((l) => /could not start/.test(l)));
});

test('a spawn error event counts as gone', async () => {
  const r = rig();
  await r.proc.start();
  r.children[0].emit('error', Object.assign(new Error('x'), { code: 'ENOENT' }));
  r.children[0].emit('exit', -4058);
  assert.equal(r.proc.state(), 'waiting');
  await r.timers.run();
  assert.equal(r.children.length, 2);
});

test('a transcriber already answering (started elsewhere) is left alone', async () => {
  const r = rig({ healthy: true });
  await r.proc.start();
  assert.equal(r.children.length, 0);
  assert.equal(r.proc.state(), 'external');
  r.h.up = false;
  await r.timers.run();
  assert.equal(r.children.length, 1);
});
