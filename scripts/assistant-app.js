import { MODULE_ID, getSetting, setSetting } from './settings.js';
import { botRequest, botStream, notifyOnce } from './api.js';
import { appendToNotes, gatherContext, isChats, linkTargets, pinOf } from './assistant-gather.js';
import { BringInApp } from './bring-in-app.js';
import { conversationText, followUpQuery, historyFor, historyTokens } from './lib/assistant-chat.js';
import { caughtUp, conversationOptions, latestTurns, threadFor, turnsToSend } from './lib/claude-conversations.js';
import { linkIndex, plainAnswer, resolveLink } from './lib/assistant-links.js';
import { spellingMap } from './lib/assistant-notes.js';
import { quickQuery, quickRequest, statusKey, answerBlocks, lineDir, textDir, formatUsage, nearBottom, sourcesLine, campaignVocabulary, localOptions, sourceTitles, askLocal, modelBadge, sceneTexts, followsEnd } from './lib/assistant-ui.js';

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const APP_ID = `${MODULE_ID}-assistant`;
/** Answer languages: [name sent to the model, label shown]. '' = Auto (follow the question / table talk). */
const ANSWER_LANGUAGES = [
  ['', ''],
  ['Hebrew', 'עברית (Hebrew)'],
  ['English', 'English'],
  ['Arabic', 'العربية (Arabic)'],
  ['Russian', 'Русский (Russian)'],
  ['Spanish', 'Español (Spanish)'],
  ['French', 'Français (French)'],
  ['German', 'Deutsch (German)'],
  ['Portuguese', 'Português (Portuguese)'],
  ['Italian', 'Italiano (Italian)'],
  ['Polish', 'Polski (Polish)'],
];
const POLL_MS = 2000;
/** How often an open window looks for messages written in its conversation elsewhere. */
const CATCH_UP_MS = 6000;
const PART_CLASS = { label: 'squire-label', stage: 'squire-stage', speech: 'squire-speech', strong: 'squire-strong' };

const LINK_ICON = { actor: 'fa-user', journal: 'fa-book-open', page: 'fa-file-lines' };

/** A Foundry content link (Foundry's own click and drag handlers open it); text via textContent. */
function contentLink(doc, text) {
  const a = document.createElement('a');
  a.className = 'content-link squire-link';
  a.draggable = true;
  a.dataset.link = '';
  a.dataset.uuid = doc.uuid;
  a.dataset.tooltip = doc.name;
  const icon = document.createElement('i');
  icon.className = `fa-solid ${LINK_ICON[doc.kind] ?? 'fa-link'}`;
  a.append(icon, document.createTextNode(text));
  return a;
}

/**
 * Renders answer text as paragraphs and lists, each line with its own direction. Model text only
 * ever goes in via textContent. Marked names that `links` resolves become content links.
 */
function paintAnswer(el, text, links = null) {
  const line = (tag, parts, quote) => {
    const node = document.createElement(tag);
    node.dir = lineDir(parts.map((p) => p.text).join(''));
    for (const p of parts) {
      const span = document.createElement('span');
      // Scenes often come with their speech in bold: show it as speech, so bold still stands out.
      const kind = quote && p.kind === 'strong' && /^["“„״]/.test(p.text) ? 'speech' : p.kind;
      if (PART_CLASS[kind]) span.className = PART_CLASS[kind];
      const doc = p.ref && links ? resolveLink(links, p.ref) : null;
      if (doc) span.append(contentLink(doc, p.text));
      else span.textContent = p.text;
      node.append(span);
    }
    if (parts.some((p) => p.kind === 'speech')) node.classList.add('squire-say');
    return node;
  };
  const draw = (b) => {
    if (b.type === 'p') return line('p', b.parts, b.quote);
    if (b.type === 'h') {
      const h = document.createElement('h4');
      h.className = 'squire-branch';
      h.dir = 'auto';
      h.textContent = b.text;
      return h;
    }
    if (b.type === 'table') {
      const table = document.createElement('table');
      table.className = 'squire-table';
      table.dir = lineDir(b.rows.flat(2).map((p) => p.text).join(' ')).replace('auto', 'ltr');
      for (const [i, cells] of b.rows.entries()) {
        const tr = document.createElement('tr');
        tr.append(...cells.map((parts) => line(i ? 'td' : 'th', parts, b.quote)));
        table.append(tr);
      }
      return table;
    }
    const ul = document.createElement('ul');
    // dir="auto" on the list would skip its items (they carry their own dir), so take the direction of most of its text
    ul.dir = lineDir(b.items.flat().map((p) => p.text).join(' ')).replace('auto', 'ltr');
    ul.append(...b.items.map((parts) => line('li', parts, b.quote)));
    return ul;
  };
  const nodes = [];
  let quote = null;
  for (const b of answerBlocks(text)) {
    if (!b.quote) quote = null;
    else if (!quote) {
      quote = document.createElement('blockquote');
      quote.className = 'squire-passage';
      quote.dir = textDir(text);
      nodes.push(quote);
    }
    if (quote) quote.append(draw(b));
    else nodes.push(draw(b));
  }
  el.replaceChildren(...nodes);
}

/**
 * The open conversation, oldest turn first: { question, answer, links, answeredBy, sources, sourceList }.
 * Kept here, not in the window, so it survives closing and reopening it. A reload clears it; what was saved in
 * a Claude conversation is then read back from there.
 */
let turns = [];

/** A "Copy scene" button under each passage for the players; it copies that passage alone. */
function addSceneButtons(reply) {
  reply.querySelectorAll('blockquote.squire-passage').forEach((passage, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'squire-chip squire-copy-scene';
    button.dataset.action = 'copyScene';
    button.dataset.scene = i;
    button.dataset.tooltip = t('CopySceneHint');
    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-copy';
    button.append(icon, document.createTextNode(` ${t('CopyScene')}`));
    passage.after(button);
  });
}

/** One question and its answer; everything typed or written by the model goes in as text. */
function turnElement(turn) {
  const el = document.createElement('article');
  el.className = 'squire-turn';
  const asked = document.createElement('p');
  asked.className = 'squire-asked';
  asked.dir = 'auto';
  asked.textContent = turn.question;
  const reply = document.createElement('div');
  reply.className = 'squire-reply';
  paintAnswer(reply, turn.answer, turn.links);
  if (!turn.writing) addSceneButtons(reply);
  el.append(asked, reply);
  return el;
}

const STREAM_LOCKED = 'select[name="conversation"], [data-action="disconnect"], [data-action="newConversation"], [data-action="copyConversation"], [data-action="ask"], [data-action="quick"], [data-action="depth"], [data-action="save"], [data-action="copy"]';

const t = (key) => game.i18n.localize(`SQUIRE.Assistant.${key}`);

const QUICK_LABEL = { npc: 'Npc', here: 'Here', next: 'Next', name: 'Name' };

/** How a quick button's question reads in the conversation: "What would they say? (Oleg) · typed detail". */
function quickLabel({ quick, target, question }) {
  const label = t(`Quick.${QUICK_LABEL[quick]}`);
  return [target ? `${label} (${target})` : label, question].filter(Boolean).join(' · ');
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Hover text for the sources line: the hint, then every source on its own line (the line itself is cut). */
function sourcesTooltip(list) {
  const hint = `<em>${escapeHtml(t('SourcesHint'))}</em>`;
  return list.length ? `${hint}<br>${list.map((s) => `• ${escapeHtml(s)}`).join('<br>')}` : hint;
}

/** Hover text for the model's name: what it is, and the token counts. */
const modelTooltip = (usage) => [t('ModelHint'), usage && escapeHtml(usage), usage && `<em>${escapeHtml(t('UsageHint'))}</em>`].filter(Boolean).join('<br>');
const world = () => game.world.id;

/** The Claude conversation every question continues: { id, title }, or null. */
const connected = () => {
  const c = getSetting('assistantConversation');
  return c?.id ? c : null;
};

/** Campaign names that help the transcriber spell them: PCs, tokens on the scene, places, NPCs, journals. */
function listenVocabulary() {
  const notesId = getSetting('assistantNotesId');
  return campaignVocabulary([
    game.actors.filter((a) => a.hasPlayerOwner && a.type === 'character').map((a) => a.name),
    (canvas?.tokens?.placeables ?? []).map((t) => t.name),
    [canvas?.scene?.name],
    game.scenes.map((s) => s.name),
    game.actors.filter((a) => !a.hasPlayerOwner).map((a) => a.name),
    game.journal.filter((j) => j.id !== notesId && !isChats(j)).map((j) => j.name),
  ]);
}

/** The GM's name spellings for speakers (the Name spellings window). */
const spellings = () => spellingMap(getSetting('assistantNames'));

/** The transcriber row: its state and which buttons fit it (only when the bot runs the transcriber). */
function transcriberRow(stt) {
  const state = stt?.process ?? null;
  const known = ['stopped', 'loading', 'running', 'waiting', 'external'];
  return {
    managed: !!stt?.managed,
    loading: state === 'loading' || state === 'waiting',
    label: game.i18n.localize(`SQUIRE.Assistant.Stt.State.${known.includes(state) ? state : 'stopped'}`),
    live: state === 'running' || state === 'external',
    canStart: state === 'stopped' || state === 'waiting',
    canStop: state === 'loading' || state === 'running' || state === 'waiting',
    canRestart: state === 'loading' || state === 'running',
  };
}

/** GM-only window onto the bot's live assistant: listen in voice, ask, save to the notes journal. */
export class AssistantApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: APP_ID,
    classes: ['squire-assistant'],
    window: { title: 'SQUIRE.Assistant.Title', icon: 'fa-solid fa-hat-wizard', resizable: true },
    position: { width: 460, height: 720 },
    actions: {
      listen: AssistantApp.#onListen,
      stop: AssistantApp.#onStop,
      sttCheck: AssistantApp.#onSttCheck,
      sttControl: AssistantApp.#onSttControl,
      clearTranscript: AssistantApp.#onClearTranscript,
      ask: AssistantApp.#onAsk,
      quick: AssistantApp.#onQuick,
      depth: AssistantApp.#onDepth,
      cancel: AssistantApp.#onCancel,
      save: AssistantApp.#onSave,
      copy: AssistantApp.#onCopy,
      copyScene: AssistantApp.#onCopyScene,
      showOptions: AssistantApp.#onShowOptions,
      showPacks: AssistantApp.#onShowPacks,
      closeSheet: AssistantApp.#onCloseSheet,
      newConversation: AssistantApp.#onNewConversation,
      copyConversation: AssistantApp.#onCopyConversation,
      bringIn: AssistantApp.#onBringIn,
      endSession: AssistantApp.#onEndSession,
      approveSummary: AssistantApp.#onApproveSummary,
      savePacks: AssistantApp.#onSavePacks,
      unpin: AssistantApp.#onUnpin,
      pinSelected: AssistantApp.#onPinSelected,
    },
  };

  static PARTS = {
    status: { template: `modules/${MODULE_ID}/templates/assistant-status.hbs` },
    main: { template: `modules/${MODULE_ID}/templates/assistant.hbs`, scrollable: ['.squire-assistant-packs'] },
  };

  #status = null;
  #statusError = null;
  #channels = [];
  #channel = '';
  #timer = null;
  #statusKey = null;
  #localKey = JSON.stringify(null);

  #question = '';
  /** Where the GM scrolled the conversation to; null: show the latest question. */
  #threadScroll = null;
  /** While an answer streams in: scroll down with the text, until the GM scrolls up. */
  #follow = true;
  #streaming = false;
  #controller = null;
  /** Deep to start with in a Claude conversation: the stronger model keeps its way of writing. */
  #depth = connected() ? 'deep' : 'fast';
  #summaryDraft = null;
  #busy = false;
  #summarising = false;
  /** What covers the answer, opened from the window's menu: 'options', 'packs' or null. */
  #sheet = null;
  #usage = { sent: 0, received: 0, session: 0 };
  #linesFollow = true;
  #linesScroll = 0;
  /** The bot's Claude conversations, for the picker. */
  #conversations = [];
  /** Reading the connected conversation's history; a question waits for it. */
  #reading = null;
  /** When the history was last asked for, and its state then: { id, at }; at is undefined on an older bot. */
  #caughtUpAt = 0;
  #historyState = null;
  /** The conversation the GM was told is open elsewhere, so nothing is saved in it. */
  #unsaved = null;

  /** What a session needs once goes in the header menu, before Foundry's own entries. */
  _getHeaderControls() {
    return [
      { icon: 'fa-solid fa-flag-checkered', label: 'SQUIRE.Assistant.EndSession', action: 'endSession', visible: () => !this.#streaming && !this.#summarising && this.#summaryDraft === null },
      { icon: 'fa-solid fa-sliders', label: 'SQUIRE.Assistant.Options', action: 'showOptions' },
      { icon: 'fa-solid fa-book-atlas', label: 'SQUIRE.Assistant.Sources', action: 'showPacks' },
      ...super._getHeaderControls(),
    ];
  }

  async _prepareContext() {
    const status = this.#status;
    const last = turns.at(-1);
    const chosen = new Set(getSetting('assistantPacks') ?? []);
    const packs = game.packs
      .filter((p) => p.documentName === 'JournalEntry')
      .map((p) => ({ id: p.collection, label: `${p.title} (${p.metadata.packageName})`, checked: chosen.has(p.collection) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return {
      status,
      error: this.#statusError,
      listening: !!status?.listening,
      listeningIn: status?.listening ? game.i18n.format('SQUIRE.Assistant.ListeningIn', { channel: status.channel?.name ?? '?', people: status.people ?? 0 }) : '',
      sttDown: status?.stt?.ok === false,
      stt: transcriberRow(status?.stt),
      lines: status?.lines ?? [],
      channels: this.#channels.map((c) => ({ ...c, selected: c.id === this.#channel })),
      question: this.#question,
      hasTurns: turns.length > 0,
      streaming: this.#streaming,
      busy: this.#busy,
      summarising: this.#summarising,
      modelTooltip: modelTooltip(formatUsage(this.#usage)),
      showOptions: this.#sheet === 'options',
      showPacks: this.#sheet === 'packs',
      sources: last?.sources ?? '',
      sourcesTooltip: sourcesTooltip(last?.sourceList ?? []),
      deep: this.#depth === 'deep',
      summaryDraft: this.#summaryDraft,
      hasSummary: this.#summaryDraft !== null,
      packs,
      conversations: conversationOptions(this.#conversations, connected()),
      connected: !!connected(),
      pins: getSetting('assistantPinned') ?? [],
      languages: ANSWER_LANGUAGES.map(([value, label]) => ({ value, label: value ? label : t('Language.Auto'), selected: value === (getSetting('assistantLanguage') ?? '') })),
      local: localOptions(status, getSetting('assistantLocal')).map((o) => ({ ...o, label: `SQUIRE.Assistant.Local.${{ summary: 'Summary', fast: 'Fast', typed: 'Typed' }[o.key]}` })),
      model: modelBadge(last?.answeredBy ?? {}),
    };
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    // The whole window takes drops of journals, pages and actors (the root element survives re-renders).
    this.element.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.element.classList.add('squire-dragover');
    });
    this.element.addEventListener('dragleave', (e) => {
      if (!this.element.contains(e.relatedTarget)) this.element.classList.remove('squire-dragover');
    });
    this.element.addEventListener('drop', (e) => this.#onDrop(e));
    this.#loadConversations();
    this.#readHistory();
    this.#refresh();
    this.#timer = setInterval(() => {
      this.#refresh();
      this.#catchUp();
    }, POLL_MS);
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    // Listeners go on the freshly rendered part only (the status part re-renders every poll).
    const parts = options.parts ?? [];
    if (parts.includes('status')) {
      this.parts.status?.querySelector('select[name="channel"]')?.addEventListener('change', (e) => {
        this.#channel = e.target.value;
      });
      // The transcript follows the newest line unless the GM scrolled up to read; then it stays put.
      const lines = this.parts.status?.querySelector('.squire-assistant-lines');
      if (lines) {
        lines.scrollTop = this.#linesFollow ? lines.scrollHeight : this.#linesScroll;
        lines.addEventListener('scroll', () => {
          this.#linesFollow = nearBottom(lines);
          this.#linesScroll = lines.scrollTop;
        }, { passive: true });
      }
    }
    if (parts.includes('main')) {
      const main = this.parts.main;
      const questionBox = main?.querySelector('textarea[name="question"]');
      questionBox?.addEventListener('input', (e) => {
        this.#question = e.target.value;
      });
      // Enter asks; Shift+Enter is a new line (and Enter while an IME is composing is left alone).
      questionBox?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        AssistantApp.#onAsk.call(this);
      });
      main?.querySelector('textarea[name="summary"]')?.addEventListener('input', (e) => {
        this.#summaryDraft = e.target.value;
      });
      main?.querySelector('select[name="conversation"]')?.addEventListener('change', (e) => {
        const { value, selectedOptions } = e.target;
        this.#connect(value ? { id: value, title: selectedOptions[0].textContent.trim() } : null);
      });
      main?.querySelector('select[name="language"]')?.addEventListener('change', (e) => setSetting('assistantLanguage', e.target.value));
      // "Use local model" ticks save straight away; the next ask or summary follows them.
      main?.querySelectorAll('input[name^="local."]').forEach((box) => box.addEventListener('change', async () => {
        const prefs = { ...(getSetting('assistantLocal') ?? {}), [box.name.slice(6)]: box.checked };
        await setSetting('assistantLocal', prefs);
      }));
      // The list can arrive while this redraw, made without it, is still under way.
      this.#fillPicker();
      this.#lockForStream(this.#streaming);
      this.#showThinking(this.#streaming && !turns.at(-1)?.answer);
      this.#answerEl()?.addEventListener('scroll', () => this.#noteScroll(), { passive: true });
      this.#paintThread();
    }
  }

  _onClose(options) {
    clearInterval(this.#timer);
    this.#timer = null;
    this.#controller?.abort();
    super._onClose?.(options);
  }

  /**
   * Polls the bot status (and channels when idle) and re-renders only the status part, and only
   * when what it shows changed. Never while the GM has the channel picker focused (a re-render closes it).
   */
  async #refresh() {
    try {
      this.#status = await botRequest('GET', `/api/assistant/status?world=${encodeURIComponent(world())}`);
      this.#statusError = null;
      if (!this.#status.listening) {
        this.#channels = (await botRequest('GET', '/api/assistant/channels')).channels ?? [];
        if (!this.#channels.some((c) => c.id === this.#channel)) this.#channel = this.#channels[0]?.id ?? '';
      }
      if (this.#status.stt?.ok === false) notifyOnce(t('SttDown'));
    } catch (err) {
      this.#status = null;
      this.#statusError = err?.status === 404 ? t('Off') : err?.message ?? String(err);
    }
    if (!this.rendered) return;
    // Which local models the bot has rarely changes (bot restart); then redraw the main part's ticks,
    // but not while the GM is typing there (try again on the next poll).
    const localKey = JSON.stringify(this.#status?.local ?? null);
    if (localKey !== this.#localKey && !this.parts.main?.contains(document.activeElement)) {
      this.#localKey = localKey;
      this.render({ parts: ['main'] });
    }
    const picker = this.parts.status?.querySelector('select[name="channel"]');
    if (picker && picker === document.activeElement) return;
    const key = statusKey({ status: this.#status, error: this.#statusError, channels: this.#channels, channel: this.#channel });
    if (key === this.#statusKey) return;
    this.#statusKey = key;
    this.render({ parts: ['status'] });
  }

  /** Indeterminate bar + "Thinking…" in the answer panel until the first chunk arrives. */
  #showThinking(on) {
    this.element?.querySelector('.squire-thinking')?.classList.toggle('hidden', !on);
  }

  /** While streaming: disable ask/quick/save buttons and show Cancel, without re-rendering. */
  #lockForStream(on) {
    const el = this.element;
    if (!el) return;
    for (const b of el.querySelectorAll(STREAM_LOCKED)) b.disabled = on;
    el.querySelector('[data-action="cancel"]')?.classList.toggle('hidden', !on);
  }

  #answerEl() {
    return this.element?.querySelector('.squire-answer');
  }

  /** Redraws the whole conversation in place, and what depends on there being one. */
  #paintThread() {
    const el = this.#answerEl();
    if (!el) return;
    const at = this.#threadScroll;
    el.replaceChildren(...turns.map(turnElement));
    if (turns[0]?.more) el.dataset.more = t('MoreInClaude');
    else delete el.dataset.more;
    if (at === null) this.#showLatest();
    else el.scrollTop = at;
    for (const b of this.element.querySelectorAll('.squire-when-asked')) b.classList.toggle('hidden', !turns.length);
    const box = this.element.querySelector('textarea[name="question"]');
    if (box) box.placeholder = t(turns.length ? 'FollowUpPlaceholder' : 'AskPlaceholder');
  }

  /** A scroll the window did not make itself: up means the GM is reading there, back at the bottom means go on following. */
  #noteScroll() {
    const el = this.#answerEl();
    if (!el) return;
    this.#follow = followsEnd(this.#follow, this.#threadScroll ?? 0, el);
    this.#threadScroll = el.scrollTop;
  }

  /** Scrolls to the end of the text, while following it. */
  #followText() {
    const el = this.#answerEl();
    if (!el || !this.#follow) return;
    el.scrollTop = el.scrollHeight;
    this.#threadScroll = el.scrollTop;
  }

  /** Scrolls the latest question to the top, or as far as the text under it allows. */
  #showLatest() {
    const el = this.#answerEl();
    const turn = el?.lastElementChild;
    if (!turn) return;
    el.scrollTop += turn.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientTop;
    this.#threadScroll = el.scrollTop;
  }

  /** The question box's text, here and on screen. */
  #setQuestion(text) {
    this.#question = text;
    const box = this.element?.querySelector('textarea[name="question"]');
    if (box) box.value = text;
  }

  /** Writes the answering model's badge in place (no re-render). */
  #paintModel() {
    const el = this.element?.querySelector('.squire-model');
    if (!el) return;
    const by = turns.at(-1)?.answeredBy;
    const label = modelBadge(by ?? {});
    el.textContent = label;
    el.classList.toggle('hidden', !label);
    el.classList.toggle('local', !!by?.local);
  }

  /** Writes the usage readout (hover text of the model's name) in place (no re-render). */
  #paintUsage() {
    const el = this.element?.querySelector('.squire-model');
    if (el) el.dataset.tooltipHtml = modelTooltip(formatUsage(this.#usage));
  }

  /** Writes the sources line (what was sent with the last ask) in place. */
  #paintSources() {
    const el = this.element?.querySelector('.squire-sources');
    if (!el) return;
    const { sources = '', sourceList = [] } = turns.at(-1) ?? {};
    el.classList.toggle('hidden', !sources);
    const span = el.querySelector('span');
    if (span) span.textContent = sources;
    el.dataset.tooltipHtml = sourcesTooltip(sourceList);
  }

  /** A fresh session (listen, stop, clear): the running total starts again. */
  #resetUsage() {
    this.#usage = { sent: 0, received: 0, session: 0 };
    this.#paintUsage();
  }

  /** Asks the bot: a typed question continues the conversation, a quick button starts a new one. */
  async #ask({ question = '', quick, target, actorName } = {}) {
    if (this.#streaming) return;
    this.#streaming = true;
    const controller = new AbortController();
    this.#controller = controller;
    await this.#reading;
    const before = turns;
    const conversation = connected()?.id;
    // A quick button starts over, except in a Claude conversation: that one goes on.
    const earlier = quick && !conversation ? [] : before;
    const history = quick ? [] : historyFor(turnsToSend(earlier, conversation));
    const turn = { question: quick ? quickLabel({ quick, target, question }) : question, answer: '', links: null, answeredBy: null, sources: '', sourceList: [], writing: true };
    turns = latestTurns([...earlier, turn]);
    const typed = this.#question;
    this.#setQuestion('');
    this.#follow = true;
    this.#threadScroll = null;
    this.#paintThread();
    this.#paintSources();
    this.#paintModel();
    this.#lockForStream(true);
    this.#showThinking(true);
    let sent = 0;
    try {
      const query = quickQuery({ question: quick ? question : followUpQuery(question, earlier), quick, target, actorName, sceneName: canvas?.scene?.name });
      const [context, targets] = await Promise.all([
        gatherContext({ question: query, transcript: (this.#status?.lines ?? []).join('\n'), pins: getSetting('assistantPinned') ?? [], reserve: historyTokens(history) }),
        linkTargets(getSetting('assistantPinned') ?? []).catch(() => []),
      ]);
      turn.links = linkIndex(targets);
      turn.sources = sourcesLine(context?.sections);
      turn.sourceList = sourceTitles(context?.sections);
      this.#paintSources();
      if (controller.signal.aborted) return;
      await botStream(
        '/api/assistant/ask',
        { world: world(), question, quick, target, history, conversation, depth: this.#depth, context, local: askLocal(getSetting('assistantLocal'), quick), language: getSetting('assistantLanguage') || undefined, names: spellings() },
        {
          signal: controller.signal,
          onResponse: (res) => {
            sent = Number(res.headers?.get?.('x-squire-prompt-tokens')) || 0;
            const model = res.headers?.get?.('x-squire-model');
            turn.answeredBy = model ? { model, local: res.headers.get('x-squire-local') === '1' } : null;
            this.#paintModel();
            this.#noteSaved(turn, conversation, res.headers?.get?.('x-squire-saved'));
          },
          onChunk: (text) => {
            turn.answer += text;
            if (turn.answer) this.#showThinking(false);
            const reply = this.#answerEl()?.querySelector('.squire-turn:last-child .squire-reply');
            if (!reply || turns.at(-1) !== turn) return;
            // Text can arrive before the browser reports the GM's scroll, so look first.
            this.#noteScroll();
            paintAnswer(reply, turn.answer, turn.links);
            this.#followText();
          },
        },
      );
    } catch (err) {
      if (!controller.signal.aborted) ui.notifications.error(`Squire: ${err?.message ?? err}`);
    } finally {
      if (this.#controller === controller) this.#controller = null;
      this.#streaming = false;
      turn.writing = false;
      const reply = turns.at(-1) === turn && this.#answerEl()?.querySelector('.squire-turn:last-child .squire-reply');
      if (reply) {
        this.#noteScroll();
        addSceneButtons(reply);
        this.#followText();
      }
      // Nothing came back (error or cancelled early): the conversation and the question are as before.
      if (!turn.answer.trim() && turns.includes(turn)) {
        turns = before;
        if (!this.#question) this.#setQuestion(typed);
        this.#threadScroll = null;
        this.#paintThread();
        this.#paintSources();
        this.#paintModel();
      }
      this.#lockForStream(false);
      this.#showThinking(false);
      if (sent) {
        const received = Math.ceil(turn.answer.length / 4);
        this.#usage = { sent, received, session: this.#usage.session + sent + received };
        this.#paintUsage();
      }
      // Another conversation was chosen meanwhile.
      if (connected()?.id !== conversation) this.#readHistory();
    }
  }

  /** Remembers that a question went into its Claude conversation, or says once that it couldn't. */
  #noteSaved(turn, conversation, saved) {
    if (saved === '1') {
      turn.savedIn = conversation;
      this.#unsaved = null;
    } else if (saved === '0' && this.#unsaved !== conversation) {
      this.#unsaved = conversation;
      ui.notifications.warn(t('BringIn.NotSaved'));
    }
  }

  /** The selected text inside the conversation, else the latest answer. */
  #answerSelection() {
    const el = this.#answerEl();
    const sel = window.getSelection();
    if (el && sel && !sel.isCollapsed && el.contains(sel.anchorNode) && el.contains(sel.focusNode)) {
      const text = sel.toString().trim();
      if (text) return text;
    }
    return plainAnswer(turns.at(-1)?.answer).trim();
  }

  async #withBusy(fn) {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await fn();
    } catch (err) {
      ui.notifications.error(`Squire: ${err?.message ?? err}`);
    } finally {
      this.#busy = false;
    }
  }

  static async #onListen() {
    const channel = this.element.querySelector('select[name="channel"]')?.value || this.#channel;
    if (!channel) return;
    await this.#withBusy(() => botRequest('POST', '/api/assistant/listen', { world: world(), worldTitle: game.world.title, channel, vocabulary: listenVocabulary() }));
    this.#resetUsage();
    await this.#refresh();
  }

  static async #onStop() {
    await this.#withBusy(() => botRequest('POST', '/api/assistant/stop', { world: world() }));
    this.#resetUsage();
    await this.#refresh();
  }

  /** Asks the bot to check the transcriber now; a healthy one clears the warning. */
  static async #onSttCheck() {
    let result = null;
    await this.#withBusy(async () => {
      result = await botRequest('POST', '/api/assistant/stt/check', {});
    });
    if (result?.up) ui.notifications.info(`Squire: ${t('Stt.Up')}`);
    else if (result) ui.notifications.warn(`Squire: ${game.i18n.format('SQUIRE.Assistant.Stt.Down', { reason: result.reason ?? '?' })}`);
    await this.#refresh();
  }

  /** Start, stop or restart the transcriber the bot runs (the button's data-stt-action). */
  static async #onSttControl(event, target) {
    const action = target?.dataset?.sttAction;
    if (!['start', 'stop', 'restart'].includes(action)) return;
    await this.#withBusy(() => botRequest('POST', `/api/assistant/stt/${action}`, {}));
    await this.#refresh();
  }

  /** Empties the transcript (fresh audio context) while listening carries on. */
  /** New session: asks first, then deletes the saved transcript and resets the answer, summary draft and usage. */
  static async #onClearTranscript() {
    const ok = await foundry.applications.api.DialogV2.confirm({
      window: { title: t('NewSessionTitle') },
      content: `<p>${t('NewSessionConfirm')}</p>`,
      rejectClose: false,
    });
    if (!ok) return;
    await this.#withBusy(() => botRequest('POST', '/api/assistant/clear', { world: world() }));
    this.#controller?.abort();
    turns = [];
    this.#summaryDraft = null;
    this.#resetUsage();
    this.render({ parts: ['main'] });
    await this.#refresh();
  }

  static async #onAsk() {
    const question = (this.element.querySelector('textarea[name="question"]')?.value ?? this.#question).trim();
    if (!question) return;
    this.#question = question;
    await this.#ask({ question });
  }

  static async #onQuick(event, target) {
    const selected = canvas?.tokens?.controlled?.[0];
    const request = quickRequest({
      quick: target.dataset.quick,
      // What's typed in the box goes along as extra detail ("Celdar is wearing the chain").
      typed: this.element.querySelector('textarea[name="question"]')?.value ?? '',
      token: selected && { name: selected.document?.name ?? selected.name, actorName: selected.actor?.name },
    });
    if (!request) return;
    if (request.error) return ui.notifications.warn(t(request.error));
    await this.#ask(request);
  }

  static #onDepth() {
    if (this.#streaming) return;
    this.#depth = this.#depth === 'deep' ? 'fast' : 'deep';
    this.render({ parts: ['main'] });
  }

  static #onCancel() {
    this.#controller?.abort();
  }

  static async #onSave() {
    const text = this.#answerSelection();
    if (!text) return;
    await this.#withBusy(async () => {
      await appendToNotes('Improvised', text);
      ui.notifications.info(t('Saved'));
    });
  }

  static async #onCopy() {
    const text = this.#answerSelection();
    if (text) await game.clipboard.copyPlainText(text);
  }

  /** Copies one passage for the players, without the notes around it. */
  static async #onCopyScene(event, target) {
    const turn = turns[[...(this.#answerEl()?.children ?? [])].indexOf(target.closest('.squire-turn'))];
    const text = sceneTexts(turn?.answer)[Number(target.dataset.scene)];
    if (!text) return;
    await game.clipboard.copyPlainText(text);
    ui.notifications.info(t('SceneCopied'));
  }

  /** Opens one of the menu's panels over the answer; the same entry again closes it. */
  #toggleSheet(name) {
    this.#sheet = this.#sheet === name ? null : name;
    this.render({ parts: ['main'] });
  }

  static #onShowOptions() {
    this.#toggleSheet('options');
  }

  static #onShowPacks() {
    this.#toggleSheet('packs');
  }

  static #onCloseSheet() {
    this.#toggleSheet(null);
  }

  /** Starts over with an empty conversation; the transcript stays. */
  static #onNewConversation() {
    if (this.#streaming) return;
    turns = [];
    this.#paintThread();
    this.#paintSources();
    this.#paintModel();
    this.element.querySelector('textarea[name="question"]')?.focus();
  }

  /** The whole conversation as text, to paste into a Claude chat. */
  static async #onCopyConversation() {
    const text = conversationText(turns, { intro: t('ConversationIntro'), gm: t('ConversationGm'), assistant: t('ConversationAssistant') });
    if (!text) return;
    await game.clipboard.copyPlainText(text);
    ui.notifications.info(t('ConversationCopied'));
  }

  static #onBringIn() {
    // Already open (perhaps with text pasted): show that one.
    const open = foundry.applications.instances.get(BringInApp.DEFAULT_OPTIONS.id);
    if (open) return open.bringToFront();
    new BringInApp({ onDone: (pin) => this.#addPins([pin]), onConnect: async (c) => {
      await this.#connect(c);
      this.#loadConversations();
    } }).render({ force: true });
  }

  async #connect(conversation) {
    await setSetting('assistantConversation', conversation ?? {});
    if (conversation) this.#depth = 'deep';
    this.#readHistory();
    if (this.rendered) this.render({ parts: ['main'] });
  }

  /** Shows what was asked before in the connected conversation. */
  #readHistory() {
    // The answer being written keeps its place; #ask calls this when it is done.
    if (this.#streaming) return;
    const reading = this.#showHistory(() => this.#reading === reading).finally(() => {
      if (this.#reading === reading) this.#reading = null;
    });
    this.#reading = reading;
  }

  /** current(): whether no other conversation was chosen since. */
  async #showHistory(current) {
    const id = connected()?.id;
    // Shown already: the window was only closed and opened again.
    if (id && turns.some((turn) => turn.savedIn === id)) return;
    let history = null;
    let links = null;
    if (id) {
      try {
        history = await botRequest('GET', `/api/assistant/conversations/${encodeURIComponent(id)}/history`);
        links = linkIndex(await linkTargets(getSetting('assistantPinned') ?? []).catch(() => []));
      } catch {
        // No answer, or an older bot: #catchUp tries again.
        return;
      }
      if (!current()) return;
      this.#historyState = { id, at: history.at };
    }
    turns = threadFor(turns, id, history).map((turn) => ({ links, ...turn }));
    this.#threadScroll = null;
    this.#paintThread();
    this.#paintSources();
    this.#paintModel();
  }

  /** Adds what was written in the connected conversation elsewhere, such as in Claude on a phone. */
  async #catchUp() {
    const id = connected()?.id;
    const busy = () => this.#streaming || this.#reading || !this.rendered || this.minimized;
    if (!id || busy() || Date.now() - this.#caughtUpAt < CATCH_UP_MS) return;
    const known = this.#historyState?.id === id ? this.#historyState : null;
    // An older bot can't say whether anything changed, and reading it all each time is too much.
    if (known && !known.at) return;
    this.#caughtUpAt = Date.now();
    const before = turns;
    try {
      const history = await botRequest('GET', `/api/assistant/conversations/${encodeURIComponent(id)}/history${known ? `?since=${known.at}` : ''}`);
      if (history.unchanged) return;
      const next = caughtUp(before, id, history);
      const links = next && linkIndex(await linkTargets(getSetting('assistantPinned') ?? []).catch(() => []));
      // A question or another conversation came in between: look again next time.
      if (busy() || turns !== before || connected()?.id !== id) return;
      this.#historyState = { id, at: history.at };
      if (!next) return;
      const el = this.#answerEl();
      const last = el?.lastElementChild;
      // Show the new message, unless the GM scrolled up to read.
      if (!last || last.getBoundingClientRect().top < el.getBoundingClientRect().bottom) this.#threadScroll = null;
      else this.#threadScroll = el.scrollTop;
      turns = next.map((turn) => (before.includes(turn) ? turn : { links, ...turn }));
      this.#paintThread();
      this.#paintSources();
      this.#paintModel();
    } catch {
      // The bot is restarting or unreachable: the next time will do.
    }
  }

  /** Fills the picker; without it (an older bot, or not set up) the assistant works as before. */
  async #loadConversations() {
    try {
      this.#conversations = (await botRequest('GET', '/api/assistant/conversations')).conversations ?? [];
    } catch {
      return;
    }
    const picker = this.parts.main?.querySelector('select[name="conversation"]');
    // A redraw would lose the GM's place while typing; the picker alone is enough when it is there.
    if (!this.rendered) return;
    if (!picker) return this.#conversations.length ? this.render({ parts: ['main'] }) : undefined;
    this.#fillPicker();
  }

  #fillPicker() {
    const picker = this.parts.main?.querySelector('select[name="conversation"]');
    if (!picker) return;
    const none = picker.options[0];
    picker.replaceChildren(none, ...conversationOptions(this.#conversations, connected()).map((c) => new Option(c.title, c.id, c.selected, c.selected)));
  }

  static async #onEndSession() {
    // Ignore repeat clicks while a summary (or another bot call) is running.
    if (this.#summarising || this.#busy || this.#streaming) return;
    this.#summarising = true;
    this.render({ parts: ['main'] });
    try {
      await this.#withBusy(async () => {
        const { summary } = await botRequest('POST', '/api/assistant/summary', { world: world(), local: getSetting('assistantLocal')?.summary !== false, names: spellings() });
        this.#summaryDraft = String(summary ?? '');
      });
    } finally {
      this.#summarising = false;
      this.render({ parts: ['main'] });
    }
  }

  static async #onApproveSummary() {
    const draft = (this.element.querySelector('textarea[name="summary"]')?.value ?? this.#summaryDraft ?? '').trim();
    if (!draft) return;
    await this.#withBusy(async () => {
      // "## 🔒 Heading" sections are saved as secret blocks: players who can open the notes don't see them.
      await appendToNotes('Sessions', draft, { sections: true });
      this.#summaryDraft = null;
      ui.notifications.info(t('Saved'));
      await botRequest('POST', '/api/assistant/stop', { world: world() });
      // The summary is safe in the notes: the saved transcript goes (also when the bot was not listening).
      await botRequest('POST', '/api/assistant/clear', { world: world() });
    });
    this.render({ parts: ['main'] });
    await this.#refresh();
  }

  /** Adds pins (skipping ones already there) and redraws the chips. */
  async #addPins(pins) {
    const current = getSetting('assistantPinned') ?? [];
    const fresh = pins.filter((p) => p && !current.some((c) => c.uuid === p.uuid));
    if (!fresh.length) return;
    await setSetting('assistantPinned', [...current, ...fresh]);
    // The window may have been closed meanwhile (bringing in a conversation has its own).
    if (this.rendered) this.render({ parts: ['main'] });
  }

  async #onDrop(event) {
    event.preventDefault();
    this.element.classList.remove('squire-dragover');
    const editor = foundry.applications?.ux?.TextEditor?.implementation ?? globalThis.TextEditor;
    let data;
    try {
      data = editor.getDragEventData(event);
    } catch {
      return;
    }
    // Plain text dragged in (no document) is simply ignored.
    if (!data?.uuid) return;
    const doc = await fromUuid(data.uuid).catch(() => null);
    const pin = pinOf(doc);
    if (!pin) return ui.notifications.warn(t('Pins.Unsupported'));
    await this.#addPins([pin]);
  }

  static async #onUnpin(event, target) {
    const pins = (getSetting('assistantPinned') ?? []).filter((p) => p.uuid !== target.dataset.uuid);
    await setSetting('assistantPinned', pins);
    this.render({ parts: ['main'] });
  }

  static async #onPinSelected() {
    const actors = (canvas?.tokens?.controlled ?? []).map((tok) => tok.actor).filter(Boolean);
    if (!actors.length) return ui.notifications.warn(t('Pins.NoSelection'));
    await this.#addPins(actors.map((a) => pinOf(a)));
  }

  static async #onSavePacks() {
    const packs = [...this.element.querySelectorAll('input[name^="pack."]')].filter((i) => i.checked).map((i) => i.name.slice(5));
    await setSetting('assistantPacks', packs);
    ui.notifications.info(t('PacksSaved'));
    this.#toggleSheet(null);
  }
}

/** Opens (or focuses) the assistant window. GMs only. */
export function openAssistant() {
  if (!game.user?.isGM) return null;
  const existing = foundry.applications.instances.get(APP_ID);
  if (existing) {
    existing.bringToFront?.();
    return existing;
  }
  const app = new AssistantApp();
  app.render({ force: true });
  return app;
}
