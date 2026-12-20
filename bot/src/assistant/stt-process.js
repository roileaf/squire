import { spawn as nodeSpawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** Splits a command line on spaces, keeping "double-quoted parts" whole (Windows paths with spaces). */
export function parseCommand(str) {
  const out = [];
  for (const m of String(str ?? '').matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]);
  return out;
}

/** Kills a process and everything it started (a Windows venv python is a launcher with a child). */
export function killTree(pid, { spawn = nodeSpawn, platform = process.platform } = {}) {
  return new Promise((resolve) => {
    if (platform === 'win32') {
      const k = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.once('exit', () => resolve());
      k.once('error', () => resolve());
      return;
    }
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
    resolve();
  });
}

function fileLog(logFile) {
  if (!logFile) return () => {};
  let stream = null;
  return (text) => {
    try {
      if (!stream) {
        mkdirSync(dirname(logFile), { recursive: true });
        stream = createWriteStream(logFile, { flags: 'a' });
        stream.on('error', () => {});
      }
      stream.write(text);
    } catch {
      // A log we can't write never stops the transcriber.
    }
  };
}

/**
 * Runs the local transcriber (whisper) as a child of the bot: starts it, starts it again 30 s after it exits
 * unexpectedly, and stops the whole process tree on request. The command comes only from the bot's .env.
 *
 * States: stopped; loading (process up, /health not answering yet); running; waiting (gone, start pending);
 * external (a transcriber started elsewhere already answers, so none is started; checked again later).
 */
export function createSttProcess({
  command,
  health,
  logFile = '',
  writeLog = fileLog(logFile),
  spawn = nodeSpawn,
  killTree: kill = killTree,
  timers = { setTimeout, clearTimeout },
  restartDelayMs = 30_000,
  pollMs = 2_000,
}) {
  const [exe, ...args] = parseCommand(command);
  let child = null;
  let up = false;
  let wanted = false;
  let external = false;
  let launching = false;
  let restartTimer = null;
  let pollTimer = null;
  // Bumped by stop(), so work that started before it (a health check in flight) does nothing afterwards.
  let generation = 0;

  const line = (text) => writeLog(`=== ${new Date().toISOString().slice(0, 19)} ${text}\n`);
  const unref = (id) => id?.unref?.() ?? id;

  function clearTimers() {
    if (restartTimer) timers.clearTimeout(restartTimer);
    if (pollTimer) timers.clearTimeout(pollTimer);
    restartTimer = null;
    pollTimer = null;
  }

  function later(fn, ms) {
    return unref(timers.setTimeout(fn, ms));
  }

  function scheduleStart(ms) {
    restartTimer = later(() => {
      restartTimer = null;
      return launch();
    }, ms);
  }

  function gone(reason, my) {
    if (child !== my) return;
    child = null;
    up = false;
    if (pollTimer) timers.clearTimeout(pollTimer);
    pollTimer = null;
    line(`whisper ${reason}${wanted ? `; starting again in ${Math.round(restartDelayMs / 1000)}s` : ''}`);
    if (wanted) scheduleStart(restartDelayMs);
  }

  function poll(my, gen) {
    pollTimer = later(async () => {
      pollTimer = null;
      const r = await health().catch(() => ({ up: false }));
      if (child !== my || gen !== generation) return;
      if (r?.up) up = true;
      else poll(my, gen);
    }, pollMs);
  }

  async function launch() {
    if (child || launching || !wanted) return;
    launching = true;
    const gen = generation;
    try {
      const already = await health().catch(() => ({ up: false }));
      if (gen !== generation || !wanted) return;
      if (already?.up) {
        if (!external) line('a transcriber is already answering; not starting another');
        external = true;
        scheduleStart(restartDelayMs);
        return;
      }
      external = false;
      line('starting whisper');
      let c;
      try {
        c = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONUNBUFFERED: '1' } });
      } catch (err) {
        child = {};
        gone(`could not start (${err?.code ?? err?.message ?? 'error'})`, child);
        return;
      }
      child = c;
      c.stdout?.on('data', (d) => writeLog(d));
      c.stderr?.on('data', (d) => writeLog(d));
      c.once('error', (err) => gone(`could not start (${err?.code ?? 'error'})`, c));
      c.once('exit', (code) => gone(`exited (${code})`, c));
      poll(c, gen);
    } finally {
      launching = false;
    }
  }

  const api = {
    state() {
      if (child) return up ? 'running' : 'loading';
      if (external) return 'external';
      if (restartTimer || launching) return 'waiting';
      return 'stopped';
    },

    /** Starts it (now, even if a start was pending). Safe to call while it runs. */
    async start() {
      wanted = true;
      if (child || launching) return;
      if (restartTimer) timers.clearTimeout(restartTimer);
      restartTimer = null;
      await launch();
    },

    /** Stops it and everything it started; no restart follows. */
    async stop() {
      wanted = false;
      external = false;
      generation += 1;
      clearTimers();
      const c = child;
      child = null;
      up = false;
      if (c?.pid) {
        line('stopping whisper');
        await kill(c.pid);
      }
    },

    async restart() {
      await api.stop();
      await api.start();
    },
  };
  return api;
}
