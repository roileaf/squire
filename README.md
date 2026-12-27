<p align="center"><img src="assets/squire-icon.png" alt="Squire" width="160"></p>

# Squire

*Roll from Discord. Help for the GM in Foundry.* (Formerly **Discord Roller**.)

Let your players roll their Foundry VTT characters from **Discord, between sessions**: Foundry closed, no GM online, real character modifiers. Every roll comes back into Foundry chat the next time a GM opens the world.

Works with **Pathfinder 2e, Starfinder 2e, D&D 5e, Draw Steel and Daggerheart**, for several campaigns at once.

📖 **[Read the wiki](https://github.com/roileaf/squire/wiki)** for setup, player and GM guides, and per-system details.

<p>
  <img src="docs/images/strike-hit.png" width="32%" alt="An attack against a target, with the automatic damage request">
  <img src="docs/images/spell-save-gm.png" width="32%" alt="GM DM for a Fireball: each creature's save and damage share">
  <img src="docs/images/trip-gm.png" width="32%" alt="Trip judged against the creature's Reflex DC, with Apply Prone">
</p>

<sub>Rendered from the bot's real output, using sample characters. More on the <a href="https://github.com/roileaf/squire/wiki">wiki</a>.</sub>

## Features

- **`/roll` anything your character can roll.** The form's roll list covers checks, saves, skills, attacks, spells and abilities, with MAP, advantage, edges and banes, and Hope and Fear. `/r` rolls free dice, with a note if you like: `/r 1d20+5 "upkeep"`.
- **DCs stay private.** Every roll is DM'd to the GM, who sets the DC or difficulty and can **reveal** just the outcome. `/request` asks one player or the whole party for a roll.
- **Combat, without opening Foundry** (PF2e/SF2e, and D&D 5e for most of it):
  - attacks judged against a target's AC, with damage requested automatically on a hit;
  - **Apply damage / healing** to tokens from the GM DM, with resistances and weaknesses;
  - **spell saves** for every creature in an area, with damage shares and conditions;
  - skill actions (Trip, Grapple, Demoralize…), critical specialization and damage situations (PF2e);
  - Hero Point / Inspiration rerolls, initiative into the combat tracker, recovery checks and death saves;
  - GMs roll as creatures against PCs.
- **A battle map in Discord.** `/map` shows the active scene with a lettered grid; players move their tokens with arrows or "go to F7", around walls and enemies, with distance counted against their Speed. Moves land in Foundry when the GM opens the world.
- **`/search` the compendiums** from Discord: spells, feats, items, actions, conditions, with their traits, details and full text. The GM picks which compendiums are searchable.
- **Kingmaker kingdom turns** (PF2e, with PF2e Kingmaker Tools): `/kingdom` shows the kingdom, rolls activities with its real modifiers, and runs the turn steps, with Apply buttons for the GM.
- **Live GM assistant (optional).** A GM-only window listens to your Discord voice channel and suggests what an NPC says or what happens next, from the transcript, your journals and the scene. Off by default; see the wiki's Live Assistant page.
- **Everything ends up in Foundry.** Discord rolls are imported into chat. Approved changes are applied as soon as a GM has the world open.

## Install

Squire isn't in Foundry's package browser: Foundry doesn't list modules that need a separate program, and this one needs a Discord bot that you host yourself. Install it from the manifest URL instead. Updates still arrive through Foundry's module list like any other module.

In Foundry's **Add-on Modules → Install Module**, paste the manifest URL:

```
https://github.com/roileaf/squire/releases/latest/download/module.json
```

Then set up the bot, which you host yourself: **[Installation](https://github.com/roileaf/squire/wiki/Installation) → [Bot Setup](https://github.com/roileaf/squire/wiki/Bot-Setup) → [Foundry Setup](https://github.com/roileaf/squire/wiki/Foundry-Setup)**.

**On The Forge or other cloud hosting?** The bot runs elsewhere (home PC + Cloudflare Tunnel, a VPS, Railway or Fly.io; a `Dockerfile` is included). See **[Hosting](https://github.com/roileaf/squire/wiki/Hosting)**.

> ⚠️ Run the bot **outside** Foundry's Data folder. Foundry serves module files publicly, so the bot's `.env` token would leak. See [Security](https://github.com/roileaf/squire/wiki/Security).

## Status

PF2e has been played live. SF2e, D&D 5e, Draw Steel and Daggerheart have only been tested against sample data so far. [Issues and feedback welcome](https://github.com/roileaf/squire/issues).

## Development

```bash
npm test          # module helpers + bot tests
```

The module lives in `scripts/` (system adapters in `scripts/adapters/`); the bot lives in `bot/`. See [How It Works](https://github.com/roileaf/squire/wiki/How-It-Works) for the architecture.

## License

See [LICENSE](LICENSE).
