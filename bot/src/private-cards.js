// GM results (secret ones, and the outcome of a DC they set in the channel) shown in the channel as "Only you can see this" messages instead of DMs.
//
// Discord only allows one through something that GM just did (a command, button or menu), and only for
// 15 minutes after it; the message can be edited for as long. Such an action is a "door" here:
// { i, at }. Everything lives in memory: after a restart the doors are gone and results go by DM.

/** A little under Discord's 15 minutes, so a door isn't used as it closes. */
export const DOOR_MS = 14 * 60_000;

const UNKNOWN_MESSAGE = 10008; // the GM dismissed it

export function createPrivateCards({ ephemeral, now = Date.now }) {
  const requests = new Map(); // request id -> door of the GM who sent it
  const clicks = new Map(); // user id -> door of their last button, menu or pop-up
  const cards = new Map(); // `${what}:${userId}` -> the door the card was shown through, and its messageId

  const open = (door) => !!door && now() - door.at < DOOR_MS;
  function remember(map, key, door) {
    for (const [k, d] of map) if (!open(d)) map.delete(k);
    map.set(key, door);
  }
  const entryFor = (userId, door) => ({ userId, channelId: door.i.channelId, private: true });

  /** Show a card through a door, as a new message. Throws when Discord refuses. */
  async function show(what, userId, door, payload) {
    const msg = await door.i.followUp({ ...payload, flags: ephemeral });
    remember(cards, `${what}:${userId}`, { ...door, messageId: msg.id });
    return entryFor(userId, door);
  }

  return {
    noteRequest: (id, i) => remember(requests, id, { i, userId: i.user.id, at: now() }),
    noteClick: (i) => remember(clicks, i.user.id, { i, at: now() }),

    /** The door to the GM who sent this request, while it's open. */
    requestDoor(id, userId) {
      const door = requests.get(id);
      return open(door) && door.userId === userId ? door : null;
    },

    /** The door of a GM's last button or pop-up in this channel, while it's open. */
    clickDoor(userId, channelId) {
      const door = clicks.get(userId);
      return open(door) && door.i.channelId === channelId ? door : null;
    },

    show,
    showNow: (what, i, payload) => show(what, i.user.id, { i, at: now() }, payload),

    /** The card is the reply to the GM's own command. */
    async reply(what, i, payload) {
      const at = now();
      await i.reply({ ...payload, flags: ephemeral });
      const messageId = await i.fetchReply().then((m) => m.id, () => null);
      if (messageId) remember(cards, `${what}:${i.user.id}`, { i, at, messageId });
      return entryFor(i.user.id, { i });
    },

    /**
     * Bring a card up to date: edit it, or once it's too old show it again through the click that changed
     * it (in the same channel). Returns its entry, or null when neither works (send a DM).
     */
    async update(what, entry, payload) {
      const card = cards.get(`${what}:${entry.userId}`);
      if (open(card)) {
        try {
          await card.i.webhook.editMessage(card.messageId, payload);
          return entry;
        } catch (err) {
          if (err?.code === UNKNOWN_MESSAGE) return entry;
        }
      }
      const click = clicks.get(entry.userId);
      if (!open(click) || click.i.channelId !== entry.channelId) return null;
      return show(what, entry.userId, click, payload).catch(() => null);
    },
  };
}
