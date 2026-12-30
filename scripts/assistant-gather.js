// Live assistant: Foundry-side context gathering and the GM-only Assistant Notes journal.
import { MODULE_ID, getSetting, setSetting } from './settings.js';
import { buildContext, splitPassages, pinnedText } from './lib/assistant-context.js';
import { NOTES_PAGES, NOTES_FLAG, appendEntry, notesText } from './lib/assistant-notes.js';
import { CHATS_FLAG, chatHtml, sameName } from './lib/assistant-chat.js';
import { cleanText } from './lib/search-index.js';

const NOTES_NAME = 'Assistant Notes';
const TOKEN_TEXT_CHARS = 600;
/** Per pinned item; the whole pinned section is also capped by the budget. */
const PINNED_TEXT_CHARS = 6000;

/**
 * Story text for the GM's own assistant: keep GM secret blocks (cleanText would drop them),
 * then reuse cleanText for enrichers and paragraph breaks.
 */
function storyText(html) {
  const open = String(html ?? '')
    .replace(/<section([^>]*?)class="([^"]*)"/gi, (_, a, c) => `<section${a}class="${c.replace(/\bsecret\b/gi, '')}"`)
    .replace(/\sdata-visibility="gm"/gi, '');
  return cleanText(open);
}

/* -------------------------------------------- */
/*  Assistant Notes journal                     */
/* -------------------------------------------- */

let ensuring = null;

/** Finds the Assistant Notes journal (by flag, then by stored id) or creates it GM-only with its three pages. */
export function ensureNotesJournal() {
  ensuring ??= findOrCreateNotes().finally(() => {
    ensuring = null;
  });
  return ensuring;
}

async function findOrCreateNotes() {
  let journal = game.journal.find((j) => j.getFlag(MODULE_ID, NOTES_FLAG));
  if (!journal) {
    const id = getSetting('assistantNotesId');
    journal = id ? game.journal.get(id) : null;
  }
  if (!journal) {
    journal = await CONFIG.JournalEntry.documentClass.create({
      name: NOTES_NAME,
      ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
      flags: { [MODULE_ID]: { [NOTES_FLAG]: true } },
      pages: NOTES_PAGES.map((name, i) => ({ name, type: 'text', sort: (i + 1) * 100000, text: { content: '' } })),
    });
  } else {
    // Re-create any page the GM deleted.
    const missing = NOTES_PAGES.filter((name) => !journal.pages.getName(name));
    if (missing.length) {
      await journal.createEmbeddedDocuments(
        'JournalEntryPage',
        missing.map((name) => ({ name, type: 'text', sort: (NOTES_PAGES.indexOf(name) + 1) * 100000, text: { content: '' } })),
      );
    }
  }
  if (getSetting('assistantNotesId') !== journal.id) await setSetting('assistantNotesId', journal.id);
  return journal;
}

/** Appends a dated entry to one of the notes pages (Sessions, Improvised, Notes). */
export async function appendToNotes(pageName, text, { sections = false } = {}) {
  const journal = await ensureNotesJournal();
  const page = journal.pages.getName(pageName);
  if (!page) throw new Error(`no page ${pageName}`);
  const html = appendEntry(page.text?.content ?? '', { date: new Date().toLocaleString(), text, sections, makeId: () => foundry.utils.randomID() });
  await page.update({ 'text.content': html });
}

/* -------------------------------------------- */
/*  Conversations brought in from Claude        */
/* -------------------------------------------- */

export const isChats = (entry) => !!entry?.getFlag?.(MODULE_ID, CHATS_FLAG);

/** The page of a conversation brought in earlier under this name, if any. */
export function findChat(name) {
  return game.journal.find(isChats)?.pages.find((p) => sameName(p.name, name)) ?? null;
}

/** Saves a pasted conversation as a page of the GM-only conversations journal (replacing the one with that name). */
export async function saveChat(name, text) {
  const content = chatHtml(text);
  const page = findChat(name);
  if (page) {
    await page.update({ 'text.content': content });
    return page;
  }
  const journal = game.journal.find(isChats) ?? (await CONFIG.JournalEntry.documentClass.create({
    name: game.i18n.localize('SQUIRE.Assistant.BringIn.Journal'),
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
    flags: { [MODULE_ID]: { [CHATS_FLAG]: true } },
  }));
  const [created] = await journal.createEmbeddedDocuments('JournalEntryPage', [{ name, type: 'text', text: { content } }]);
  return created;
}

/* -------------------------------------------- */
/*  Context parts                               */
/* -------------------------------------------- */

async function notesPart() {
  const journal = await ensureNotesJournal();
  return notesText(
    NOTES_PAGES.map((name) => journal.pages.getName(name))
      .filter(Boolean)
      .map((p) => ({ name: p.name, html: p.text?.content ?? '' })),
  );
}

function scenePart() {
  const scene = canvas?.scene;
  if (!scene) return '';
  const out = [`Scene: ${scene.name}`];
  const journal = scene.journal;
  if (journal?.pages) {
    const page = scene.journalEntryPage ? journal.pages.get(scene.journalEntryPage) : null;
    const pages = page ? [page] : journal.pages.contents.filter((p) => p.type === 'text');
    for (const p of pages) {
      const text = storyText(p.text?.content);
      if (text) out.push(`${journal.name} / ${p.name}\n${text}`);
    }
  }
  const labels = [...new Set(scene.notes.map((n) => n.label).filter(Boolean))];
  if (labels.length) out.push(`Map notes: ${labels.join(', ')}`);
  return out.join('\n\n');
}

function hpText(actor) {
  const hp = actor?.system?.attributes?.hp;
  return hp && hp.value != null ? `HP ${hp.value}${hp.max != null ? `/${hp.max}` : ''}` : '';
}

function combatPart() {
  const combat = game.combat;
  if (!combat?.started) return '';
  const lines = [`Round ${combat.round}, turn ${(combat.turn ?? 0) + 1}`];
  const current = combat.combatant;
  for (const c of combat.turns) {
    const actor = c.actor;
    const statuses = actor?.statuses ? [...actor.statuses] : [];
    const bits = [hpText(actor), statuses.length ? statuses.join(', ') : ''].filter(Boolean);
    lines.push(`${c === current ? '> ' : '- '}${c.name}${c.defeated ? ' (defeated)' : ''}${bits.length ? `: ${bits.join('; ')}` : ''}`);
  }
  return lines.join('\n');
}

function actorText(actor, max = TOKEN_TEXT_CHARS) {
  const sys = actor?.system ?? {};
  const bio = sys.details?.biography;
  const candidates = [
    typeof bio === 'string' ? bio : bio?.value,
    bio?.appearance,
    bio?.backstory,
    sys.details?.publicNotes,
    sys.details?.description,
    typeof sys.description === 'string' ? sys.description : sys.description?.value,
  ];
  const html = candidates.find((v) => typeof v === 'string' && v.trim());
  return html ? cleanText(html).slice(0, max) : '';
}

/* -------------------------------------------- */
/*  Pinned items (dropped on the window)        */
/* -------------------------------------------- */

/** The kinds the window accepts, by document name. */
export const PINNABLE = ['JournalEntry', 'JournalEntryPage', 'Actor'];

/** A dropped or selected document as a pin: { uuid, name, kind } (null for anything else). */
export function pinOf(doc) {
  if (!doc || !PINNABLE.includes(doc.documentName)) return null;
  const kind = doc.documentName === 'Actor' ? 'Actor' : 'Journal';
  const name = doc.documentName === 'JournalEntryPage' ? `${doc.parent?.name ?? ''} / ${doc.name}` : doc.name;
  return { uuid: doc.uuid, name, kind };
}

function actorPin(actor) {
  const level = actor.system?.details?.level?.value;
  const head = [actor.type, level != null ? `level ${level}` : '', hpText(actor)].filter(Boolean).join(', ');
  return [head, actorText(actor, PINNED_TEXT_CHARS)].filter(Boolean).join('\n');
}

/**
 * Pins that still exist (a deleted document is skipped): actors as whole text; journals as
 * passages in page order, which buildContext picks from by the question.
 */
async function pinnedPart(pins) {
  const items = [];
  const passages = [];
  for (const pin of pins ?? []) {
    const doc = await fromUuid(pin.uuid).catch(() => null);
    if (!doc) continue;
    if (doc.documentName === 'Actor') {
      // Say whose character it is, so the model doesn't voice a player's hero as an NPC.
      const kind = doc.hasPlayerOwner || doc.type === 'character' ? 'Player character' : doc.type === 'npc' ? 'NPC' : 'Actor';
      items.push({ kind, name: doc.name, text: actorPin(doc) });
      continue;
    }
    const pages = doc.documentName === 'JournalEntryPage'
      ? [doc]
      : [...doc.pages.contents].filter((p) => p.type === 'text').sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
    for (const page of pages) {
      const whole = isChats(page.parent);
      passages.push(...pagePassages(page).map((p) => (whole ? { ...p, whole } : p)));
    }
  }
  return { text: pinnedText(items), passages };
}

function tokensPart() {
  const seen = new Set();
  const out = [];
  const add = (token, role) => {
    const doc = token?.document ?? token;
    if (!doc || seen.has(doc.uuid)) return;
    seen.add(doc.uuid);
    const actor = token.actor ?? doc.actor;
    const level = actor?.system?.details?.level?.value;
    const head = [`${role}: ${doc.name ?? actor?.name ?? '?'}`, actor?.type, level != null ? `level ${level}` : ''].filter(Boolean).join(', ');
    const text = actorText(actor);
    out.push(text ? `${head}\n${text}` : head);
  };
  for (const t of canvas?.tokens?.controlled ?? []) add(t, 'Selected');
  for (const t of game.user?.targets ?? []) add(t, 'Targeted');
  return out.join('\n\n');
}

/* -------------------------------------------- */
/*  Story passages                              */
/* -------------------------------------------- */

/** page uuid → passages, for world and compendium pages alike. */
const passageCache = new Map();
/** pack collection → loaded page objects. */
const packPages = new Map();

function dropPage(page) {
  passageCache.delete(page?.uuid);
  const pack = page?.pack ?? page?.parent?.pack;
  if (pack) packPages.delete(pack);
}

function dropEntry(entry) {
  for (const p of entry?.pages ?? []) passageCache.delete(p.uuid);
  if (entry?.pack) packPages.delete(entry.pack);
}

Hooks.on('createJournalEntryPage', dropPage);
Hooks.on('updateJournalEntryPage', dropPage);
Hooks.on('deleteJournalEntryPage', dropPage);
Hooks.on('updateJournalEntry', dropEntry);
Hooks.on('deleteJournalEntry', dropEntry);

function pagePassages(page) {
  let list = passageCache.get(page.uuid);
  if (!list) {
    const title = `${page.parent?.name ?? ''} / ${page.name}`;
    list = splitPassages(title, storyText(page.text?.content)).map((p, i) => ({ id: `${page.uuid}#${i}`, ...p }));
    passageCache.set(page.uuid, list);
  }
  return list;
}

const isNotes = (entry) => !!entry?.getFlag?.(MODULE_ID, NOTES_FLAG) || entry?.id === getSetting('assistantNotesId');

async function packPagesFor(collection) {
  if (packPages.has(collection)) return packPages.get(collection);
  const pack = game.packs.get(collection);
  if (pack?.documentName !== 'JournalEntry') return [];
  const entries = await pack.getDocuments();
  const pages = entries.filter((e) => !isNotes(e)).flatMap((e) => e.pages.contents.filter((p) => p.type === 'text'));
  packPages.set(collection, pages);
  return pages;
}

/**
 * Documents an answer can link to, for linkIndex: world actors, journals and their pages the GM
 * can see, then the story compendiums' journals and pages (a world copy of a name wins).
 */
export async function linkTargets(pins = []) {
  const docs = [];
  // Pinned journals (and their pages) win a name shared with another document.
  const pinned = new Set(pins.map((p) => p.uuid));
  const add = (doc, kind, rank) => {
    const isPinned = pinned.has(doc.uuid) || pinned.has(doc.parent?.uuid);
    docs.push({ name: doc.name, uuid: doc.uuid, kind, rank: isPinned ? -1 : rank });
  };
  for (const actor of game.actors ?? []) if (actor.testUserPermission(game.user, 'OBSERVER')) add(actor, 'actor', 0);
  for (const entry of game.journal ?? []) {
    if (isNotes(entry) || !entry.testUserPermission(game.user, 'OBSERVER')) continue;
    add(entry, 'journal', 1);
    for (const page of entry.pages) add(page, 'page', 2);
  }
  for (const collection of getSetting('assistantPacks') ?? []) {
    try {
      for (const page of await packPagesFor(collection)) {
        add(page, 'page', 4);
        if (page.parent) add(page.parent, 'journal', 3);
      }
    } catch (err) {
      console.warn(`${MODULE_ID} | assistant: could not index ${collection} for links: ${err?.message ?? err}`);
    }
  }
  return docs;
}

async function passagesPart() {
  const out = [];
  for (const entry of game.journal) {
    if (isNotes(entry)) continue;
    for (const page of entry.pages) {
      if (page.type !== 'text' || !page.testUserPermission(game.user, 'OBSERVER')) continue;
      out.push(...pagePassages(page));
    }
  }
  for (const collection of getSetting('assistantPacks') ?? []) {
    try {
      for (const page of await packPagesFor(collection)) out.push(...pagePassages(page));
    } catch (err) {
      console.warn(`${MODULE_ID} | assistant: could not read ${collection}: ${err?.message ?? err}`);
    }
  }
  return out;
}

/** Runs one context part; a failure becomes an empty part (never thrown into the UI). */
async function safe(name, fn, fallback = '') {
  try {
    return (await fn()) ?? fallback;
  } catch (err) {
    console.warn(`${MODULE_ID} | assistant: ${name} context failed: ${err?.message ?? err}`);
    return fallback;
  }
}

/**
 * Budgeted context for /api/assistant/ask: notes, scene, combat, tokens and the best story passages.
 * reserve: tokens the conversation so far takes out of the budget (at most half of it).
 */
export async function gatherContext({ question = '', transcript = '', pins = [], reserve = 0 } = {}) {
  const budget = Number(getSetting('assistantBudget')) || 15000;
  const [notes, scene, pinned, combat, tokens, passages] = await Promise.all([
    safe('notes', notesPart),
    safe('scene', scenePart),
    safe('pinned', () => pinnedPart(pins), { text: '', passages: [] }),
    safe('combat', combatPart),
    safe('tokens', tokensPart),
    safe('passages', passagesPart, []),
  ]);
  return buildContext({
    world: { title: game.world.title, system: game.system.title },
    notes,
    scene,
    pinned: pinned.text,
    pinnedPassages: pinned.passages,
    combat,
    tokens,
    passages,
    query: `${question} ${transcript}`,
    budgetTokens: Math.max(Math.ceil(budget / 2), budget - reserve),
  });
}
