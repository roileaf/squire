# Changelog

## 1.1.23

Update the bot and the Foundry module. For [Squire in Claude](https://github.com/roileaf/squire/blob/main/bot/README.md#squire-in-claude-optional), also remove the connector in Claude and add it again, so that Claude sees the new options.

- **Answers in a card**: in Claude, Squire's answer now comes in a card with a **Copy scene** button that leaves out the notes for you. Claude no longer writes the whole answer out again, so long answers arrive sooner. Apps that can't show cards get the answer as text.
- **Your conversations in a list**: write "show my Squire conversations" in Claude and tap the one you want. Squire remembers the conversation used last, so you only name one to switch.
- **Foundry data for questions from Claude**: Squire now gets the linked characters (with HP, gear and spells), who is on the shared map, and rules your message names in full. It works with Foundry closed too, from the last sync. It only reads: nothing changes in Foundry. Journals don't go along.
- **Pictures from your own ComfyUI** (optional, off by default): ask in Claude for "a picture on Squire of the old mill at night". Set `COMFY_URL` and `COMFY_WORKFLOW` in the bot's `.env`, as in step 6 of the instructions.

## 1.1.22

Update the bot and the Foundry module.

- Fixed: **Copy scene** was missing on some answers in a Claude conversation. Claude sometimes left out the marks that show which part is for the players, mostly after answers that were only notes for the GM. It is now told to always mark them.
- The assistant window also recognises a scene without marks when notes for the GM follow it ("For you only:", "בשבילך בלבד:"), so answers you already have get the button too.

## 1.1.21

Update the bot and the Foundry module.

- **Squire in Claude** (optional): say "send this on Squire" in any Claude chat, also on your phone, and Squire's answer comes back as Claude's. Message and answer are saved in the Claude conversation you choose, the same one you use in Foundry. It is off until you set it up: [step-by-step instructions](https://github.com/roileaf/squire/blob/main/bot/README.md#squire-in-claude-optional). In short:
  1. Set `CONNECTOR_KEY` in the bot's `.env` to a new random key and restart the bot.
  2. Put an https web server such as Caddy in front of `127.0.0.1:8788`, for Anthropic's addresses only (the instructions have the whole config).
  3. Forward port 443 on your router to it.
  4. In Claude's settings, add a custom connector with the address `https://your-domain/mcp` and the key.
- **Update for chats from Claude's Chat tab**: to bring in what you wrote there later, export your data again, choose the file in the assistant's **Add** window and press **Update** on that chat. Only the new messages are added, and what you asked in Foundry stays. Chats with nothing new show **Up to date**.
- **The assistant window follows its conversation**: messages written in Claude appear in an open window within seconds.
- Fixed: a Claude conversation stayed empty in the window when the bot was restarting as it opened.

## 1.1.20

Update the bot. The Foundry module only has a new description for the setting.

- **Set DC is on the roll itself**, next to Reroll, instead of in a second message for the GM. It works at any time and for every player's roll that needs a DC, also ones they start with `/roll`, and no DM is sent first. Draw Steel tests have **Easy / Medium / Hard** there.
- Everyone sees the button, but only a GM can use it. The outcome comes in a message only that GM can see, with **Reveal outcome** and the damage buttons. The campaign's other GMs get it by DM.
- For a skill action without a target, such as Trip, **Set DC** opens a private message first, where the GM can pick the creature instead. Players don't see that list.
- After a reroll, the GM who set the DC sees the new outcome in the channel too.
- Secret rolls and group checks work as before. With **Show secret results and Set DC in the channel** turned off, everything still comes by DM.

## 1.1.19

Update the bot. The Foundry module only has a new name and description for the setting.

- **Set DC shows up in the channel**, in a message only the GM can see, as secret results already do. It works for a GM's own rolls that need a DC, and for a `/request` they sent, if the player rolls within 15 minutes. The same message then shows the outcome and its buttons, such as **Reveal outcome**.
- Everything else still comes by DM: later rolls, rolls players start themselves, public group checks, and results for the campaign's other GMs. These private messages give no notification and disappear when Discord restarts.
- The setting that turns this off is now called **Show secret results and Set DC in the channel**.

## 1.1.18

Update both the bot and the Foundry module. Nearly all of this is in the bot.

- **`/request`: a modifier for each roll.** The new **Modifiers** button opens a pop-up with one box per roll, from -20 to 20. It's added to the player's total, also against a target, and in a group check everyone gets it. The request tells the player their modifier (never the DC), except for secret rolls.
- The `/request` form has no **Cancel** button any more, to make room. Use Discord's **Dismiss message** under the form.
- **Live assistant: questions can be as long as you like.** They were refused above 2,000 characters. Long questions also show in full in the history of a Claude conversation.

## 1.1.17

Update both the Foundry module and the bot. With an older bot the assistant works as before, without the history.

- **Live assistant: the history of your Claude conversation is shown** when you open the window or pick another conversation, also after a reload. It shows the latest 30 questions and answers; anything older stays in Claude.
- **The preset buttons** (They say, Here, Next, Name) add to a connected Claude conversation on screen instead of clearing it.
- **Fixed:** the list of conversations could show only the current one.

## 1.1.16

Update the Foundry module. The bot is unchanged.

- **Live assistant: the window scrolls down with the answer** as it is written. Scroll up to stop and read; go back to the bottom to follow it again.

## 1.1.15

Update both the Foundry module and the bot. The commands haven't changed, so there is no need to register them again.

- **Live assistant: ask inside your own Claude conversations.** Pick one at the top of the window and every question continues it, with its project instructions and the files in its campaign folder. Questions and answers are saved in it, so Claude remembers them next time. This needs Claude Code on the bot's computer as the assistant's model, and `ASSISTANT_CLAUDE_FOLDERS` in the bot's `.env` ([how to set it up](https://github.com/roileaf/squire/blob/main/bot/README.md)).
- **Chats from Claude's Chat tab** can be added from Claude's data export. Each becomes a new conversation that knows the chat; the original in the Chat tab doesn't change. Without the setup above, you can paste a summary instead.
- In a Claude conversation, Deep uses `opus` (change it with `ASSISTANT_MODEL_CHAT`). It keeps the conversation's own way of answering, but takes longer and uses more of your Claude plan. Fast is quicker and follows it less closely.
- **Follow-up questions:** a typed question continues the chat in the window. New chat starts over, and Copy all copies it to paste elsewhere.
- **New window layout.** The answer gets most of the space and the question box is at the bottom. End session, Options and Story compendiums moved to the ⋮ menu, and the token counts show when you hover over the model's name.
- **Copy scene** copies a passage written for the players, without the notes for you around it.
- Answers show quoted passages, bold text and tables, and Hebrew lines that start with an English word read right to left.

## 1.1.14

Update both the Foundry module and the bot. The commands haven't changed, so there is no need to register them again.

- **Secret results show up in the channel**, in a message only the GM can see, instead of a DM. This covers a GM's own secret rolls (creatures too) and secret `/request`s they sent, if the player rolls within about 15 minutes. The buttons work there as they do in a DM. Discord doesn't allow it otherwise, so later rolls, secret rolls players start themselves and results for the campaign's other GMs still come by DM.
- These private messages give no notification and disappear when Discord restarts. To get DMs only, turn off **Show secret results in the channel** in Squire's settings (it's on by default).
- `/request` and `/roll`: when a kind of roll has only one roll, like Perception, it's picked for you. If the form opened on that kind and you choose another, the pick goes away.

## 1.1.13

Update both the Foundry module and the bot. The commands haven't changed, so there is no need to register them again.

- **Each campaign can have its own GMs** ([#1](https://github.com/roileaf/squire/issues/1)). List them under **Discord GMs for this campaign** in Set up Discord. Only they get that campaign's secret rolls and other GM messages, and only they can use its GM commands, buttons and map. So someone can GM one campaign and play in another without seeing its secrets, as long as that campaign lists its own GMs. Include yourself: the list replaces the bot's own for that world. A world that lists nobody keeps using `GM_DISCORD_IDS`, so existing setups work as before.
- All campaigns still share one `FOUNDRY_TOKEN`, and anyone who has it can read or change any campaign's data on the bot. Give it only to GMs you trust.

## 1.1.12

Update the Foundry module. The bot is unchanged.

- **Hebrew and Arabic journals read right to left.** Lines that mix Hebrew with English words, such as "Grapple" or "Frightened 2", had their pieces in the wrong order. In every journal, a line that starts in Hebrew or Arabic now reads right to left; the saved text isn't changed, and English lines look the same as before. New session summaries that are mostly Hebrew or Arabic are saved as right to left, so lines that start with an English word come out right too.

## 1.1.11

Update both the Foundry module and the bot. The commands haven't changed, so there is no need to register them again.

- **Characters' names in session summaries.** A short name can be transcribed as an everyday word that sounds the same: in Hebrew, Ed became "עד" (until) through a whole summary. The Live assistant name spellings window now takes characters too, and suggests the party's. The summary writes them the way you spelled them, and leaves the word alone where it is just the word.
- **Pasted `/r` lines can be rolled.** Discord sends a command pasted as a whole line as an ordinary message, so `/r 1d20+5 "upkeep"` did nothing. Set `TYPED_ROLLS=on` in the bot's `.env` and turn on Message Content Intent in Discord's developer portal, and the bot rolls those too, up to 10 lines at once. It is off by default, because the intent lets the bot read the messages in every channel it can see. It only looks for messages that start with `/r`.

## 1.1.10

Update the bot (the Foundry module is unchanged), then run `npm run register` in the bot folder once: `/r` has changed.

- `/r` is typed on one line now, with an optional note in quotes that titles the roll: `/r 1d20+5 "upkeep"`. Straight, curly and Hebrew quotes work. It also has a `secret` option. It no longer opens a pop-up.
- `/request` picks the player for you when only one is listed. You can still change it.
- Fixed "The application did not respond" on a busy Windows PC. A bot started by a scheduled task runs below normal priority, so other programs could leave it without CPU time for longer than the 3 seconds Discord allows. The bot now raises its own priority when it starts.
- A command that reaches the bot after Discord has already reported it failed is now ignored. Before, it could still roll and send the result to Foundry without showing it in Discord.
- `/request` no longer waits more than 1.5 seconds for Discord to say who is in the thread.
- The bot's log now says when the Discord connection drops and comes back.

## 1.1.9

Update the bot (the Foundry module is unchanged).

- PF2e: new skill actions **Sense Motive** (Perception against the creature's Deception DC) and **Lie** (Deception against its Perception DC). Both are secret checks, so they're always rolled secretly and only the GM sees the result. The roll and request forms show **Secret: Always** for them.

## 1.1.8

Update the Foundry module and the bot.

- Live assistant: the "transcriber isn't working" warning now waits for 3 failed clips in a row, and each clip gets up to 60 seconds (was 20), so a GPU busy for a moment no longer raises it. The warning has a **Check again** button that asks the transcriber right away and clears the warning if it answers.
- Live assistant: the bot can run the local transcriber itself. Set `ASSISTANT_STT_COMMAND` in the bot's `.env` to the command that starts it; the bot then starts it, starts it again 30 seconds after it stops unexpectedly, and stops it when the bot stops. The assistant window shows its state with Start, Stop and Restart buttons. A transcriber that is already running when the bot starts is left alone.
- Live assistant: a new **Live assistant name spellings** window in the module settings sets how each Discord name is written in answers and session summaries (DANA → דנה). People heard recently are added to the list for you. Names not listed keep their Discord spelling instead of being spelled out by sound in another alphabet.
- Live assistant: the **Open threads** and **Improvised facts** parts of a session summary are saved as secret blocks, so players who can open the notes journal don't see them. They show 🔒 in the draft; add or remove 🔒 on any `## ` heading before approving to choose what stays hidden.

## 1.1.7

Update the Foundry module (the bot is unchanged).

- Map sync: a scene is sent to the bot again only when something the Discord map shows changed (tokens moving, art, vision, lights, doors, walls, tiles, darkness, fog or background). Other modules' flag writes, elevation, sort order and HP changes on unlinked tokens no longer re-send the whole scene.
- Map sync: players' explored areas are loaded at most once a minute per scene instead of on every sync, so the map's fog can lag by up to a minute. Resetting fog or changing the player links refreshes it at once.
- Map sync: a token's speed change now updates the map, and a steady stream of changes can no longer hold the sync off: it goes out at most 15 seconds after the first change.

## 1.1.6

Update the Foundry module and the bot.

- Live assistant: the transcript is saved on the bot's computer until you save the session summary, so a bot restart or a failed summary loses nothing. Open the assistant window and press End session again, any time within 7 days. It is deleted when you save the summary, press **New session**, or 7 days after the last line; players who opt out have their lines removed. No audio is ever kept.
- Live assistant: the Clear button is now **New session**. It shows whenever there is a transcript, asks before deleting it, and also clears the answer and the summary draft.
- Live assistant: a long session summary on a local model no longer fails after 5 minutes. On a busy PC (the game running beside it) the model can take longer than that to read the transcript before its first word; the bot now waits for it. A model server that sends nothing for 30 minutes gives a clear error instead.

## 1.1.5

Update the bot.

- Live assistant: session summaries leave out table chatter before the model reads the transcript: dice and bare numbers, hits and hit points, whose turn it is, the character sheet and tokens, snack offers and bare "okay". Story lines stay, and the transcript itself is untouched. Long sessions are summarised much faster (a 4-hour test session: 36 → 16 minutes on a local model) and with fewer mistakes.
- Live assistant: stopping listening for a break keeps the transcript, so listening again carries on and the summary covers the whole session. The assistant window still shows it during the break. It is cleared when you save the session summary, press Clear, or after 6 hours.

## 1.1.4

Update the Foundry module and the bot.

- D&D 5e: advantage and disadvantage from conditions are picked for you. Checks, saves, skills and initiative use what dnd5e works out (Poisoned, Restrained, Dodging, War Caster…); attacks look at the attacker's and the target's conditions (Blinded, Prone, Invisible, Stunned…). The `/roll` form shows it under **Options** with the reason, and you can change it. Area saves and requests use it too.
- D&D 5e: **Grapple** and **Shove** (2024 rules). Pick one creature; it saves with its better of Str or Dex against your DC (8 + Str + proficiency). On a failure the GM applies Grappled or Prone in Foundry; Push 5 ft says so on the result.
- D&D 5e: concentration checks. Damage applied from Discord to a concentrating creature asks for the concentration save (DC half the damage, at least 10): the player gets a button, a creature rolls at once. A failure ends concentration in Foundry. dnd5e's own chat prompt is skipped for that damage.

## 1.1.3

Update the bot.

- Session summaries: section headings come out in the summary's language only (e.g. "מה קרה", not "What happened (מה קרה)"). Clock times copied from the table talk and stray `*italic*` stars are removed.

## 1.1.2

Update the Foundry module and the bot.

- Assistant: typed questions now go to Claude even when a local model is set up; the local model keeps the quick buttons. Tick **Typed questions on the local model too** in Options to send them local as well. Small local models got long pinned chapters wrong in testing.
- Assistant: pinned items are treated as reference material. The model no longer speaks as a pinned character unless asked, and a pinned player character is marked as one, so it isn't voiced as an NPC.
- Assistant: names in the answer link to their actor or journal. Characters, places and events the model took from the journals become Foundry links (click to open, drag to drop), even when the answer is in Hebrew. They match world actors, journals and pages, and the story compendiums; pinned journals win when two share a name. A name with no match stays plain text.
- Assistant: the answer header shows which model wrote the answer (dashed outline when it ran locally).
- Assistant: the quick buttons sit on one row (hover shows the full label), and NPC branch lines and speech bars are quieter.

- Assistant: drop journals, journal pages or actors on the assistant window (or press **Pin selected** for the selected tokens) to pin them. Pinned items show as chips above the question and go with every question until you remove them. A pinned actor goes whole; a pinned journal (even a whole chapter) sends the parts that match the question, in chapter order.
- Assistant: Enter sends the question; Shift+Enter starts a new line.
- Assistant: hovering the sources line under the answer lists every source, including the ones cut off as "+N".

## 1.1.1

Update the Foundry module and the bot.

- Assistant: pick the answer language in the window's **Options** section (next to the local-model ticks). Auto keeps the old behaviour (the typed question, else the table talk); picking Hebrew makes quick buttons answer in Hebrew even before anyone has spoken.

## 1.1.0

Update the Foundry module and the bot.

- Assistant: session summaries can run on a local model (Ollama, LM Studio or any OpenAI-compatible server), so they cost no Claude tokens. Set `ASSISTANT_SUMMARY_LLM=openai`; long sessions are summarised in parts, then merged. `bot/ollama/squire-gemma.Modelfile` sets up Gemma 3 12B (about 8 GB of VRAM).
- Assistant: `ASSISTANT_FAST_LLM=openai` answers the quick buttons and Fast questions on a local model, while the NPC button and Deep stay on Claude. `ASSISTANT_LLM=openai` runs all answers locally.
- Assistant: local models get a short, task-first prompt with one example, temperature 0.2 and thinking off, so each button does its own job.
- Assistant: the transcript list follows the newest line instead of jumping to the top.
- Assistant: summaries open with "What happened", the story of the session in order, and leave out table chatter.
- Assistant: branch headings in NPC answers ("If they press:") come out in the answer's language, not English.
- Assistant: summaries keep numbers, names and places as said, don't list the players' characters as NPCs, and drop Hebrew vowel marks.
- Assistant: a **Local model** section in the assistant window turns the local summary and quick-answer models off or on per world, with no `.env` edit or restart. Unticked jobs go to Claude.
- Searchable compendiums window: scrolls again, shows compendiums in a compact grid with a filter box and All/None per group, and keeps your unsaved ticks while an upload runs.
- Assistant: if a summary fails (for example, the model server restarts), the transcript is kept so you can press Summary again.

## 1.0.0

Update the Foundry module (a new install, see below) and the bot.

**Discord Roller is now Squire** (module id `squire`). It rolls from Discord and now helps the GM in Foundry too, so the old name no longer fit.

To move over (once):

1. In Foundry, uninstall **Discord Roller** and install **Squire** from the new manifest URL: `https://github.com/roileaf/squire/releases/latest/download/module.json`.
2. In each world, enable **Squire** in **Manage Modules**. On first load it copies Discord Roller's settings (bot URL and token, player mappings, channels, sync options, searchable compendiums), so there's nothing to set up again. Old roll cards in the chat keep working.
3. Update the bot as usual. Nothing in its `.env` changes. Its log lines now start with `[squire]`.

The GitHub repository is now `roileaf/squire`; old links redirect.

**Live GM assistant (optional, off by default).** A GM-only window in Foundry listens to your game's Discord voice channel and, when you ask, suggests what an NPC says or what happens next, using the transcript, the scene, journals, combat and an "Assistant Notes" journal.

- **Turn it on in two places:** `ASSISTANT=on` in the bot's `.env`, then run `npm run register` (adds `/assistant`) and restart; and the **Live assistant** setting in Foundry, which adds a hat button to the Tokens controls.
- **Pick your providers:** speech-to-text from the local Whisper server in `bot/whisper` or any OpenAI-compatible cloud endpoint; Claude from the Claude Code CLI (`claude setup-token`) or an Anthropic API key. The API gives first words in about 2-3 seconds; Claude Code takes 10-15 seconds per answer.
- **Answers about this moment:** each answer reacts to the last thing said at the table, in the language the table speaks, written like your own journals (prose, not bullet lists). Text typed in the box goes along with a quick button as extra detail.
- **NPCs to read aloud:** **What would they say?** writes a roleplay passage for the selected token (how they look and speak, what they say now) and up to 3 branches under headings like "If they press". It always uses the Deep model.
- **Knows your game:** only story passages that match the question are sent (15000-token budget by default, set in **Live assistant context size**). You pick the story compendiums, and a line under each answer says what was sent. A readout shows the estimated tokens per question and per session.
- **Hebrew tables:** the local Whisper server runs ivrit-ai's Hebrew model, and the campaign's names (characters, scenes, journals) are sent as hotwords so they're spelled right.
- **Consent:** the bot announces in Discord that it is listening, and players can run `/assistant optout` to stop being transcribed and delete their lines at once.
- **Privacy:** transcript text and Foundry context go to Anthropic; audio goes only to the transcriber you choose. No audio is stored, and the transcript stays in the bot's memory until listening stops.
- It listens in one voice channel at a time. Full guide on the wiki: Live Assistant.

## 0.8.0

Update the Foundry module and the bot.

- **`/map` can switch scenes:** the GM's **Switch scene** menu (under the GM's map) lists the active scene and the scenes in Foundry's navigation bar. Picking one switches `/map` for everyone, and Foundry makes it the active scene when the GM opens the world.
- **`/map` is private:** each user gets their own map that only they see. A player's shows what their own tokens see; the GM's shows every token by its real name, with no fog. The menus sit under the map: the GM's **Token to move** (real names; a masked creature says what players see, e.g. "Creature") and **Switch scene**; a player with several tokens (a familiar, a companion) gets **Your token**. Players move only the tokens they own in Foundry. Maps posted in the channel by 0.7.0 open a private map when a button is pressed.
- **`/map` follows the scene's vision** when Token Vision is on in Foundry, drawn the way Foundry draws it. A player's map shows what their own tokens see, as in Foundry: what they have line of sight to (sight walls, limited walls, vision cones) and that is lit by daylight (Global Illumination), a lamp or a carried light, or within the token's darkvision. Lights are drawn as light: their radius, cone and colour, stopped by light walls, with darkness sources putting them out. Places out of sight are black, or dimmed where explored when the scene has fog exploration. Creatures and other party members out of sight aren't drawn; a creature only heard (a hearing sense, not behind a sound wall) shows as a dashed outline with no name or picture. The bot works this out itself, so it stays right after moves made in Discord.
  - Explored areas are shared by the party: they start from the linked players' fog in Foundry and grow with what each player's tokens see in Discord.
  - No meta from moving: creatures a player can't see don't steer **Go to…**, and the move stops where it runs into one ("something you couldn't see is in the way").
  - Not simulated: each player's own explored area (the party shares one), detection modes other than hearing, conditions like Invisible, and levels/elevation.
- **`/map` counts the turn in each system's terms** and says what's left:
  - PF2e / SF2e: Strides and actions, e.g. "30 ft = 2 Strides (2 actions), 20 ft left in this Stride";
  - D&D 5e: Speed, then the Dash action ("45 ft: needs the Dash action, 15 ft left");
  - Draw Steel: squares for the move action, then the main action used to move;
  - Daggerheart: range bands: within Close range (6 squares) is part of an action, beyond it may need an Agility Roll;
  - other systems: against Speed when the token has one.
- The setting is now **Share scenes with Discord**: it sends the navigation-bar scenes too (backgrounds only when they change). Activating a scene in Foundry still switches `/map`. It also sends sight-blocking walls, lights, darkness and Global Illumination, each token's vision, light, facing and senses, the players' explored fog, each token's real name (used only in the GM's private menu) and which linked players own it; changing an actor's ownership re-syncs.
- The bot no longer crashes on an incomplete scene or token image; it skips the image.

## 0.7.0

Update the Foundry module **and** the bot, run `npm install` (the bot has a new package for drawing maps), then `npm run register` (new commands). Docker: rebuild the image.

- **`/map`** posts the active scene in the channel with move buttons, to keep fights going between sessions:
  - arrows move one square; **Go to…** takes a square like `F7` and finds the shortest path around walls, closed doors and enemies (allies can be passed);
  - distances follow the scene's diagonal rule (PF2e 5/10), and the card adds up the turn's movement against the token's Speed ("2 Strides");
  - players move their own character, the GM picks any token; **Undo**, **Whole map / Close up**, **Refresh**;
  - moves are queued and Foundry moves the tokens when the GM opens the world.
- New setting **Share the active scene with Discord** (on): Foundry sends the active scene's map area (background and visible tiles), walls and visible tokens. Hidden tokens and tiles are never sent; creature names only when players could see them. Square grids only.

- **`/search`** looks up compendium entries from Discord: type what you're looking for in the pop-up, pick from up to 25 matches, and read the entry (traits, level, price, range, the full text and its source). **Show in channel** posts it for everyone. Works with Foundry closed.
- Foundry uploads the searchable compendiums to the bot: on world load when the system, a compendium's package or the choice changed, or with **Upload now**. GM-only text in descriptions is never uploaded.
- New GM window **Game Settings → Discord Roller → Searchable compendiums** picks the compendiums. By default it's the game system's item compendiums, without effects, bestiaries and adventure content. New setting **Upload compendiums for /search** (on) turns the automatic upload off.

## 0.6.1

Bot only: update your bot. No new commands, so `npm run register` isn't needed. The Foundry module is unchanged.

- The bot folder includes `start-bot.ps1` and `start-bot-hidden.vbs` for running it in the background on Windows, restarting it if it stops. The wiki's **Bot Setup → Keeping it running** has the commands for Windows, pm2, systemd and Docker.
- The module isn't listed in Foundry's package browser (it needs a self-hosted bot). Install and update it from the manifest URL: `https://github.com/roileaf/foundry-discord-dice-roller/releases/latest/download/module.json`.

## 0.6.0

Bot only: update your bot and run `npm run register`. The Foundry module is unchanged.

- **Every command is a form now.** No command has options: type the command and press Enter. Run `npm run register` after updating the bot.
  - `/roll` opens a private form: kind of roll, the roll, its options (MAP, advantage, edge…), a target, **Modifier…** (modifier, initiative, and a DC for GMs), **Secret**, **Roll**. GMs first pick who rolls, from two menus: **A character** and **A creature on the scene** (25 each, so a busy scene no longer pushes creatures off the list).
  - The `/roll` form opens on **⭐ Recent**: your last 5 rolls with that character, newest first, so a repeat is one pick and **Roll**.
  - `/r`, `/target` and `/hero` open a pop-up.
  - `/kingdom` opens a menu: **Status**, **Activity check**, **Event check**, **Turn tracker**, and the GM's **Collect**, **Upkeep**, **Event**, **End turn**. Checks pick the phase, activity, skill and group from menus.
- Request form, Daggerheart: says **Difficulty**, never DC or AC. An attack with a target still asks for its Difficulty (Daggerheart creatures don't sync one).
- Request form, Draw Steel: **Set difficulty** takes easy, medium or hard per test, and the test is judged as soon as it's rolled. Abilities have nothing to set. Before, the number typed there was ignored.
- Group check summary names what was set: AC, Difficulty, or Draw Steel's level.

## 0.5.3

Bot only: update your bot and run `npm run register`. The Foundry module is unchanged.

- `/request` has no options any more: it always opens the request form.
- Request form shows the number the target gives each covered roll ("vs Blue Dragon's Will DC 32", "AC 41"), or that you set it after the roll when the creature has no synced defense.
- Requests and skill actions: the form lists **Skill Action** right after **Skill**, and a skill action from a group request now DMs the GM its outcome and **Apply** button.
- Request form: one attack per request (the attack list is single-choice).
- Request form: attacks say AC, not DC. With a target, attacks and skill actions use its AC/DC automatically: they drop out of **Set DCs**, which then asks only for the other rolls (or reads "AC from target" when nothing is left).

## 0.5.2

Bot only: update your bot. The Foundry module is unchanged.

- The request form lists the players in this thread or channel: who has rolled there, plus the thread's members (or who can see the channel). **Everyone here** asks only them; **Show all players…** lists the rest.

## 0.5.1

All changes are in the bot: update it and run `npm run register` (`/request` has new options). The Foundry module is unchanged.

- **Request form:** `/request` with no roll opens a private form. Pick the player or everyone, up to four rolls (by kind), a target, Pick one and Secret. **Set DCs** sets a hidden DC per roll; **Send** posts the request.
- Skill actions rolled without a `target`: the GM DM has an **Against which creature?** menu. Picking one sets the DC from that creature (Demoralize: its Will DC) and adds the Apply button.
- `/request` has a `target` option: attacks are judged against the creature's AC, skill actions against its DC.
- `/roll`'s `target` description now says it works for skill actions too.
- `/request` can ask for up to four rolls (`what2`–`what4`), each with its own DC (`dc2`–`dc4`; `dc` covers any roll without one). The player gets a button for each and rolls every one. With `pickone:True` they roll only one. In a group check, the GM summary shows each player's rolls.

## 0.5.0

- **Structure bonuses** from the active settlement (and the capital, if Kingmaker Tools' include-capital setting is on) count in kingdom checks. Only built structures count. The Ruler gets the ruler bonus. The GM DM names the settlement.
- Settlement consumption, settlement resource dice and settlement storage now count in upkeep, collect and storage. `/kingdom status` shows storage per commodity.
- **Event checks:** `/kingdom event` names the event. The GM DM has **Ping** the leader and **Add as ongoing event**. New `/kingdom eventroll` rolls the check with event, leader and structure bonuses, with **Next stage** and **Resolve** buttons.
- Activity costs (Claim Hex, Establish Work Site and others) appear as **Cost** buttons in the GM DM. Apply all never applies them.
- "Choose one" outcomes show **Option** buttons. When the text can't be split, each alternative gets a button and a note. Apply all skips choices.
- **Turn tracker:** one message per turn, updated as steps happen. `/kingdom turn` reposts it. Secret rolls show 🤫.
- Leaders covered by a feat no longer count as vacant. Fame gains are capped at Kingmaker Tools' maximum.
- New PF2e skill actions: **Create a Diversion**, **Steal**, **Escape** (Athletics or Acrobatics, against the grabber's Athletics DC), **Make an Impression** and **Bon Mot** (only for characters with the feat).
- `/roll` autocomplete shows every kind of roll, skill actions included, before you type.

## 0.4.1

- Kingdom rolls name the leader who rolled ("Ruler: Valeros"). `/kingdom roll` has a `leader` option; by default it's the role your character holds. The GM DM flags a leader's second kingdom roll in a turn.

## 0.4.0

- **Kingdom turns in Discord** (PF2e Kingmaker). `/kingdom status`, `/kingdom roll`, and the GM steps `collect`, `upkeep`, `event` and `endturn`. Needs PF2e Kingmaker Tools and the new setting **Sync the Kingmaker kingdom to Discord**.
- Activity rolls use the kingdom's modifiers and are judged at once. With **Automate Stats** on (the Kingmaker Tools default), ability scores, skill ranks and ruin thresholds are worked out the way Kingmaker Tools does. The GM DM has Apply buttons for Unrest, Fame, Resource Points and Dice, commodities, ruin and the outcome's modifiers. The public card has a **Reroll (Fame)** button.
- Collect and upkeep follow Kingmaker Tools: collect gains Resource Points, lumber, luxuries, ore and stone (no food); consumption is lowered by farmlands and food sources. What Discord can't count (settlement consumption, for example) is named on the card.
- `/kingdom status` lists what Discord doesn't apply.
- Not included yet: structure and feat bonuses in the modifier (use the `modifier` option), and ongoing events, XP, "pick an amount" effects, building and claiming. Do those in Foundry.

## 0.3.4

- Rolls made from a `/request` button (single or group) now offer the Hero Point / Inspiration reroll, like `/roll`. In a group check, the GM's summary follows the reroll.

## 0.3.3

- Public rolls with a DC the GM set up front (`/roll dc:`, `/request dc:`) show the outcome in the thread right away (never the DC) and no longer DM the GM, unless there is still something to act on (damage, conditions). Secret rolls still go to the GM.

## 0.3.2

- Release pipeline matching the other modules: GitHub Actions runs the tests, builds `module.zip`, attaches it to the release, and publishes full releases to Foundry.
- One update link: the manifest is always `releases/latest/download/module.json`.
- Wiki screenshots, including the setup window.

## 0.3.1

- Wiki: installation, bot setup, Foundry setup, player and GM guides, command reference, per-system pages, how it works, security, troubleshooting.
- Hosting guide for The Forge and other cloud-hosted Foundry (Cloudflare Tunnel, VPS + Caddy, Railway, Fly.io).
- `bot/Dockerfile`.

## 0.3.0

- D&D 5e: targets and attacks vs AC, Apply damage/healing, spell saves (half/none/full on a success), death saves marked on the sheet, Heroic Inspiration rerolls, creature rolls vs PCs.
- PF2e/SF2e: conditions from spell saves, skill actions (Trip, Grapple, Demoralize, Feint…), spell saves for every creature in an area, `/hero`, critical specialization, healing, recovery checks, initiative, group requests, rolling as creatures.

## 0.2.0

- System-agnostic roller (PF2e, SF2e, D&D 5e, Draw Steel, Daggerheart) for several campaigns at once.
