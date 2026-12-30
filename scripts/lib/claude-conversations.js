// The Claude conversations on the bot's computer, as the assistant window uses them (no Foundry globals here).

/** Choices for the picker: [{ id, title, selected }]. The one in use is always there, listed by the bot or not. */
export function conversationOptions(list, connected) {
  const all = [...(list ?? [])];
  if (connected?.id && !all.some((c) => c.id === connected.id)) all.unshift(connected);
  return all.map(({ id, title }) => ({ id, title, selected: id === connected?.id }));
}

/** The earlier questions to send along: not those already saved in the conversation that is asked. */
export function turnsToSend(turns, conversation) {
  return conversation ? turns.filter((t) => t.savedIn !== conversation) : turns;
}
