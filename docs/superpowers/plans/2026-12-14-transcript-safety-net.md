# Transcript Safety Net Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The live-assistant transcript survives bot restarts and failed summaries, so the GM can summarise again from the assistant window; it is deleted on approve, Clear, opt-out (own lines) or 7 days after the newest line.

**Architecture:** `createTranscript` gains optional persistence to one JSON file in the bot's data dir (atomic, debounced writes, corrupt file moved aside). The service stops clearing on summary/stop; the Foundry approve button calls `/stop` then the existing `/clear`.

**Tech Stack:** Node 24 ESM, `node:test`, existing `writeFileAtomic` (`bot/src/fs-atomic.js`), Foundry ApplicationV2.

**Spec:** `docs/superpowers/specs/2026-12-14-transcript-safety-net-design.md`

## Global Constraints

- File: `<dataDir>/assistant-transcripts.json`, shape `{ "<world>": [{ userId, name, text, at }] }`. Never logged.
- Age limit: a world is dropped when its newest line is older than 7 days (`7 * 24 * 3600_000` ms). No per-line pruning.
- Writes: debounced 3000 ms after `add`; immediate on `clear` and `removeUser`; `flush()` writes now.
- A corrupt file: renamed to `assistant-transcripts.json.corrupt-<ms>`, bot starts empty, one `console.warn` without transcript text.
- Without `dataDir` (tests, old callers) the store behaves as in memory only.
- Summary never clears the transcript; `stop` never clears it.
- Public repo: no real Discord ids in tests or docs.

## Review Focus

- Bot killed mid-debounce: at most the last 3 s of lines lost; file never half-written (atomic rename).
- `removeUser` (opt-out) must reach the file immediately, not after the debounce.
- A world idle > 7 days is gone after restart even if never touched again (prune on load).
- Approve while not listening must still clear (old flow relied on `/stop`, which is a no-op then).
- New module with an old bot: `/clear` exists there, so approve still works.

---

### Task 1: Persistent transcript store

**Files:**
- Modify: `bot/src/assistant/transcript.js`
- Modify: `bot/src/assistant/index.js` (pass `dataDir`, `await` creation)
- Test: `bot/test/assistant-transcript.test.js`

**Interfaces:**
- Produces: `createTranscript({ dataDir?, maxAgeMs = 7 days, now, debounceMs = 3000 })` → **Promise** of the store when `dataDir` is given; keep a sync `createTranscript()` path for no `dataDir` (return the store directly) so existing callers/tests stay sync. Store adds `flush(): Promise<void>`.

- [ ] **Step 1: Failing tests** (temp dir via `mkdtempSync`):
  - `lines are saved to disk and come back after a restart`: add 2 lines, `await flush()`, new store on same dir → `lines('w1')` texts equal.
  - `a world whose newest line is older than 7 days is dropped on load`: write file by hand with `at = now - 8 days`; load → `lines('w1')` empty, and file no longer contains `w1` after `flush()`.
  - `a long session keeps its first lines (no per-line pruning)`: lines at `now - 10h` and `now` → both kept.
  - `clear and removeUser reach the file without flush`: after `clear('w1')` / `removeUser(U)`, read file → gone (await a tick: those writes are awaited by returning a promise; make `clear`/`removeUser` return the write promise while keeping their current return values available — `removeUser` keeps returning the count synchronously; expose the pending write via `flush()`). Test: call, then `await flush()`, read file.
  - `a corrupt file is moved aside and the store starts empty`.
- [ ] **Step 2:** `node --test test/assistant-transcript.test.js` → FAIL (no persistence).
- [ ] **Step 3:** Implement. Load (prune by newest line) → in-memory Map as today; `schedule()` debounce timer (`unref()`); `persist()` chains `writeFileAtomic` like `optout.js`; `clear`/`removeUser` call `persist()` now. Update the doc comment ("In-memory … never persisted" → persisted per this design).
- [ ] **Step 4:** Run file → PASS; run `npm test` in `bot` → all pass (fix any test relying on 6 h per-line pruning to the new rule).
- [ ] **Step 5:** Wire `index.js`: `transcript: await createTranscript({ dataDir })`. Commit `feat(assistant): save the transcript to disk until the summary is saved`.

### Task 2: Summary and stop no longer clear; notices

**Files:**
- Modify: `bot/src/assistant/service.js` (`stop`, `summary` finally, `consentNotice`, drop `summarised` flag if unused)
- Test: `bot/test/assistant-service.test.js`

- [ ] **Step 1:** Change tests to the new rule:
  - `stop after a finished summary (End session, then save) clears the transcript` → rename `stop after a finished summary keeps the transcript until it is cleared`; expect 1 line after stop, 0 after `assistant.clear('w1')`.
  - `summary before stop keeps the transcript until it returns` → after release, still 1 line.
  - `a summary from an old session clears after re-listen…` and `concurrent summaries keep the transcript until the last one returns` → expect the transcript kept.
  - New: `a summary while not listening keeps the transcript, so it can be summarised again` → stop, summary twice, both succeed, lines intact.
  - New: consent notice mentions it is kept until the session summary is saved, at most 7 days (assert `/7 days/` and not `/deleted when the session ends/`).
- [ ] **Step 2:** Run → FAIL on those.
- [ ] **Step 3:** Remove clearing from `stop` and `summary`; remove `summarised`/`summaryPending` bookkeeping if nothing else reads it; new notice text: "…for the GM only; no audio is recorded, and the text is kept on the GM's computer until the session summary is saved (at most 7 days)."
- [ ] **Step 4:** `npm test` in `bot` → all pass. Commit `feat(assistant): keep the transcript until the GM saves the summary`.

### Task 3: Approve clears from Foundry; docs

**Files:**
- Modify: `scripts/assistant-app.js` (`#onApproveSummary` only — the file has unrelated uncommitted edits from another session; stage only this hunk)
- Modify: `bot/README.md` privacy line, `CHANGELOG.md` Unreleased

- [ ] **Step 1:** `#onApproveSummary`: after `/stop`, `await botRequest('POST', '/api/assistant/clear', { world: world() })` (saving the summary deletes the transcript — GM confirmed 2026-12-14).
- [ ] **Step 1b: Clear becomes "New session"** (GM request 2026-12-14): in `templates/assistant-status.hbs` move the button out of the listening-only bar so it shows whenever `lines.length` (listening or not); icon `fa-file-circle-plus`; `lang/en.json` key `ClearTranscript` → "New session: delete the saved transcript and start fresh" (and other lang files that have the key). `#onClearTranscript` asks first with `foundry.applications.api.DialogV2.confirm` (new key `NewSessionConfirm`: "Delete the current transcript and start a new session? This can't be undone."), and on yes also clears the answer and summary draft as well as usage. Testable part: none beyond the root suite (UI glue); verify in Foundry by hand.
- [ ] **Step 2:** README privacy line and CHANGELOG bullet per the spec wording (mention New session).
- [ ] **Step 3:** Root `npm run test` → all pass.
- [ ] **Step 4:** Commit with only the approve hunk of `assistant-app.js` (`git diff` → hand-cut patch → `git apply --cached`). Message `feat(assistant): saving the summary clears the saved transcript`.
- [ ] **Step 5:** Deploy (copy changed bot files + `llm.js`/`local-fetch.js` from the timeout fix; restart bot — only with the user's OK) and confirm `assistant-transcripts.json` appears after listening.
