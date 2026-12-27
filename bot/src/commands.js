// Slash command definitions (raw Discord API JSON). Same for every game system.
// The base commands have no options (only /assistant, below, takes a subcommand): each opens a form (a private message with menus, or a pop-up).
// /r is the exception: it is typed on one line, e.g. /r 1d20+5 "upkeep". Its dice are required so Discord puts the cursor there.
export const commands = [
  { name: 'roll', description: 'Roll anything your character can roll (opens a form: skills, saves, attacks, …)' },
  {
    name: 'r',
    description: 'Roll any dice, e.g. 2d6+3 or 4d6kh3, with a note if you like: 1d20+5 "upkeep"',
    options: [
      { type: 3, name: 'formula', description: 'The dice, then a note in quotes if you like: 1d20+5 "upkeep"', required: true, max_length: 200 },
      { type: 5, name: 'secret', description: 'Only the GM sees the result' },
    ],
  },
  { name: 'request', description: 'GM only: ask players to roll (opens a form: who, what, target, hidden DCs)' },
  { name: 'target', description: 'GM only: set the creature attacks in this thread are against (opens a pop-up)' },
  { name: 'hero', description: 'GM only: give or take away Hero Points (opens a pop-up)' },
  { name: 'kingdom', description: 'Kingmaker kingdom turn: status, activity and event checks, GM turn steps (opens a menu)' },
  { name: 'map', description: 'Show the battle map and move your token (walls and creatures count)' },
  { name: 'search', description: 'Look up a spell, feat, item, action or condition from the compendiums (opens a pop-up)' },
  { name: 'link', description: 'Show your Discord ID, this channel ID and your linked character' },
];

const assistantCommand = {
  name: 'assistant',
  description: 'GM assistant voice transcription: opt out or back in',
  options: [
    { type: 1, name: 'optout', description: 'Stop the bot transcribing your voice (and delete what it has)' },
    { type: 1, name: 'optin', description: 'Allow the bot to transcribe your voice for the GM assistant again' },
  ],
};

/** The commands to register: the base set, plus /assistant when ASSISTANT=on. */
export function commandsFor(env = process.env) {
  return env.ASSISTANT === 'on' ? [...commands, assistantCommand] : [...commands];
}
