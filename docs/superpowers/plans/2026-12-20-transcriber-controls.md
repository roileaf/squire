# Transcriber Controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Quieter transcriber warning, a Check again button, and bot-run whisper with Start/Stop/Restart from Foundry.

**Architecture:** `stt.js` counts consecutive failures and gains `check()`/`reset()`. A new `stt-process.js`
supervises an optional whisper child process. `service.js` exposes both through status and new methods; `routes.js`
adds four POST routes. The Foundry window renders the state and buttons.

**Tech Stack:** Node 22 (node:test, node:child_process), Fastify, Foundry v13 ApplicationV2 + Handlebars.

**Spec:** `docs/superpowers/specs/2026-12-20-transcriber-controls-design.md`

## Global Constraints
- Failures before warning: 3 in a row. Clip timeout: 60 000 ms. Health probe timeout: 5 000 ms. Restart delay: 30 000 ms.
- Command comes only from `ASSISTANT_STT_COMMAND`; no route accepts a command or arguments.
- Unmanaged start/stop/restart → HTTP 409 with a message naming `ASSISTANT_STT_COMMAND`.
- Logs/status never carry audio or transcript text.
- Public repo: no real IDs, tokens or paths of the user's machine in committed files (tests use fake values).

## Review Focus
1. Stop while a restart is pending must not let the pending restart start it again.
2. Bot shutdown must kill the whole whisper tree (Windows venv launcher + real python).
3. A child that fails to spawn (bad path) must not crash the bot; state goes to `waiting` and it retries.
4. Restart while loading must not leave two processes.
5. Check on an unmanaged, unreachable server reports "not answering" without throwing.

---

### Task 1: Quieter warning + check
**Files:** Modify `bot/src/assistant/stt.js`; Test `bot/test/assistant-stt.test.js`
**Produces:** `createTranscriber({ ..., timeoutMs = 60000, failAfter = 3, healthTimeoutMs = 5000 })` returning
`{ transcribe, status, check(): Promise<{up:boolean, reason?:string}>, reset() }`. `status().ok` is false only after
`failAfter` consecutive failures; `check()` that finds `/health` up calls `reset()`.
- [ ] Tests: `one failure keeps ok`, `three failures in a row clear ok`, `a success resets the count`,
  `check() up clears the warning`, `check() on a dead port reports not answering`, `default timeout is 60 s`
  (inject a fetch that records `signal` and asserts no abort before 20 s isn't practical → assert via exported
  `STT_TIMEOUT_MS === 60000`). Update older tests that expected ok=false after one failure (ruling).
- [ ] Watch fail, implement, watch pass, commit `feat(assistant): transcriber warning after 3 failures, check()`.

### Task 2: Bot runs whisper
**Files:** Create `bot/src/assistant/stt-process.js`; Modify `config.js`, `index.js` (assistant), `service.js`,
`routes.js`, `bot/src/index.js`; Tests `bot/test/assistant-stt-process.test.js`, `assistant-routes.test.js`,
`assistant-config.test.js`, `assistant-service.test.js`.
**Produces:**
- `parseCommand(str): string[]` (whitespace split, double-quoted tokens kept whole).
- `createSttProcess({ command, health, logFile, spawn, killTree, restartDelayMs = 30000, pollMs = 2000, log })`
  → `{ start(), stop(): Promise, restart(): Promise, state(): 'stopped'|'loading'|'running'|'waiting' }`.
- config: `stt.command` (trimmed string, '' when unset).
- service: `status().stt = { ...transcriber.status(), managed, process }`; `sttCheck()`; `sttControl(action)` throws
  `AssistantError(…, 409)` when unmanaged; `close()` stops the process.
- routes: `POST /api/assistant/stt/check|start|stop|restart` → `{ stt }` (check also `up`).
- [ ] Tests (fake spawn/killTree/timers): start spawns once with parsed args; exit while wanted → `waiting`, respawn
  after delay; stop during `waiting` cancels the respawn; stop kills the tree; restart kills then spawns exactly one;
  health up moves `loading`→`running`; spawn error → `waiting`, no throw; parseCommand quoting.
  Routes: 401 without auth, 409 unmanaged, check returns up. Config reads `ASSISTANT_STT_COMMAND`.
- [ ] Watch fail, implement, watch pass, full bot suite, commit `feat(assistant): bot can run the transcriber`.

### Task 3: Foundry controls
**Files:** Modify `scripts/assistant-app.js`, `scripts/lib/assistant-ui.js` (statusKey), `templates/assistant-status.hbs`,
`lang/en.json`, `styles` if needed; Test `scripts/lib/assistant-ui.test.js`.
**Consumes:** status `stt.managed`, `stt.process`; routes above.
- [ ] Test: `statusKey changes when the transcriber state changes`. Watch fail, add `stt.managed`, `stt.process` to the key.
- [ ] Actions `sttCheck`, `sttStart`, `sttStop`, `sttRestart` (busy-guarded, refresh after; check shows an info or
  warn notification). Template: transcriber row when `managed`; callout buttons. Lang keys.
- [ ] Module suite green; commit only this task's hunks (other session's work in these files stays uncommitted).
  Commit `feat(assistant): transcriber buttons in the assistant window`. CHANGELOG Unreleased + bot README line.
