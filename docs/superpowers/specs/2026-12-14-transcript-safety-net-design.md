# Transcript safety net — design

Short design (small change), approved 2026-12-14.

## Why

A session's transcript lived only in the bot's memory. On 2026-12-13 the local summary failed (Node's
5-minute fetch limit, fixed separately) and the next bot restart wiped the transcript, so the
session could not be summarised at all. The GM wants a transcript that did not get summarised, or
whose summary failed, to stay available so End session can be pressed again from the assistant window.

## Goals

- The transcript survives a bot restart or crash.
- The GM can summarise (again) from the assistant window while the bot is not listening, as many
  times as needed, with the local model or Claude.
- Nothing is deleted until the GM approves the summary, presses Clear, or the age limit passes.

## Non-goals / anti-goals

- No archive: old sessions are not kept for later reading or search.
- No audio, ever. Text only, never logged.
- Not in the Foundry Data folder, the repo, or the release zip.

## Approaches

1. **Safety net (picked):** the file only bridges restarts/failures; deleted on approve, Clear, or
   7 days after the newest line.
2. Archive: every session kept for re-summarising or searching later. Rejected by the GM: a lasting
   record of what players said.

Storage shape (my call): one JSON file for all worlds, `assistant-transcripts.json` in the bot's
data dir (same pattern as `assistant-optout.json`: atomic write, a corrupt file is moved aside and
the bot starts empty). Writes are debounced (a few seconds) during listening, immediate on
clear / opt-out removal. A file per world was rejected: world ids would need escaping for file names
and there are only a few worlds.

## Behaviour

- Saved: each world's lines `{ userId, name, text, at }`.
- Loaded at bot start; worlds whose newest line is older than 7 days are dropped on load and on add.
- Age limit: 7 days after the world's newest line (my call, so a failed summary can be retried the
  next day). Replaces the old per-line 6-hour pruning.
- Summary no longer clears the transcript (the old "finished while not listening clears at once"
  path lost it before approval). Stop no longer clears it either.
- Approve (Save to notes) in the Foundry window: `/stop`, then `/clear`. `/clear` already exists in
  older bots, so a new module works with an old bot.
- The Clear button becomes **New session**: shown whenever there is a transcript (listening or not),
  asks for confirmation, deletes the saved transcript and resets the answer box, summary draft and usage.
- `/assistant optout` removes the player's lines from memory and the file (already removes from memory).
- Consent notice and README privacy line: the text is kept on the GM's PC until the session summary
  is saved, at most 7 days.

## Left to the builder

- Debounce length, file name details, test layout.
