import { MODULE_ID, getSetting } from './settings.js';
import { botRequest } from './api.js';
import { findChat, pinOf, saveChat } from './assistant-gather.js';
import { addedAs, chatText, matchChats, readExports } from './lib/claude-export.js';
import { PINNED_SHARE, estimateTokens } from './lib/assistant-context.js';
import { escapeHtml } from './lib/assistant-notes.js';

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const MAX_SHOWN = 50;
const PREVIEW_MESSAGES = 6;
const PREVIEW_CHARS = 700;
/** Longest chat the bot takes; the end of a longer one is sent. */
const CHAT_CHARS = 2_900_000;

const t = (key) => game.i18n.localize(`SQUIRE.Assistant.BringIn.${key}`);
const format = (key, data) => game.i18n.format(`SQUIRE.Assistant.BringIn.${key}`, data);
const template = (name) => ({ template: `modules/${MODULE_ID}/templates/${name}.hbs` });
const day = (at) => (at ? new Date(at).toLocaleDateString() : '');
const labelled = (messages) => messages.map((m) => ({ who: m.who === 'gm' ? t('You') : 'Claude', text: m.text }));

/**
 * GM window: continue a Claude Code conversation from the bot's computer, or bring in a copy of a
 * Claude chat (from the account's data export, or pasted) that is saved as a journal page and pinned.
 */
export class BringInApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-bring-in`,
    tag: 'form',
    classes: ['squire-setup'],
    window: { title: 'SQUIRE.Assistant.BringIn.Title', icon: 'fa-solid fa-comments', resizable: true },
    position: { width: 560, height: 'auto' },
    // Closed by hand after saving: a "no" to replacing keeps the pasted text on screen.
    form: { handler: BringInApp.#onSubmit, closeOnSubmit: false, submitOnChange: false },
    actions: {
      copyRequest: BringInApp.#onCopyRequest,
      refreshCode: BringInApp.#onRefreshCode,
      previewCode: BringInApp.#onPreviewCode,
      continueCode: BringInApp.#onContinueCode,
      previewChat: BringInApp.#onPreviewChat,
      openChat: BringInApp.#onOpenChat,
      updateChat: BringInApp.#onUpdateChat,
    },
  };

  // Separate parts, so refreshing one never clears the text pasted in another.
  static PARTS = {
    code: template('claude-code'),
    chat: template('claude-chat'),
    chatList: template('claude-chat-list'),
    form: template('bring-in'),
  };

  #onDone;
  #onConnect;
  #saving = false;
  /** Code tab: { loading } | { error } | { configured, conversations }. */
  #code = { loading: true };
  #codePreview = null;
  /** Chats of the export the GM chose; gone when the window closes. */
  #chats = null;
  #chatError = '';
  #reading = false;
  #query = '';
  #chatPreview = null;
  /** The chat being made into a conversation, and those already made. */
  #starting = null;
  #added = new Set();
  /** Conversations on the bot that were made from a chat: [{ id, title, start, length }]. */
  #known = [];

  /** onDone gets a saved conversation as a pin; onConnect gets { id, title } of one to continue. */
  constructor({ onDone, onConnect, ...options } = {}) {
    super(options);
    this.#onDone = onDone;
    this.#onConnect = onConnect;
  }

  async _prepareContext() {
    const found = this.#chats ? matchChats(this.#chats, this.#query) : [];
    const shown = found.slice(0, MAX_SHOWN);
    return {
      code: {
        ...this.#code,
        rows: (this.#code.conversations ?? []).map((c) => ({ ...c, date: day(c.at), preview: this.#codePreview?.id === c.id ? labelled(this.#codePreview.messages) : null })),
      },
      chat: {
        loaded: !!this.#chats,
        reading: this.#reading,
        error: this.#chatError,
        rows: shown.map((c) => ({
          index: this.#chats.indexOf(c),
          title: c.name,
          date: day(c.at),
          starting: this.#starting === c,
          added: this.#added.has(c),
          known: addedAs(c, this.#known),
          preview: this.#chatPreview === c ? labelled(c.messages.slice(-PREVIEW_MESSAGES).map((m) => ({ ...m, text: m.text.slice(0, PREVIEW_CHARS) }))) : null,
        })),
        more: found.length > shown.length ? format('ChatMore', { shown: shown.length, total: found.length }) : '',
      },
    };
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    this.#loadCode();
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    if (!options.parts?.includes('chat')) return;
    const part = this.parts.chat;
    part.querySelector('input[type="file"]')?.addEventListener('change', (e) => this.#readFiles([...(e.target.files ?? [])]));
    const search = part.querySelector('input[type="search"]');
    search?.addEventListener('input', () => {
      this.#query = search.value;
      this.#show('chatList');
    });
    // Enter would submit the paste form below.
    search?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') e.preventDefault();
    });
  }

  #show(...parts) {
    if (this.rendered) return this.render({ parts });
  }

  async #loadCode() {
    this.#code = { loading: true };
    this.#codePreview = null;
    this.#show('code');
    try {
      this.#code = await botRequest('GET', '/api/assistant/conversations');
    } catch (err) {
      this.#code = { error: err?.status === 404 ? t('CodeOld') : err?.message ?? String(err) };
    }
    this.#show('code');
  }

  async #readFiles(files) {
    if (!files.length || this.#reading) return;
    this.#reading = true;
    this.#chats = null;
    this.#chatPreview = null;
    this.#chatError = '';
    this.#query = '';
    await this.#show('chat', 'chatList');
    try {
      this.#chats = await readExports(files);
      await this.#loadKnown();
    } catch (err) {
      this.#chatError = err?.code ? t(err.code) : String(err?.message ?? err);
    }
    this.#reading = false;
    this.#show('chat', 'chatList');
  }

  /** Which chats the bot has already; none from a bot that is too old to update them. */
  async #loadKnown() {
    this.#known = await botRequest('GET', '/api/assistant/chats').then((r) => r.chats ?? [], () => []);
  }

  static #onRefreshCode() {
    this.#loadCode();
  }

  static async #onPreviewCode(event, target) {
    const { id } = target.dataset;
    if (this.#codePreview?.id === id) this.#codePreview = null;
    else {
      try {
        const { messages } = await botRequest('GET', `/api/assistant/conversations/${encodeURIComponent(id)}`);
        this.#codePreview = { id, messages };
      } catch (err) {
        return ui.notifications.error(`Squire: ${err?.message ?? err}`);
      }
    }
    this.#show('code');
  }

  static async #onContinueCode(event, target) {
    const c = this.#code.conversations?.find((x) => x.id === target.dataset.id);
    if (!c) return;
    await this.#onConnect?.({ id: c.id, title: c.title });
    ui.notifications.info(format('Connected', { name: c.title }));
    await this.close();
  }

  static #onPreviewChat(event, target) {
    const chat = this.#chats?.[Number(target.dataset.index)];
    this.#chatPreview = this.#chatPreview === chat ? null : chat;
    this.#show('chatList');
  }

  static async #onOpenChat(event, target) {
    const chat = this.#chats?.[Number(target.dataset.index)];
    if (!chat) return;
    // As a conversation in the campaign folder when the bot can; otherwise as a journal page.
    if (this.#code.configured) return this.#start(chat);
    const text = chatText(chat.messages);
    if (!(await this.#save(chat.name, text))) return;
    // Pinned text gets a share of the budget; a longer chat is searched for each question.
    if (estimateTokens(text) > (Number(getSetting('assistantBudget')) || 15000) * PINNED_SHARE) ui.notifications.warn(t('ChatLong'));
  }

  /** Makes the chat a Claude conversation on the bot's computer. Stays open: there may be one chat per player. */
  async #start(chat) {
    if (this.#saving) return;
    this.#saving = true;
    this.#starting = chat;
    this.#show('chatList');
    try {
      const made = await botRequest('POST', '/api/assistant/conversations', { name: chat.name, text: chatText(chat.messages, CHAT_CHARS) });
      await this.#onConnect?.(made);
      ui.notifications.info(format('Added', { name: made.title }));
      this.#added.add(chat);
      await this.#loadKnown();
    } catch (err) {
      ui.notifications.error(`Squire: ${err?.message ?? err}`);
    } finally {
      this.#saving = false;
      this.#starting = null;
      this.#show('chatList');
    }
    this.#loadCode();
  }

  /** Adds only the chat's new messages to the conversation made from it, and continues that one. */
  static async #onUpdateChat(event, target) {
    const chat = this.#chats?.[Number(target.dataset.index)];
    const known = chat && addedAs(chat, this.#known);
    if (!known || this.#saving) return;
    this.#saving = true;
    this.#starting = chat;
    this.#show('chatList');
    try {
      const { added } = await botRequest('POST', `/api/assistant/chats/${encodeURIComponent(known.id)}`, { text: chatText(chat.messages, CHAT_CHARS) });
      await this.#onConnect?.({ id: known.id, title: known.title });
      ui.notifications.info(added ? format('Updated', { name: known.title, count: added }) : format('NothingNew', { name: known.title }));
      await this.#loadKnown();
    } catch (err) {
      ui.notifications.error(`Squire: ${err?.message ?? err}`);
    } finally {
      this.#saving = false;
      this.#starting = null;
      this.#show('chatList');
    }
    this.#loadCode();
  }

  static async #onCopyRequest() {
    await game.clipboard.copyPlainText(t('Request'));
    ui.notifications.info(t('RequestCopied'));
  }

  static async #onSubmit(event, form, formData) {
    const name = String(formData.object.name ?? '').trim();
    const text = String(formData.object.text ?? '').trim();
    if (!name || !text) return ui.notifications.warn(t('Missing'));
    await this.#save(name, text);
  }

  /** Saves, pins and closes; false when the GM kept the old one or it failed. */
  async #save(name, text) {
    if (this.#saving) return false;
    this.#saving = true;
    try {
      const existing = findChat(name);
      if (existing) {
        const ok = await DialogV2.confirm({
          window: { title: t('ReplaceTitle') },
          content: `<p>${escapeHtml(format('ReplaceConfirm', { name: existing.name }))}</p>`,
          rejectClose: false,
        });
        if (!ok) return false;
      }
      const page = await saveChat(name, text);
      await this.#onDone?.(pinOf(page));
      ui.notifications.info(t('Done'));
      await this.close();
      return true;
    } catch (err) {
      ui.notifications.error(`Squire: ${err?.message ?? err}`);
      return false;
    } finally {
      this.#saving = false;
    }
  }
}
