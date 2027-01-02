# Squire: Bot

> 📖 The [wiki](https://github.com/roileaf/squire/wiki) has the full guides: [Bot Setup](https://github.com/roileaf/squire/wiki/Bot-Setup), [GM Guide](https://github.com/roileaf/squire/wiki/GM-Guide), [Troubleshooting](https://github.com/roileaf/squire/wiki/Troubleshooting).

This bot lets players roll in Discord using their character's stats (PF2e, SF2e, D&D 5e, Draw Steel, Daggerheart), even when Foundry is closed. The Foundry module sends it a snapshot of each linked PC whenever the GM has Foundry open.

The bot has to run on something that stays on, such as a small VPS, Fly.io, Railway, a Raspberry Pi or a home server. Running it on the same PC as Foundry only works while that PC is on.

## 1. Create the Discord application

1. Go to <https://discord.com/developers/applications> and click **New Application**.
2. On the **Bot** page, click **Reset Token** and copy the token. This is `DISCORD_TOKEN`.
3. On the **General Information** page, copy the **Application ID**. This is `DISCORD_CLIENT_ID`.
4. Invite the bot to your server. Open this URL with your application ID filled in:
   `https://discord.com/oauth2/authorize?client_id=YOUR_APP_ID&scope=bot+applications.commands&permissions=274877975552`
   That number grants View Channel, Send Messages, Send Messages in Threads and Read Message History. **Reveal outcome** needs all four, because it posts a reply in the thread.
5. In Discord, turn on **User Settings → Advanced → Developer Mode**. Then right-click to copy IDs:
   - Right-click your server and choose **Copy Server ID**. This is `DISCORD_GUILD_ID`.
   - Right-click your own name and choose **Copy User ID**. This goes in `GM_DISCORD_IDS`.

## 2. Configure

> **Run the bot from a copy outside Foundry's Data folder.** Foundry serves every file in a module folder over HTTP, so a `.env` or `data/` folder left there would be downloadable by anyone who can reach your Foundry. The bot refuses to start inside a module folder.

**Windows (PowerShell):**

```powershell
robocopy "$env:LOCALAPPDATA\FoundryVTT\Data\modules\squire\bot" "$env:USERPROFILE\squire-bot" /E /XD node_modules data
cd "$env:USERPROFILE\squire-bot"
Copy-Item .env.example .env   # then fill it in: notepad .env
npm install
npm run register              # registers the slash commands in your server
npm start
```

**macOS / Linux:**

```bash
cp -r bot ~/squire-bot && cd ~/squire-bot
cp .env.example .env    # then fill it in
npm install
npm run register
npm start
```

`FOUNDRY_TOKEN` can be any long random string. Paste the same value into the module's **Bot token** setting in Foundry.

`FOUNDRY_ORIGIN` is the exact address you open Foundry at, for example `http://localhost:30000`. If people open Foundry at more than one address, list them all, separated by commas.

## 3. Point Foundry at the bot

In each world, open **Configure Settings → Squire → Set up Discord** and set these:
- **Bot URL** (e.g. `https://my-bot.example.com` or `http://localhost:8787`) and **Bot token**.
- The campaign's **Discord channels**.
- Each player's Discord user ID.

Players can run `/link` to see their ID and the channel's ID.

If Foundry is served over **https**, the bot URL has to be **https** too, because browsers block mixed content. The one exception is a bot on `http://localhost`, which browsers allow.

If you open Foundry at a public address (e.g. `https://you.duckdns.org:30000`) and the bot runs on `localhost`, Chrome may ask once to allow **local network access**. Allow it, or the first sync fails with "Can't reach the bot".

## Live GM assistant (optional)

A GM-only helper in Foundry that listens to the game's Discord voice channel and answers the GM's questions. It is off unless `ASSISTANT=on`: with it off, no voice code is loaded and there is no `/assistant` command. Full guide: the wiki's [Live Assistant](https://github.com/roileaf/squire/wiki/Live-Assistant) page.

To enable it, add to `.env` (see `.env.example`), run `npm run register` to add `/assistant`, and restart:

| Variable | Meaning |
|---|---|
| `ASSISTANT` | `on` to enable |
| `ASSISTANT_STT_URL` | Speech-to-text server, default `http://127.0.0.1:8790` |
| `ASSISTANT_STT_KEY`, `ASSISTANT_STT_MODEL` | Optional, for a cloud transcriber |
| `ASSISTANT_STT_LANGUAGE` | e.g. `he`, `en`; empty detects |
| `ASSISTANT_STT_COMMAND` | Optional. The full command that starts a local transcriber, e.g. `"C:\path\to\python.exe" C:\path\to\whisper\server.py --lang he`. Set, the bot starts it, restarts it 30 s after it exits, stops it on shutdown, writes its output to `logs/whisper.log`, and the assistant window gets Start/Stop/Restart buttons. Don't also start it another way (a scheduled task); if one is already answering, the bot leaves it alone. |
| `ASSISTANT_LLM` | `claude-code` (default), `anthropic`, or `openai` (any OpenAI-compatible server such as Ollama) |
| `ASSISTANT_LLM_URL`, `ASSISTANT_LLM_KEY` | For `openai`: server URL, default `http://127.0.0.1:11434/v1` (Ollama); key optional |
| `ASSISTANT_FAST_LLM`, `ASSISTANT_FAST_MODEL`, `ASSISTANT_FAST_URL` | Optional: quick buttons and Fast questions on another provider, e.g. `openai` + `squire-gemma`; the NPC button and Deep stay on `ASSISTANT_LLM`. The GM can switch this and the summary model off per world in the assistant window |
| `ASSISTANT_LLM_TEMPERATURE`, `ASSISTANT_LLM_THINK` | Local models: temperature (default `0.2`); `on` lets reasoning models think first (slow) |
| `ASSISTANT_SUMMARY_LLM`, `ASSISTANT_SUMMARY_MODEL` | Optional: write session summaries with another provider, e.g. `openai` + `squire-gemma`, so they cost no Claude tokens |
| `ASSISTANT_SUMMARY_URL`, `ASSISTANT_SUMMARY_CHUNK_CHARS` | Summary server URL (default Ollama); long sessions are summarised in parts this many characters long (local default 12000), then merged |
| `ANTHROPIC_API_KEY` | Required for `anthropic` |
| `ASSISTANT_MODEL_FAST`, `ASSISTANT_MODEL_DEEP` | `claude-code`: default `haiku`, `sonnet`. `anthropic`: default `claude-haiku-5-5`, `claude-sonnet-5-5`; the aliases `haiku`, `sonnet` and `opus` are mapped to full API model ids |
| `CLAUDE_PATH` | Claude Code executable, default `claude` (on Windows `claude.exe`, not a `.cmd` shim) |
| `ASSISTANT_CLAUDE_FOLDERS` | Optional, `claude-code` only: full paths of campaign folders, separated by `;`. Claude Code conversations started in them (or in folders inside them) can be continued from the assistant window. Anyone with `FOUNDRY_TOKEN` can read these, so list only campaign folders |

- **Local Whisper:** `bot/whisper` is an optional OpenAI-compatible transcriber on faster-whisper. See [`whisper/README.md`](whisper/README.md). It has no authentication, so keep it on localhost or a private network.
- **Local summaries (Ollama):** install [Ollama](https://ollama.com), then from `bot/ollama` run `ollama pull gemma3:12b` and `ollama create squire-gemma -f squire-gemma.Modelfile` (Gemma 3 12B with a 16k context window, about 8 GB of VRAM; it fits next to local Whisper on a 16 GB card). Set `ASSISTANT_SUMMARY_LLM=openai` and `ASSISTANT_SUMMARY_MODEL=squire-gemma`, and `ASSISTANT_FAST_LLM=openai` plus `ASSISTANT_FAST_MODEL=squire-gemma` to answer the quick buttons locally too (local models get a short task-first prompt). Ollama unloads the model after 5 idle minutes. Expect plainer prose than Claude; NPC lines stay on Claude.
- **Claude Code** needs `claude setup-token` on this machine for unattended use. Each answer starts a fresh CLI, so expect 10-15 seconds; the Anthropic API gives first words in about 2-3 seconds.
- **Privacy:** transcript text and Foundry context go to Anthropic; audio goes to the transcriber you choose. No audio is stored. The transcript text is saved on the bot's computer (`data/assistant-transcripts.json`, never logged) so a break, a bot restart or a failed summary loses nothing: you can press End session again from the assistant window. It is deleted when you save the session summary, press New session, or 7 days after its newest line; a player's own lines go when they opt out. The Assistant Notes journal is GM-only. Players can `/assistant optout`.
- The bot listens in one voice channel at a time. It must be able to post in that voice channel's text chat (Send Messages, text chat in voice on): it announces listening there and refuses to listen if it can't.
- **The window:** its ⋮ menu has **End session and summarise**, **Options** and **Story compendiums**. **Copy scene** under a passage written for the players copies it without your notes. Hover over the model's name for the token counts.
- **Conversations:** typing a question continues the open conversation (the last 6 answers go along, within a size limit); quick buttons and **New chat** start a new one. It is kept in the Foundry window until you reload, not on the bot (one saved in a Claude conversation comes back). **Copy all** copies the conversation, to paste into Claude.
- **Claude conversations** (picker at the top of the window; the button next to it adds more): continue a conversation from Claude Desktop's Code tab or the `claude` command, once `ASSISTANT_CLAUDE_FOLDERS` is set. It must be on the bot's computer, under the user that runs the bot. Each question and answer is saved in it, and the window shows the latest 30 when you open it or pick another conversation; the live game context that goes along is used for that answer only. Claude follows the folder's `CLAUDE.md` and can read (never change) files in that folder, and nothing outside it. While the conversation is open in Claude, or another answer is being written to it, the question is answered from a copy and not saved. These questions always use Claude, never a local model: `opus` with Deep (`ASSISTANT_MODEL_CHAT`; what you get when you pick a conversation) and `ASSISTANT_MODEL_DEEP` with Fast, which is quicker but follows the conversation less closely. A long conversation costs more of your plan.
- **Chats from Claude's Chat tab** have no such access: choose the file from claude.ai's data export and add a chat. It is saved as a file in `chats` in the first campaign folder, and a conversation is started that has read it (the last 100,000 characters; Claude looks up the rest in the file). To bring in what you wrote there later, export again and press **Update** on that chat: only the new messages are added to the same conversation, and your questions from Foundry stay in it (close it in Claude first). Put the project's instructions in `CLAUDE.md` and its files in the same folder. Without a campaign folder the chat is saved in the GM-only Claude Conversations journal and pinned, as is a pasted summary.
- **Squire in Claude** (optional): send messages to these conversations from Claude's own apps, also on your phone. See [Squire in Claude](#squire-in-claude-optional).
- A mistake in the assistant settings never stops the bot: the log says `Live assistant disabled: <reason>` and everything else keeps working.

## Squire in Claude (optional)

Say "send this on Squire" in any Claude chat, also on your phone. Your message goes to one of your Claude conversations on the bot, Squire answers, and Claude shows that answer. Both are saved in the conversation, and an open assistant window in Foundry shows them within seconds. Each message also brings what the bot already has from Foundry, even when Foundry is closed: the linked characters, who is on the shared map, and rules the message names in full (like "Force Barrage"). Your journals are not on the bot, so they don't go along.

You need the live assistant with `ASSISTANT_CLAUDE_FOLDERS` set and at least one conversation, a domain name that points to your home (a free [DuckDNS](https://www.duckdns.org) one works), and a router where you can forward a port. Claude's servers contact the bot, not your phone, and only on port 443. The bot's computer has to be on.

1. **Make a key.** Run this and copy what it prints:

   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

   Put it in the bot's `.env` and restart the bot. The log then says `Claude connector on 127.0.0.1:8788/mcp`.

   ```
   CONNECTOR_KEY=the key you copied
   ```

   Whoever has this key can read and write in your Claude conversations. Don't share it or use it for anything else.

2. **Put a web server with https in front of it.** With [Caddy](https://caddyserver.com), this is the whole `Caddyfile`. Use your own domain name:

   ```
   your-name.duckdns.org {
   	@claude {
   		path /mcp
   		remote_ip 160.79.104.0/21 153.61.216.0/21
   	}
   	handle @claude {
   		reverse_proxy 127.0.0.1:8788
   	}
   	handle {
   		respond 404
   	}
   }
   ```

   Only the connector is public this way, and only for [Anthropic's addresses](https://platform.claude.com/docs/en/api/ip-addresses). Check that page if Claude can't connect, as they can change. Never publish the bot's own port (8787).

3. **Forward port 443** (TCP) on your router to the computer that runs Caddy, and allow Caddy in its firewall. From a browser, `https://your-name.duckdns.org/mcp` should then show an empty "not found" page: that is right, because you aren't Claude.

4. **Add it in Claude.** In Claude's settings, open **Connectors** and add a custom connector:
   - Name: Squire
   - Address: `https://your-name.duckdns.org/mcp`
   - Sign-in method: API key, with the key from step 1. If it asks for a header name, use `x-api-key`.

5. **Use it.** In a Claude chat, write: *Send this on Squire, in the Dana conversation: I open the door.* Choose **Allow always** when Claude asks for permission. To go on without repeating it, add: *From now on, send every message of mine there until I say stop.*

   Squire remembers the conversation used last, so you only name one to switch. To pick from a list, write *show my Squire conversations* and tap one.

6. **Pictures (optional).** With [ComfyUI](https://www.comfy.org) on the bot's computer, you can ask in Claude: *Make a picture on Squire of the old mill at night.* In ComfyUI, open a workflow that makes a picture and save it with **Export (API)**. In that file, replace the description with `%prompt%` and the seed's number with `"%seed%"` (with the quotes). Then add to `.env` and restart the bot:

   ```
   COMFY_URL=http://127.0.0.1:8188
   COMFY_WORKFLOW=C:\path\to\workflow.json
   ```

   ComfyUI has to be running when you ask. Claude gets a smaller copy; the full picture stays in ComfyUI's output folder.

Claude shows the answer in a card, with a **Copy scene** button under the scene for the players that leaves out the notes for you. If you connected Squire before the card existed, remove the connector in Claude and add it again.

If it doesn't work:
- **Claude can't connect:** the port isn't open, your internet provider blocks 443, or your router hides where a connection came from. To check the last one, take out the `remote_ip` line for a moment; the key still protects it.
- **It asks which conversation you mean:** tap one in the card, or use the whole name, as shown in the assistant window's picker.
- **The characters are out of date:** open Foundry for a moment as GM, so that it syncs. The answer sees the time of the last sync.
- **There are no pictures:** the bot's log says why when it starts. In Claude, remove the connector and add it again if it was there before you turned pictures on.
- **Claude doesn't use Squire:** turn the connector on in that chat's tools menu.
- **The answer wasn't saved:** the conversation is open in Claude's Code tab. Close it there.
- **There is no card:** ask Claude to write the answer out. Apps that can't show cards get the answer as text.
- **It is slow:** a long answer takes Squire a minute or more, and the card comes when it is finished. If Squire needs more than three minutes, Claude is told to ask for the answer again, and your message isn't sent twice.

To stop, remove the port forward, or take `CONNECTOR_KEY` out of `.env` and restart the bot.
## Hosting notes

- The bot keeps everything in `DATA_DIR/store.json`. On Fly, Railway and similar hosts, mount a persistent volume there.
- It needs Node 20.12 or newer. There are no native dependencies.
- It runs in one process: the HTTP API (on `PORT`, default 8787) plus the Discord connection.
- `GET /api/health` returns `{ ok, worlds: [{ worldId, worldTitle, system, snapshotAgeDays }] }`, which works as a health check.

## Commands

| Command | Who | What it does |
|---|---|---|
| `/roll what [mode] [variant] [modifier] [secret] [target] [initiative]` | players | Anything the character can roll: skills, saves, attacks, spells, abilities |
| `/roll … npc: [target:pc] [dc]` | GMs | Roll as a creature on the active scene (secret by default) |
| `/r formula [secret]` | anyone | Free dice, e.g. `4d6kh3`, `2d6+3`. Add a note in quotes to title the roll: `/r 1d20+5 "upkeep"` |
| `/request what player [dc] [secret]` | GMs | Asks a player to roll, with a hidden DC and a modifier per roll |
| `/request what everyone:True [dc]` | GMs | Asks the whole party; one summary DM fills in as they roll |
| `/target creature [offguard]` | GMs | Sets the creature attacks in this thread (or channel) are against; `clear` removes it |
| `/hero player [amount]` | GMs | Gives a player Hero Points (default 1; negative takes them away), applied in Foundry |
| `/link` | anyone | Shows your Discord ID, this channel's ID and your character in this campaign |

- **Pasting `/r 1d20+5 "upkeep"` as a whole line** sends an ordinary message in Discord, not a command. Paste the part after `/r` instead, or set `TYPED_ROLLS=on` in `.env` and turn on **Message Content Intent** for the bot in Discord's developer portal (Bot > Privileged Gateway Intents). The bot then rolls such messages too, up to 10 lines at once. The intent lets it read messages in every channel it can see; it only looks for messages that start with `/r`.
- **`mode`** only offers options that fit the roll: advantage/disadvantage (5e, Daggerheart), or edge/bane/double edge/double bane (Draw Steel).
- **`variant`** picks an alternate attack, e.g. MAP 2 or MAP 3 in PF2e.
- GMs can add `pc:` to roll as any synced character, and can press anyone's Damage, Critical and `/request` Roll buttons.

**Targets (PF2e/SF2e):** Foundry syncs the creatures on the active scene, with their AC, off-guard state (from conditions such as prone or grabbed) and weaknesses. With a `/target` set in a thread, attacks there:
- are judged against the target's AC automatically, so there's no Set AC step;
- ask for the right damage on a hit, including the off-guard option when the target is off-guard;
- show the target's weaknesses in the GM DM.

Off-guard from flanking or hidden attackers can't be detected, so use `offguard:true` for those.

Players can also pick the creature on the roll itself with `/roll … target:`, which overrides the thread target. If that creature isn't off-guard, the damage request still shows the situation menu, so a flanking player can choose the off-guard option.

**More PF2e/SF2e features:**
- **Damage after a hit:** once the AC is set (or a target judges it), the player is asked for damage automatically. A Success asks for damage, a Critical Success for critical damage.
- **Damage situations:** Damage and Critical offer situations when they change the damage, e.g. "Target off-guard: +1d4 Sneak Attack", "Personal Antithesis (+4)", or "Hunted prey: critical specialization".
- **Critical specialization:** notes appear on critical damage cards, with the condition they depend on.
- **Apply damage / healing:** damage against a known target (a creature or a PC) gives the GM DM **Apply / Half / Double**, or **Apply healing**. Foundry applies it with weaknesses, resistances and immunities while the GM's world is open.
- **Spell saves:** spells with a save show up as e.g. "Fireball (basic Reflex, DC 23)". The card rolls the damage and asks **Who's in the area?**. The caster picks the creatures (the thread target is pre-selected), and the bot rolls each one's save against the spell DC. Players only see that saves were rolled; the GM DM lists each creature's result and share (critical success none, success ½, failure full, critical failure double), with **Apply to all** and **Reveal outcomes**. Conditions from the spell's outcome text (e.g. Fear: Frightened 1/2/3, Fleeing) are listed per creature, with the four outcomes shown once below; **Apply conditions** sets them in Foundry. Durations aren't tracked, so remove conditions when they end. Damage uses the spell's base level (no heightening). When the GM casts as a creature (`npc:`), the menu lists the PCs.
- **Skill actions:** Demoralize, Feint, Trip, Grapple, Shove, Reposition, Disarm and Tumble Through show up under "Skill Action" for every PC with the skill (attack actions have MAP variants). With a `target:` (or thread target) they're judged privately against the creature's DC: 10 + its Will, Reflex, Fortitude or Perception. The GM DM shows the effect and offers e.g. **Apply Prone to Goblin**, **Apply Frightened 2 to Goblin**, or **Apply Prone to the roller** on a critical failure. When the creature has no synced defense, Set DC works as usual.
- **Hero Point reroll:** the button on a check or attack card spends a Hero Point in Foundry.
- **Initiative:** an Initiative roll, or any roll with `initiative:True`, is set in Foundry's active encounter.
- **Recovery checks:** a dying PC gets "Recovery Check (Dying N)". It's judged publicly against DC 10 + dying, and dying is updated in Foundry.

**Which campaign:** the bot picks it from the channel (or a thread's parent channel). Each world lists its channels in its setup window.

**Different GMs per campaign:** list a world's GMs under **Discord GMs for this campaign** in its setup window. Only they get that campaign's secret rolls and other GM messages, and only they can use its GM commands and buttons. Anyone the list leaves out is an ordinary player there, including the people in `GM_DISCORD_IDS`, who run every world that lists nobody. All campaigns still share one `FOUNDRY_TOKEN`, and anyone who has it can read or change any campaign's data on the bot, so give it only to GMs you trust.

**Secret results and Set DC:** a GM sees the result of their own secret roll right in the channel, in a message only they can see. The same goes for a secret `/request` they sent, if the player rolls within 15 minutes. Discord doesn't allow it otherwise, so other secret results come by DM: later rolls, secret rolls players start themselves, and results for the campaign's other GMs. A public roll that needs a DC has **Set DC** (or **Easy / Medium / Hard**) on it instead, at any time and with no DM first. Everyone sees the button, but only a GM can use it, and the outcome comes in a message only they can see; other GMs get it by DM. In a group check, set the DC in the request. These private messages give no notification and disappear when Discord restarts. To get DMs only, turn off **Show secret results and Set DC in the channel** in Squire's settings.

**What players see:** results the dice decide on their own are public, such as Draw Steel tier and effect, "with Hope / with Fear", natural 20s, 5e attack crits and death saves. The outcome against a DC the GM sets after the roll stays private:
- Use **Set DC** on the roll, or **Easy / Medium / Hard** for Draw Steel tests. With a DC from `/request` there's nothing to set.
- **Reveal outcome** posts only the outcome in the thread, never the DC.

## Tests

```bash
npm test
```
