// Reads the data export of a Claude account: a zip with conversations.json in it, or that file by itself.
// Everything happens in the browser; nothing of the export is sent anywhere (no Foundry globals here).

/** Longest chat saved in a journal; the end of a longer one is kept. */
const MAX_CHARS = 300_000;
const NAME_CHARS = 80;

function refuse(code) {
  return Object.assign(new Error(code), { code });
}

/** What was written in a message, with the text of files pasted into it; thinking and tools are left out. */
function written(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  const body = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n\n') || message?.text;
  const files = (Array.isArray(message?.attachments) ? message.attachments : []).map((a) => a?.extracted_content);
  return [body, ...files].filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()).join('\n\n');
}

/** Editing a message starts a new branch: follow the latest message back, when the export says what it answers. */
function latestBranch(messages) {
  if (!messages.some((m) => m?.parent_message_uuid)) return messages;
  const byId = new Map(messages.map((m) => [m?.uuid, m]));
  const out = [];
  for (let m = messages.at(-1); m && !out.includes(m); m = byId.get(m.parent_message_uuid)) out.push(m);
  return out.reverse();
}

/** conversations.json (text or parsed) → [{ name, at, messages: [{ who: 'gm' | 'claude', text }] }], newest first. */
export function parseChats(json) {
  let data = json;
  if (typeof json === 'string') {
    try {
      data = JSON.parse(json);
    } catch {
      throw refuse('NotExport');
    }
  }
  if (!Array.isArray(data) || !data.some((c) => Array.isArray(c?.chat_messages))) throw refuse('NotExport');
  return data
    .map((c) => {
      const messages = latestBranch(Array.isArray(c?.chat_messages) ? c.chat_messages : [])
        .map((m) => ({ who: m?.sender === 'human' ? 'gm' : 'claude', text: written(m) }))
        .filter((m) => m.text);
      const name = (String(c?.name ?? '').trim() || messages[0]?.text || '').replace(/\s+/g, ' ').slice(0, NAME_CHARS);
      return { name, at: Date.parse(c?.updated_at) || 0, messages };
    })
    .filter((c) => c.messages.length)
    .sort((a, b) => b.at - a.at);
}

/** The text of every conversations*.json in a zip file. */
async function unzipConversations(blob) {
  // The list of files is at the end, after which there may be a comment of up to 64 kB.
  const tail = new DataView(await blob.slice(-65_557).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw refuse('NotExport');
  const size = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  if (start === 0xffffffff || size === 0xffffffff) throw refuse('Unpack');

  const list = new DataView(await blob.slice(start, start + size).arrayBuffer());
  const out = [];
  for (let at = 0; at + 46 <= list.byteLength && list.getUint32(at, true) === 0x02014b50;) {
    const method = list.getUint16(at + 10, true);
    const packed = list.getUint32(at + 20, true);
    const nameLength = list.getUint16(at + 28, true);
    const offset = list.getUint32(at + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(list.buffer, at + 46, nameLength));
    at += 46 + nameLength + list.getUint16(at + 30, true) + list.getUint16(at + 32, true);
    if (!/(^|\/)conversations[^/]*\.json$/i.test(name)) continue;
    if (packed === 0xffffffff || offset === 0xffffffff || ![0, 8].includes(method)) throw refuse('Unpack');
    const local = new DataView(await blob.slice(offset, offset + 30).arrayBuffer());
    const from = offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    const data = blob.slice(from, from + packed);
    out.push(await new Response(method === 8 ? data.stream().pipeThrough(new DecompressionStream('deflate-raw')) : data).text());
  }
  return out;
}

/** The chats in an export file. Throws an error with code NotExport or Unpack when it can't be read. */
export async function readExport(blob) {
  const magic = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  if (magic[0] !== 0x50 || magic[1] !== 0x4b) return parseChats(await blob.text());
  const files = await unzipConversations(blob);
  if (!files.length) throw refuse('NotExport');
  return files.flatMap((f) => parseChats(f)).sort((a, b) => b.at - a.at);
}

/** The chats of all the files of one export; files without chats are skipped when another has some. */
export async function readExports(blobs) {
  const chats = [];
  let failed = null;
  for (const blob of blobs) {
    try {
      chats.push(...(await readExport(blob)));
    } catch (err) {
      if (err?.code !== 'NotExport') throw err;
      failed = err;
    }
  }
  if (failed && !chats.length) throw failed;
  return chats.sort((a, b) => b.at - a.at);
}

/** A chat as text for the journal: who said what, the latest messages when it is too long. */
export function chatText(messages, max = MAX_CHARS) {
  const out = [];
  let room = max;
  for (const m of [...messages].reverse()) {
    const line = `${m.who === 'gm' ? 'GM' : 'Claude'}: ${m.text}`;
    room -= line.length + 2;
    if (room < 0) {
      out.unshift(out.length ? '…' : `…${line.slice(-max)}`);
      break;
    }
    out.unshift(line);
  }
  return out.join('\n\n');
}

/** The conversation a chat was added as, from the bot's list ([{ id, title, start, length }]), or null: { id, title, grown }. */
export function addedAs(chat, added) {
  const longest = Math.max(0, ...added.map((a) => a.start.length));
  const first = [];
  for (let size = 0, n = 0; n < chat.messages.length && size < longest; n++) {
    first.push(chat.messages[n]);
    size += chat.messages[n].text.length;
  }
  const start = chatText(first, Infinity);
  const found = added.filter((a) => a.start && start.startsWith(a.start));
  const hit = found.find((a) => a.title === chat.name) ?? found[0];
  return hit ? { id: hit.id, title: hit.title, grown: chatText(chat.messages, Infinity).length > hit.length } : null;
}

/** Chats whose name has the search text, then those that mention it. */
export function matchChats(chats, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return chats;
  const named = chats.filter((c) => c.name.toLowerCase().includes(q));
  return [...named, ...chats.filter((c) => !named.includes(c) && c.messages.some((m) => m.text.toLowerCase().includes(q)))];
}
