# Transcriber controls — design

## Why
At a game the "transcriber isn't working" warning came up while whisper was running but slow (GPU busy with a
local model): clips took 12–20 s, one hit the bot's 20 s limit, and one failure raised the warning until the
next success. The GM had no way, from Foundry, to check whisper or to start it if it really was down.

## Goals
1. A single slow clip no longer raises the warning; the warning gets a **Check again** button.
2. The bot can run whisper itself (opt-in), restart it if it exits, and stop it on shutdown.
3. The GM can Start / Stop / Restart the transcriber from the assistant window, and see its state.

Non-goals: controlling Ollama or other model servers; changing whisper itself.
Anti-goals: Foundry must never be able to choose what command runs; nothing changes for users who don't opt in.

## Approaches considered
- Check again + less jumpy warning only — fixes the common case (slow, not down), not a crashed server.
- Restart button that kills whisper and lets the user's own supervisor script bring it back — setup-specific.
- The bot supervises whisper as a child process — most control, opt-in via `.env`.
**Picked: all three** (user). The restart button is part of the bot-run option (stop, then start).

## Decided
- Warning shows after **3 failed clips in a row**; clip time limit **60 s** (was 20 s).
- `POST /api/assistant/stt/check` probes `<STT_URL>/health` (5 s); healthy → clears the warning.
- `ASSISTANT_STT_COMMAND` in `.env` holds the full command. Unset → nothing changes and start/stop/restart answer 409.
- With it set, the bot starts whisper at bot start, restarts it **30 s** after an unexpected exit, stops it on
  bot shutdown (whole process tree), and appends its output to `logs/whisper.log`.
- States: `stopped`, `loading` (process up, /health not answering yet), `running`, `waiting` (exited, restart pending).
- Routes `POST /api/assistant/stt/{check,start,stop,restart}`, same auth as the others. Start/Restart reset the
  failure count.
- Foundry (GM-only window): a transcriber row in the status bar with its state and Start / Stop / Restart when the
  bot runs it; the warning callout gets Check again (always) and Restart (when the bot runs it).

## Left to the builder
Command-line splitting (quoted tokens), health-poll interval while loading, exact wording.

## Switchover on the user's PC (each step needs the user's OK)
Add the `.env` line, disable the "Squire Whisper" scheduled task, restart the bot.
