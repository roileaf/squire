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

function rig({ healthy = false, spawnThrows = false, savedPid = null, ours = true } = {}) {
  const children = [];
  const killed = [];
  const logs = [];
  const timers = fakeTimers();
  const h = { up: healthy, gate: null };
  const pid = { value: savedPid, writes: [] };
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
    health: async () => {
      if (h.gate) await h.gate;
      return { up: h.up };
    },
    spawn,
    // Killing a child makes it exit, like the real thing.
    killTree: async (p) => {
      killed.push(p);
      children.find((c) => c.pid === p)?.emit('exit', 1);
    },
    writeLog: (s) => logs.push(String(s)),
    openOut: () => 77,
    closeOut: () => {},
    pidFile: {
      read: () => pid.value,
      write: (v) => { pid.value = v; pid.writes.push(v); },
      clear: () => { pid.value = null; },
    },
    isOurs: async () => ours,
    timers,
    restartDelayMs: 30_000,
    pollMs: 2_000,
  });
  return { proc, children, killed, logs, timers, h, pid };
}

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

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

test('the process writes straight to the log file (no pipes that break if the bot dies)', async () => {
  const r = rig();
  await r.proc.start();
  assert.deepEqual(r.children[0].opts.stdio, ['ignore', 77, 77]);
  assert.ok(r.logs.some((l) => l.includes('starting whisper')));
});

test('the child does not get the bot\'s secrets', async () => {
  const keep = process.env.DISCORD_TOKEN;
  process.env.DISCORD_TOKEN = 'tok';
  process.env.SQUIRE_TEST_API_KEY = 'k';
  try {
    const r = rig();
    await r.proc.start();
    const env = r.children[0].opts.env;
    assert.equal(env.DISCORD_TOKEN, undefined);
    assert.equal(env.SQUIRE_TEST_API_KEY, undefined);
    assert.equal(env.PYTHONUNBUFFERED, '1');
    assert.ok(env.PATH ?? env.Path);
  } finally {
    if (keep === undefined) delete process.env.DISCORD_TOKEN; else process.env.DISCORD_TOKEN = keep;
    delete process.env.SQUIRE_TEST_API_KEY;
  }
});

test('its pid is saved, and cleared when it stops', async () => {
  const r = rig();
  await r.proc.start();
  assert.deepEqual(r.pid.writes, [1000]);
  await r.proc.stop();
  assert.equal(r.pid.value, null);
});

test('a whisper left behind by a bot that was killed is stopped before starting a new one', async () => {
  const r = rig({ savedPid: 4242, healthy: true });
  // The leftover answers /health until it is killed.
  const kill = r.proc;
  r.h.up = true;
  const origKilled = r.killed;
  await kill.start();
  assert.deepEqual(origKilled, [4242]);
  assert.equal(r.pid.value, 1000);
});

test('a saved pid that now belongs to another program is not killed', async () => {
  const r = rig({ savedPid: 4242, ours: false });
  await r.proc.start();
  assert.deepEqual(r.killed, []);
  assert.equal(r.children.length, 1);
});

test('the first start reads as loading, not waiting', async () => {
  const r = rig();
  const gate = deferred();
  r.h.gate = gate.promise;
  const p = r.proc.start();
  await flush();
  assert.equal(r.proc.state(), 'loading');
  gate.resolve();
  await p;
});

test('restart while a start is still checking leaves it starting, not stopped', async () => {
  const r = rig();
  const gate = deferred();
  r.h.gate = gate.promise;
  const first = r.proc.start();
  await flush();
  const again = r.proc.restart();
  await flush();
  gate.resolve();
  r.h.gate = null;
  await Promise.all([first, again]);
  await flush();
  const alive = r.children.filter((c) => !r.killed.includes(c.pid));
  assert.equal(alive.length, 1);
  assert.equal(r.proc.state(), 'loading');
});

test('two restarts at once leave one process, never "external"', async () => {
  const r = rig();
  await r.proc.start();
  r.h.up = true; // the old one still answers until it exits
  await Promise.all([r.proc.restart(), r.proc.restart()]);
  assert.notEqual(r.proc.state(), 'external');
  const alive = r.children.filter((c) => !r.killed.includes(c.pid));
  assert.equal(alive.length, 1);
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
