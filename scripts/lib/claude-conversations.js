// The Claude conversations on the bot's computer, as the assistant window uses them (no Foundry globals here).

/** Choices for the picker: [{ id, title, selected }]. The one in use is always there, listed by the bot or not. */
export function conversationOptions(list, connected) {
  const all = [...(list ?? [])];
  if (connected?.id && !all.some((c) => c.id === connected.id)) all.unshift(connected);
  return all.map(({ id, title }) => ({ id, title, selected: id === connected?.id }));
}

/**
 * What the window shows for a conversation: its saved history ({ turns, more }), then what was asked here
 * and is saved nowhere. Without a conversation only the latter.
 */
export function threadFor(turns, conversation, history) {
  const past = (history?.turns ?? []).map(({ question, answer }) => ({ question, answer, savedIn: conversation }));
  if (past.length && history.more) past[0].more = true;
  return [...past, ...turns.filter((t) => !t.savedIn)];
}

const MAX_SHOWN = 30;

/** The turns to keep on screen: the oldest go first, but only those a Claude conversation holds. */
export function latestTurns(turns) {
  let over = turns.length - MAX_SHOWN;
  const kept = turns.filter((t) => !(over > 0 && t.savedIn && over--));
  return kept.length < turns.length ? [{ ...kept[0], more: true }, ...kept.slice(1)] : turns;
}

/** The earlier questions to send along: not those already saved in the conversation that is asked. */
export function turnsToSend(turns, conversation) {
  return conversation ? turns.filter((t) => t.savedIn !== conversation) : turns;
}
