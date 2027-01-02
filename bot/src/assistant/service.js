import { AssistantError } from './llm.js';
import { buildPrompt, summaryPrompt, summaryPartPrompt, summaryMergePrompt } from './prompt.js';
import { createVoiceReceiver } from './voice.js';
import { stripChatter } from './chatter.js';

const MIN_MS = 60_000;
const FAST_WINDOW_MS = 10 * MIN_MS;
const DEEP_WINDOW_MS = 30 * MIN_MS;
const READY_MS = 20_000;
const RECONNECT_MS = 5000;
const RECONNECT_TRIES = 3;
const STATUS_LINES = 8;
const VOCAB_MAX_CHARS = 600;

/** Unique trimmed names joined for the transcriber, capped (Whisper's prompt is short). */
function vocabularyPrompt(list) {
  const out = [];
  let len = 0;
  for (const raw of Array.isArray(list) ? list : []) {
    const name = String(raw ?? '').trim();
    if (!name || out.includes(name)) continue;
    if (len + name.length + 2 > VOCAB_MAX_CHARS) break;
    out.push(name);
    len += name.length + 2;
  }
  return out.join(', ');
}
/** Copies of the lines with speaker names spelled the GM's way ({ "DANA": "דנה" }, any case). */
function respell(lines, names) {
  const map = new Map(Object.entries(names ?? {}).map(([k, v]) => [k.trim().toLowerCase(), v]));
  if (!map.size) return lines;
  return lines.map((l) => {
    const spelled = map.get(String(l.name ?? '').trim().toLowerCase());
    return spelled ? { ...l, name: spelled } : l;
  });
}
/** The spellings that are no speaker's: the names of characters, for the summary to look out for. */
function characterSpellings(lines, names) {
  const speakers = new Set(lines.map((l) => String(l.name ?? '').trim().toLowerCase()));
  return Object.fromEntries(Object.entries(names ?? {}).filter(([name]) => !speakers.has(name.trim().toLowerCase())));
}

const NOW_MS = 3 * MIN_MS;
const NOW_LINES = 8;
const NOW_MIN_LINES = 2;

/** Rough prompt size (~4 characters per token) over every text field of a built prompt. */
function estimateTokens(prompt) {
  let chars = 0;
  const walk = (v) => {
    if (typeof v === 'string') chars += v.length;
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(prompt);
  return Math.ceil(chars / 4);
}
const SUMMARY_MAX_TOKENS = 8192; // a whole session (up to 6 h) under six headings
const PART_MAX_TOKENS = 2048;

/** Consecutive notes grouped under maxChars, at least two per group so every round shrinks the list. */
function groupNotes(notes, maxChars) {
  const groups = [];
  let current = [];
  let size = 0;
  for (const n of notes) {
    if (current.length >= 2 && size + n.length > maxChars) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(n);
    size += n.length + 2;
  }
  if (current.length === 1 && groups.length) groups.at(-1).push(current[0]);
  else if (current.length) groups.push(current);
  return groups;
}

const SUMMARY_HEADING_PAIR = /^(What happened|Places|Characters met|Decisions|Open threads|Improvised facts)[ \t]*\(([^)\n]+)\)[ \t]*:?[ \t]*$/gim;
const HEADING_PAIR = new RegExp(SUMMARY_HEADING_PAIR.source, 'i');
// Summary headings only the GM sees: [5] Open threads, [6] Improvised facts (numbers from SUMMARY_HEADINGS in prompt.js).
const GM_ONLY_HEADINGS = [5, 6];

/** The summary is edited as plain text: drop Markdown bold and heading marks, turn star bullets into dashes. */
function plainSummary(text) {
  return text
    .replace(/\*\*/g, '')
    .replace(/^#{1,6}[ \t]+/gm, '')
    .replace(/^([ \t]*)\*[ \t]+/gm, '$1- ')
    // Clock times copied from the transcript ("(09:38)", "[20:00:01]", "ב-09:43", "at 21:15"); the prompt forbids them, small models add them anyway.
    .replace(/[ \t]*[([][ \t]*\d{1,2}:\d{2}(?::\d{2})?[ \t]*[)\]]/g, '')
    .replace(/[ \t]*(?:ב-?|בשעה[ \t]+|at[ \t]+|around[ \t]+)?\b\d{1,2}:\d{2}(?::\d{2})?\b/gi, '')
    .replace(/^([ \t]*-)[ \t]+/gm, '$1 ')
    // Single-star italics ("*a draft*"); star bullets were already turned into dashes above.
    .replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s.,;:!?)]|$)/gm, '$1$2')
    // "What happened (מה קרה)": keep only the translation of an English heading.
    .replace(SUMMARY_HEADING_PAIR, (line, _en, own) => (/[^\x00-\x7F]/.test(own) ? own.trim() : line))
    // "[5] Open threads": numbered heading lines become "## " headings; GM-only ones get a lock (Foundry saves them as secret blocks).
    .replace(/^[ \t]*\[([1-6])\][ \t]*(.+?)[ \t]*:?[ \t]*$/gm, (_, n, title) => {
      const own = title.replace(HEADING_PAIR, (line, _en, t) => (/[^\x00-\x7F]/.test(t) ? t.trim() : line));
      return `## ${GM_ONLY_HEADINGS.includes(Number(n)) ? '🔒 ' : ''}${own}`;
    })
    // Hebrew vowel and cantillation marks (models add them at random); keeps maqaf, sof pasuq and letters.
    .replace(/[֑-ׇֽֿׁׂׅׄ]/g, '')
    .trim();
}

/** Splits transcript lines into runs whose formatted text stays under maxChars (a longer single line gets its own run). */
function chunkLines(lines, format, maxChars) {
  const parts = [];
  let current = [];
  let size = 0;
  for (const line of lines) {
    const len = format([line]).length + 1;
    if (current.length && size + len > maxChars) {
      parts.push(current);
      current = [];
      size = 0;
    }
    current.push(line);
    size += len;
  }
  if (current.length) parts.push(current);
  return parts;
}

const warn = (err) => console.warn('[squire] assistant:', err?.message ?? 'error');

const consentNotice = (worldTitle) =>
  `🎙️ **Squire is listening** for the GM's assistant in this voice channel (started for *${worldTitle}*). Speech is turned into text for the GM only; no audio is recorded, and the text is kept on the GM's computer until the session summary is saved (at most 7 days). Don't want to be transcribed? Use \`/assistant optout\`.`;

const humans = (channel) => [...(channel?.members?.values?.() ?? [])].filter((m) => !m.user?.bot);

export function createAssistant({ client, voice, makeDecoder, transcriber, sttProcess = null, llm, transcript, optOut, models, summarizer, fastLlm, conversations, now = Date.now }) {
  let session = null; // { world, worldTitle, channel, connection, receiver }

  async function safe(fn) {
    try {
      return await fn();
    } catch (err) {
      warn(err);
      return undefined;
    }
  }

  const setPresence = (data) => safe(async () => client.user?.setPresence(data));

  async function fetchChannel(channelId) {
    for (const guild of client.guilds.cache.values()) {
      const channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId).catch(() => null));
      if (channel) return channel;
    }
    return null;
  }

  async function channels(guildId) {
    const out = [];
    for (const guild of client.guilds.cache.values()) {
      if (guildId && guild.id !== guildId) continue;
      for (const channel of guild.channels.cache.values()) {
        if (!channel.isVoiceBased?.()) continue;
        const members = humans(channel).length;
        if (members > 0) out.push({ id: channel.id, name: channel.name, members });
      }
    }
    return out;
  }

  function watchConnection(current) {
    const { connection } = current;
    connection.on('stateChange', async (_old, next) => {
      if (next.status !== voice.VoiceConnectionStatus.Disconnected) return;
      for (let i = 0; i < RECONNECT_TRIES; i++) {
        try {
          await Promise.any([
            voice.entersState(connection, voice.VoiceConnectionStatus.Signalling, RECONNECT_MS),
            voice.entersState(connection, voice.VoiceConnectionStatus.Connecting, RECONNECT_MS),
          ]);
          return; // reconnecting by itself
        } catch {
          // try again
        }
      }
      if (session === current) await safe(() => stop(current.world));
    });
  }

  async function listen({ world, worldTitle, channelId, vocabulary }) {
    if (session && session.world !== world) {
      throw new AssistantError(`already listening for ${session.worldTitle}`, 409);
    }
    if (session) await stop(world);
    // Claim the single session slot before any await so overlapping calls see it.
    const current = { world, worldTitle, pending: true, closed: false, channel: null, connection: null, receiver: null, prompt: vocabularyPrompt(vocabulary) };
    session = current;
    try {
      return await join(current, channelId);
    } catch (err) {
      // Anything thrown after the claim (sync throws included) frees the slot and tears down.
      if (session === current) session = null;
      await close(current);
      throw err;
    }
  }

  /** Tears a session's voice side down once (stop and a failed listen may both reach it). */
  async function close(current) {
    if (current.closed) return;
    current.closed = true;
    await safe(() => current.receiver?.stop());
    await safe(() => current.connection?.destroy());
  }

  async function join(current, channelId) {
    const { world, worldTitle } = current;
    const cancelled = () => new AssistantError('Listening was stopped before it started.', 409);

    const channel = await fetchChannel(channelId).catch(() => null);
    if (session !== current) throw cancelled();
    if (!channel) throw new AssistantError('Voice channel not found.', 404);

    const connection = voice.joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: true,
    });
    current.connection = connection; // stop() during the join destroys it
    try {
      await voice.entersState(connection, voice.VoiceConnectionStatus.Ready, READY_MS);
    } catch {
      if (session !== current) throw cancelled();
      throw new AssistantError('Could not join the voice channel in time.', 504);
    }
    if (session !== current) throw cancelled();

    // Players must be told before anyone is transcribed: no notice, no listening.
    try {
      await channel.send(consentNotice(worldTitle));
    } catch (err) {
      warn(err);
      throw new AssistantError(
        "Squire must be able to post in this voice channel's chat to announce that it is listening. Give it Send Messages there (and turn on text chat in voice channels), then try again.",
        403,
      );
    }
    if (session !== current) throw cancelled();

    const guild = channel.guild;
    const receiver = createVoiceReceiver({
      connection,
      EndBehaviorType: voice.EndBehaviorType,
      makeDecoder,
      // Every clip of this session is transcribed with its vocabulary (campaign names).
      transcriber: { transcribe: (pcm) => transcriber.transcribe(pcm, current.prompt ? { prompt: current.prompt } : {}) },
      // Only the live session may add lines (stop/opt-out can land while a name lookup is in flight).
      onLine: (line) => {
        if (session === current && !optOut.has(line.userId)) transcript.add(world, line);
      },
      isOptedOut: (id) => optOut.has(id),
      nameOf: async (id) => {
        try {
          return (await guild.members.fetch(id))?.displayName || 'Someone';
        } catch {
          return 'Someone';
        }
      },
      now,
    });
    Object.assign(current, { channel, receiver, pending: false });
    watchConnection(current);
    await setPresence({ activities: [{ name: 'Listening for the GM', type: 2 }] });
    return { ok: true, channel: { id: channel.id, name: channel.name } };
  }

  async function stop(world) {
    if (!session || session.world !== world) return;
    const current = session;
    session = null;
    await close(current);
    await setPresence({ activities: [] });
    // The transcript stays (a recess, or a summary still to write); saving the summary or New session clears it.
  }

  function status(world) {
    const mine = session && !session.pending && session.world === world ? session : null;
    return {
      listening: !!mine,
      channel: mine ? { id: mine.channel.id, name: mine.channel.name } : null,
      people: mine ? humans(mine.channel).length : 0,
      optedOut: optOut.list().length,
      stt: sttStatus(),
      llm: { provider: llm.provider },
      // Separate (usually local) models the GM can switch off per world in the Foundry window.
      local: { summary: summarizer?.model ?? null, fast: fastLlm?.model ?? null },
      // This world's lines, listening or not (a recess keeps them, so the window still shows them).
      lines: transcript.lines(world).slice(-STATUS_LINES).map((l) => transcript.format([l])),
    };
  }

  /** The transcriber's health, and whether (and how) the bot runs it. */
  function sttStatus() {
    return { ...transcriber.status(), managed: !!sttProcess, process: sttProcess ? sttProcess.state() : null };
  }

  /** Asks the transcriber's /health now; a healthy one clears the warning. */
  async function sttCheck() {
    const r = await transcriber.check();
    return { ...r, stt: sttStatus() };
  }

  const STT_ACTIONS = ['start', 'stop', 'restart'];

  /** Start, stop or restart the transcriber the bot runs (ASSISTANT_STT_COMMAND). */
  async function sttControl(action) {
    if (!STT_ACTIONS.includes(action)) throw new AssistantError('Unknown transcriber action.', 400);
    if (!sttProcess) {
      throw new AssistantError('The bot does not run the transcriber. Set ASSISTANT_STT_COMMAND in the bot\'s .env to let it.', 409);
    }
    await sttProcess[action]();
    // A fresh start gets a clean slate; the warning comes back if clips fail again.
    if (action !== 'stop') transcriber.reset?.();
    return { stt: sttStatus() };
  }

  /** Bot shutdown: stops a transcriber the bot runs. */
  async function shutdown() {
    await sttProcess?.stop();
  }

  /** Empties this world's transcript; listening (if any) carries on. */
  function clear(world) {
    transcript.clear(world);
  }

  /** Conversations an answer is being written into right now. */
  const answering = new Set();

  async function* ask({ world, question, quick, target, depth, context, signal, onPrompt, local = true, language, names, history, conversation }) {
    const place = conversation ? await conversations?.get(conversation) : null;
    if (conversation && !place) {
      throw new AssistantError("That Claude conversation isn't available on the bot. Choose it again.", 404);
    }
    const deep = depth === 'deep';
    const sinceMs = now() - (deep ? DEEP_WINDOW_MS : FAST_WINDOW_MS);
    const lines = respell(transcript.lines(world, { sinceMs }), names);
    // The last few minutes (at most NOW_LINES lines) are "right now"; the rest is background.
    const nowFrom = now() - NOW_MS;
    let split = lines.length;
    // After a quiet spell (nothing in the last few minutes) the latest NOW_MIN_LINES lines are the moment.
    const quiet = !lines.length || lines[lines.length - 1].at < nowFrom;
    while (split > 0 && lines.length - split < NOW_LINES && (quiet ? lines.length - split < NOW_MIN_LINES : lines[split - 1].at >= nowFrom)) split--;
    const earlier = lines.slice(0, split);
    const recent = lines.slice(split);
    // NPC roleplay is read aloud, so its prose quality matters more than speed: always the deep model.
    const useDeep = deep || quick === 'npc';
    // An optional Fast-tier provider (e.g. a local model) takes quick buttons and Fast questions.
    // A Claude conversation can only be continued by Claude.
    // There each depth is one model up: haiku and sonnet don't keep up the conversation's own way of answering.
    const route = place
      ? { llm, model: useDeep ? models.chat ?? models.deep : models.deep }
      : !useDeep && fastLlm && local ? fastLlm : { llm, model: useDeep ? models.deep : models.fast };
    const prompt = buildPrompt({
      question,
      quick,
      target,
      context,
      transcript: earlier.length ? transcript.format(earlier) : '',
      now: recent.length ? transcript.format(recent) : '',
      language,
      history,
      resumed: place,
      // Small local models follow a short, task-first prompt far better than the full rule set.
      compact: route.llm.provider === 'openai',
    });
    // Two writers would garble a conversation: one that is open in Claude, or being answered, is only copied.
    const save = !!place && !answering.has(place.id);
    if (save) answering.add(place.id);
    try {
      const saved = save && !(await conversations.isOpen(place.id));
      const by = { model: route.model, local: route === fastLlm, ...(place ? { saved } : {}) };
      onPrompt?.(estimateTokens(prompt), by);
      // The estimate can't see the conversation itself; Claude reports the real size before its first word.
      const resume = place
        ? { resume: { id: place.id, cwd: place.cwd, root: place.root, save: saved }, onUsage: (tokens) => onPrompt?.(tokens, by) }
        : {};
      yield* route.llm.ask({ ...prompt, model: route.model, signal, ...resume });
    } finally {
      if (save) answering.delete(place.id);
    }
  }

  /** Turns the text of a Claude chat into a conversation in the campaign folder: { id, title }. */
  async function importChat({ name, text }) {
    if (!conversations) throw new AssistantError('Set ASSISTANT_CLAUDE_FOLDERS on the bot first.', 404);
    return conversations.create({ name, text });
  }

  /** The conversations made from a chat, to recognise that chat in a newer export. */
  async function addedChats() {
    return { chats: (await conversations?.chats()) ?? [] };
  }

  /** Adds the new messages of a chat to the conversation made from it: { id, added }. */
  async function updateChat({ id, text }) {
    if (!conversations) throw new AssistantError('Set ASSISTANT_CLAUDE_FOLDERS on the bot first.', 404);
    if (answering.has(id)) throw new AssistantError('An answer is being written in this conversation. Try again when it is done.', 409);
    answering.add(id);
    try {
      if (await conversations.isOpen(id)) throw new AssistantError('This conversation is open in Claude. Close it there and try again.', 409);
      // The model that answers in it: it has to fit the whole conversation.
      return await conversations.update({ id, text, model: models.chat ?? models.deep });
    } finally {
      answering.delete(id);
    }
  }

  /** The GM's Claude conversations that can be continued, and whether any folder was chosen for them. */
  async function listConversations() {
    return { configured: !!conversations, conversations: (await conversations?.list()) ?? [] };
  }

  /** The end of one of them. */
  async function conversationPreview(id) {
    const messages = await conversations?.preview(id);
    if (!messages) throw new AssistantError("That Claude conversation isn't available on the bot.", 404);
    return { messages };
  }

  /** What was asked and answered in one of them, to show again in the window. */
  async function conversationHistory(id, since = null) {
    const history = await conversations?.history(id, since);
    if (!history) throw new AssistantError("That Claude conversation isn't available on the bot.", 404);
    return history;
  }

  async function summary(world, { local = true, names } = {}) {
    const said = transcript.lines(world);
    const heard = respell(said, names);
    const characters = characterSpellings(said, names);
    if (!heard.length) throw new AssistantError('Nothing was transcribed yet.', 400);
    // Dice, turns and snack talk stay out of the summary (copies; the transcript keeps them). All chatter: use it as is.
    const story = heard.map((l) => ({ ...l, text: stripChatter(l.text) })).filter((l) => l.text);
    const lines = story.length ? story : heard;
    // The transcript is never cleared here: a failed or unsaved summary can be written again.
    // A separate summary model (e.g. local) can take long transcripts in parts, then merge the notes.
    const { llm: sLlm = llm, model = models.deep, chunkChars = 0 } = (local && summarizer) || {};
    const run = async (prompt, maxTokens) => {
      let text = '';
      for await (const chunk of sLlm.ask({ ...prompt, model, maxTokens })) text += chunk;
      return text;
    };
    const all = transcript.format(lines);
    if (!(chunkChars > 0) || all.length <= chunkChars) {
      return plainSummary(await run(summaryPrompt(all, { characters }), SUMMARY_MAX_TOKENS));
    }
    const parts = chunkLines(lines, transcript.format, chunkChars);
    let notes = [];
    for (let i = 0; i < parts.length; i++) notes.push(await run(summaryPartPrompt(transcript.format(parts[i]), i + 1, parts.length, { characters }), PART_MAX_TOKENS));
    // Too many notes for one merge (a 3-4 hour session): merge neighbours in rounds until they fit.
    while (notes.length > 2 && notes.join('\n\n').length > chunkChars) {
      const merged = [];
      for (const group of groupNotes(notes, chunkChars)) {
        merged.push(group.length === 1 ? group[0] : await run(summaryMergePrompt(group, all, { final: false, characters }), PART_MAX_TOKENS));
      }
      notes = merged;
    }
    return plainSummary(await run(summaryMergePrompt(notes, all, { characters }), SUMMARY_MAX_TOKENS));
  }

  async function onVoiceStateUpdate(oldState, newState) {
    await safe(async () => {
      if (!session || session.pending || newState.channelId !== session.channel.id || oldState.channelId === newState.channelId) return;
      const member = newState.member;
      if (!member || member.user?.bot) return;
      await session.channel.send(`<@${member.id}> ${consentNotice(session.worldTitle)}`);
    });
  }

  async function onCommand(interaction) {
    const reply = (content) => interaction.reply({ content, flags: 64 });
    await safe(async () => {
      const id = interaction.user.id;
      const sub = interaction.options.getSubcommand();
      if (sub === 'optout') {
        await optOut.set(id, true);
        session?.receiver?.unsubscribe(id);
        const removed = transcript.removeUser(id);
        await reply(`You are opted out. ${removed} of your transcript line${removed === 1 ? '' : 's'} deleted.`);
      } else if (sub === 'optin') {
        await optOut.set(id, false);
        await reply('You are opted in again. Squire may transcribe you when it is listening.');
      }
    });
  }

  /** The vocabulary prompt of this world's live session ('' when none). */
  function vocabulary(world) {
    return session && session.world === world ? session.prompt : '';
  }

  /** Writes the saved transcript now (called before the bot shuts down). */
  async function flush() {
    await transcript.flush?.();
  }

  return { channels, listen, stop, clear, vocabulary, status, ask, conversations: listConversations, conversationPreview, conversationHistory, importChat, addedChats, updateChat, summary, onVoiceStateUpdate, onCommand, flush, sttCheck, sttControl, close: shutdown };
}
