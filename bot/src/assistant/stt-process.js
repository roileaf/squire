import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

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

/** Whether `pid` is still a running program with this image name (so a reused pid is never killed). */
export function isProgram(pid, imageName, { spawn = nodeSpawn, platform = process.platform } = {}) {
  return new Promise((resolve) => {
    if (platform !== 'win32') {
      try {
        process.kill(pid, 0);
        resolve(true);
      } catch {
        resolve(false);
      }
      return;
    }
    let out = '';
    const p = spawn('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true });
    p.stdout?.on('data', (d) => { out += d; });
    p.once('error', () => resolve(false));
    p.once('exit', () => resolve(out.toLowerCase().startsWith(`"${String(imageName).toLowerCase()}"`)));
  });
}

// The bot's own secrets never reach the transcriber.
const SECRET = /(TOKEN|SECRET|PASSWORD|APIKEY|_KEY$|^KEY$)/i;
function childEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!SECRET.test(k)) env[k] = v;
  env.PYTHONUNBUFFERED = '1';
  return env;
}

function fileLog(logFile) {
  if (!logFile) return () => {};
  return (text) => {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.appendFileSync(logFile, text);
    } catch {
      // A log we can't write never stops the transcriber.
    }
  };
}

/** The child writes straight into the log file, so its output survives the bot dying (pipes would break). */
function fileOut(logFile) {
  return () => {
    if (!logFile) return 'ignore';
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      return fs.openSync(logFile, 'a');
    } catch {
      return 'ignore';
    }
  };
}

function closeFd(fd) {
  if (typeof fd !== 'number') return;
  try {
    fs.closeSync(fd);
  } catch {
    // Already closed.
  }
}

/** Remembers the running transcriber's pid, so a bot that was killed outright can clean up after itself. */
function pidStore(file) {
  if (!file) return { read: () => null, write: () => {}, clear: () => {} };
  return {
    read: () => {
      try {
        const n = Number.parseInt(fs.readFileSync(file, 'utf8'), 10);
        return n > 0 ? n : null;
      } catch {
        return null;
      }
    },
    write: (pid) => {
      try {
        fs.writeFileSync(file, String(pid));
      } catch {
        // Best effort.
      }
    },
    clear: () => fs.rmSync(file, { force: true }),
  };
}

/**
 * Runs the local transcriber (whisper) as a child of the bot: starts it, starts it again 30 s after it exits
 * unexpectedly, and stops the whole process tree on request. The command comes only from the bot's .env.
 *
 * States: stopped; loading (starting, or process up and /health not answering yet); running; waiting (gone, start
 * pending); external (a transcriber started elsewhere already answers, so none is started; checked again later).
 */
export function createSttProcess({
  command,
  health,
  logFile = '',
  writeLog = fileLog(logFile),
  openOut = fileOut(logFile),
  closeOut = closeFd,
  pidFile = pidStore(logFile ? path.join(path.dirname(logFile), 'whisper.pid') : ''),
  spawn = nodeSpawn,
  killTree: kill = killTree,
  isOurs,
  timers = { setTimeout, clearTimeout },
  restartDelayMs = 30_000,
  pollMs = 2_000,
  stopWaitMs = 10_000,
}) {
  const [exe, ...args] = parseCommand(command);
  const ours = isOurs ?? ((pid) => isProgram(pid, path.basename(exe ?? '')));
  let child = null;
  let childExit = null;
  let up = false;
  let wanted = false;
  let external = false;
  let launching = null;
  let restartTimer = null;
  let pollTimer = null;
  // Bumped by stop(), so work that started before it (a health check in flight) does nothing afterwards.
  let generation = 0;
  // start/stop/restart run one at a time, in the order they were asked for.
  let queue = Promise.resolve();
  const serial = (fn) => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  const line = (text) => writeLog(`=== ${new Date().toISOString().slice(0, 19)} ${text}\n`);
  const later = (fn, ms) => {
    const id = timers.setTimeout(fn, ms);
    id?.unref?.();
    return id;
  };

  function clearTimers() {
    if (restartTimer) timers.clearTimeout(restartTimer);
    if (pollTimer) timers.clearTimeout(pollTimer);
    restartTimer = null;
    pollTimer = null;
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
    pidFile.clear();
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

  /** A whisper a killed bot left behind (its pid saved) is stopped, if that pid is still whisper. */
  async function stopLeftover() {
    const old = pidFile.read();
    if (!old) return false;
    pidFile.clear();
    if (!(await ours(old).catch(() => false))) return false;
    line(`stopping a whisper left from before (pid ${old})`);
    await kill(old);
    return true;
  }

  function launch({ fresh = false } = {}) {
    if (child || launching || !wanted) return launching ?? Promise.resolve();
    launching = (async () => {
      const gen = generation;
      // Only a transcriber we didn't just stop ourselves can be "already answering".
      const cleaned = await stopLeftover();
      if (!fresh && !cleaned) {
        const already = await health().catch(() => ({ up: false }));
        if (gen !== generation || !wanted) return;
        if (already?.up) {
          if (!external) line('a transcriber is already answering; not starting another');
          external = true;
          scheduleStart(restartDelayMs);
          return;
        }
      }
      if (gen !== generation || !wanted) return;
      external = false;
      line('starting whisper');
      const out = openOut();
      let c;
      try {
        c = spawn(exe, args, { windowsHide: true, stdio: ['ignore', out, out], env: childEnv() });
      } catch (err) {
        child = {};
        gone(`could not start (${err?.code ?? err?.message ?? 'error'})`, child);
        return;
      } finally {
        closeOut(out);
      }
      child = c;
      childExit = new Promise((resolve) => c.once('exit', resolve));
      if (c.pid) pidFile.write(c.pid);
      c.once('error', (err) => gone(`could not start (${err?.code ?? 'error'})`, c));
      c.once('exit', (code) => gone(`exited (${code})`, c));
      poll(c, gen);
    })().finally(() => {
      launching = null;
    });
    return launching;
  }

  async function doStart(opts) {
    wanted = true;
    if (launching) await launching;
    if (child) return;
    if (restartTimer) timers.clearTimeout(restartTimer);
    restartTimer = null;
    await launch(opts);
  }

  async function doStop() {
    wanted = false;
    external = false;
    generation += 1;
    clearTimers();
    // A start already under way either bails (new generation) or has spawned; then the kill below gets it.
    if (launching) await launching;
    const c = child;
    const exited = childExit;
    child = null;
    up = false;
    pidFile.clear();
    if (!c?.pid) return;
    line('stopping whisper');
    let cap;
    const waited = Promise.race([exited, new Promise((r) => { cap = later(r, stopWaitMs); })]);
    await kill(c.pid);
    // Wait for it to be gone, so a restart doesn't find the old one still answering.
    await waited;
    timers.clearTimeout(cap);
  }

  return {
    state() {
      if (child) return up ? 'running' : 'loading';
      if (launching) return 'loading';
      if (external) return 'external';
      if (restartTimer) return 'waiting';
      return 'stopped';
    },
    /** Starts it (now, even if a start was pending). Safe to call while it runs. */
    start: () => serial(() => doStart()),
    /** Stops it and everything it started; no restart follows. */
    stop: () => serial(() => doStop()),
    restart: () => serial(async () => {
      await doStop();
      await doStart({ fresh: true });
    }),
  };
}
