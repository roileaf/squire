/** Minimal fakes of discord.js objects used by handlers. */

export function makeClient({ failDmFor = new Set(), channelError = null, editError = null } = {}) {
  const sent = []; // { userId, payload }
  const channelMessages = []; // { channelId, payload }
  const edits = []; // { channelId, messageId, payload }
  let nextMsg = 1000;
  const client = {
    sent,
    channelMessages,
    edits,
    users: {
      async fetch(id) {
        return {
          id,
          async send(payload) {
            if (failDmFor.has(id)) throw new Error('Cannot send messages to this user');
            const msg = { id: String(nextMsg++), channelId: `dm-${id}` };
            sent.push({ userId: id, payload, msg });
            return msg;
          },
        };
      },
    },
    channels: {
      async fetch(channelId) {
        if (channelError && !String(channelId).startsWith('dm-')) throw channelError;
        return {
          id: channelId,
          async send(payload) {
            const id = String(nextMsg++);
            channelMessages.push({ channelId, payload, id });
            return { id };
          },
          messages: {
            async edit(messageId, payload) {
              if (editError && !String(channelId).startsWith('dm-')) throw editError;
              edits.push({ channelId, messageId, payload });
            },
          },
        };
      },
    },
  };
  return client;
}

function optionsFrom(values) {
  return {
    getString: (n) => values[n] ?? null,
    getInteger: (n) => values[n] ?? null,
    getBoolean: (n) => values[n] ?? null,
    getUser: (n) => (values[n] ? { id: values[n] } : null),
    getSubcommand: () => values.__sub ?? null,
    get: (n) => (values[n] !== undefined ? { value: values[n] } : null),
    getFocused: (full) => (full ? values.__focused : values.__focused?.value),
  };
}

let nextReplyId = 1;

/** Generic interaction fake recording replies. */
export function makeInteraction({ type = 'command', commandName, userId, values = {}, customId, channelId = 'chan1', parentId = null, fields = {} }) {
  const calls = { replies: [], modals: [], responds: [], messageEdits: [], defers: [], edits: [], updates: [], cardEdits: [] };
  const i = {
    calls,
    commandName,
    customId,
    user: { id: userId, username: `user${userId}`, displayName: `User ${userId}` },
    guildId: 'guild1',
    channelId,
    channel: { id: channelId, parentId },
    options: optionsFrom(values),
    fields: { getTextInputValue: (n) => fields[n], getStringSelectValues: (n) => (fields[n] === undefined ? undefined : [].concat(fields[n])) },
    message: { id: 'origmsg', async edit(payload) { calls.messageEdits.push(payload); } },
    // Edits this interaction's own private messages, by id.
    webhook: { async editMessage(id, payload) { calls.cardEdits.push({ id, payload }); } },
    replied: false,
    async reply(payload) {
      calls.replies.push(payload);
      i.replied = true;
      i._replyId = String(nextReplyId++);
    },
    async update(payload) {
      calls.updates.push(payload);
    },
    async deferReply(payload) {
      calls.defers.push(payload ?? {});
      i.deferred = true;
    },
    async editReply(payload) {
      calls.edits.push(payload);
    },
    async fetchReply() {
      return { id: i._replyId, channelId };
    },
    async followUp(payload) {
      calls.replies.push(payload);
      return { id: String(nextReplyId++), channelId };
    },
    async showModal(modal) {
      calls.modals.push(modal);
    },
    async respond(choices) {
      calls.responds.push(choices);
    },
    isChatInputCommand: () => type === 'command',
    isAutocomplete: () => type === 'autocomplete',
    isButton: () => type === 'button',
    isModalSubmit: () => type === 'modal',
    isStringSelectMenu: () => type === 'select',
  };
  return i;
}
