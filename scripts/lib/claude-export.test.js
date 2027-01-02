import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { addedAs, chatText, matchChats, parseChats, readExport, readExports } from './claude-export.js';

const msg = (sender, text, extra = {}) => ({ uuid: text, sender, text: '', content: [{ type: 'text', text }], ...extra });
const chat = (name, updated_at, chat_messages) => ({ uuid: name, name, updated_at, chat_messages });

/** A small zip file: [name, text, stored?] entries. */
function zip(entries) {
  const locals = [];
  const central = [];
  let at = 0;
  for (const [name, text, stored] of entries) {
    const n = Buffer.from(name);
    const raw = Buffer.from(text);
    const data = stored ? raw : deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(stored ? 0 : 8, 10);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(n.length, 28);
    dir.writeUInt32LE(at, 42);
    locals.push(local, n, data);
    central.push(dir, n);
    at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return new Blob([...locals, dir, end]);
}

test('chats come newest first, without the empty ones', () => {
  const chats = parseChats(JSON.stringify([
    chat('Old', '2026-01-01T00:00:00Z', [msg('human', 'hi'), msg('assistant', 'hello')]),
    chat('Empty', '2026-03-01T00:00:00Z', []),
    chat('', '2026-02-01T00:00:00Z', [msg('human', 'Who is\n the miller?')]),
  ]));
  assert.deepEqual(chats.map((c) => c.name), ['Who is the miller?', 'Old']);
  assert.equal(chats[1].at, Date.parse('2026-01-01T00:00:00Z'));
  assert.deepEqual(chats[1].messages, [{ who: 'gm', text: 'hi' }, { who: 'claude', text: 'hello' }]);
});

test('a message is its written text: no thinking or tools, but pasted attachments count', () => {
  const [c] = parseChats([
    chat('C', '', [
      msg('human', 'see this', { attachments: [{ file_name: 'notes.txt', extracted_content: 'The mill burned.' }] }),
      { sender: 'assistant', text: 'fallback', content: [{ type: 'thinking', thinking: 'HIDDEN' }, { type: 'tool_use', input: 'TOOL' }, { type: 'text', text: 'ok' }] },
      { sender: 'human', text: 'older format' },
    ]),
  ]);
  assert.deepEqual(c.messages.map((m) => m.text), ['see this\n\nThe mill burned.', 'ok', 'older format']);
});

test('only the latest version of an edited message is kept', () => {
  const [c] = parseChats([chat('C', '', [
    msg('human', 'a', { parent_message_uuid: 'root' }),
    msg('assistant', 'first try', { parent_message_uuid: 'a' }),
    msg('human', 'edited', { parent_message_uuid: 'root' }),
    msg('assistant', 'second try', { parent_message_uuid: 'edited' }),
  ])]);
  assert.deepEqual(c.messages.map((m) => m.text), ['edited', 'second try']);
});

test('reads conversations.json by itself or inside the downloaded zip', async () => {
  const json = JSON.stringify([chat('שיחה', '2026-01-01T00:00:00Z', [msg('human', 'שלום')])]);
  assert.equal((await readExport(new Blob([json])))[0].name, 'שיחה');
  for (const stored of [false, true]) {
    const file = zip([['users.json', '[{"email":"x"}]'], ['data/conversations.json', json, stored]]);
    assert.equal((await readExport(file))[0].messages[0].text, 'שלום');
  }
});

test('a large export split over several files is read as one', async () => {
  const part = (name, at) => zip([['conversations.json', JSON.stringify([chat(name, at, [msg('human', 'x')])])]]);
  const chats = await readExports([part('Old', '2026-01-01T00:00:00Z'), zip([['projects.json', '[]']]), part('New', '2026-02-01T00:00:00Z')]);
  assert.deepEqual(chats.map((c) => c.name), ['New', 'Old']);
  await assert.rejects(readExports([zip([['projects.json', '[]']])]), (e) => e.code === 'NotExport');
});

test('anything else is refused with a code the window can explain', async () => {
  const code = (c) => (e) => e.code === c;
  await assert.rejects(readExport(new Blob(['not json'])), code('NotExport'));
  await assert.rejects(readExport(new Blob(['[{"email":"x"}]'])), code('NotExport'));
  await assert.rejects(readExport(zip([['users.json', '[]']])), code('NotExport'));
});

test('a chat becomes labelled text; a huge one keeps its end', () => {
  const messages = [{ who: 'gm', text: 'Who?' }, { who: 'claude', text: 'Oleg.' }];
  assert.equal(chatText(messages), 'GM: Who?\n\nClaude: Oleg.');
  const cut = chatText([{ who: 'gm', text: 'x'.repeat(50) }, ...messages], 40);
  assert.equal(cut, '…\n\nGM: Who?\n\nClaude: Oleg.');
});

test('search matches the name first and then the text, any case', () => {
  const chats = [{ name: 'Recipes', messages: [{ text: 'like OLEG makes' }] }, { name: 'Oleg plot', messages: [] }, { name: 'Taxes', messages: [] }];
  assert.deepEqual(matchChats(chats, ' oleg ').map((c) => c.name), ['Oleg plot', 'Recipes']);
  assert.equal(matchChats(chats, '').length, 3);
});

test('finds the conversation a chat was added as, and whether the chat has grown', () => {
  const m = (who, text) => ({ who, text });
  const messages = [m('gm', 'Who?'), m('claude', 'Oleg.')];
  const saved = { id: 'a', title: 'Dana', start: 'GM: Who?\n\nClaude: Oleg.', length: 23 };
  assert.deepEqual(addedAs({ name: 'Dana', messages }, [saved]), { id: 'a', title: 'Dana', grown: false });
  assert.deepEqual(addedAs({ name: 'Renamed', messages: [...messages, m('gm', 'why?')] }, [saved]), { id: 'a', title: 'Dana', grown: true });
  assert.equal(addedAs({ name: 'Dana', messages: [m('gm', 'Other')] }, [saved]), null);
  assert.equal(addedAs({ name: 'Dana', messages }, []), null);
  // Two chats that start with the same long prompt: the one with this name.
  const prompt = 'p'.repeat(3000);
  const start = ('GM: ' + prompt).slice(0, 2000);
  const both = [{ id: 'b', title: 'Bo', start, length: 3004 }, { id: 'c', title: 'Cy', start, length: 3004 }];
  assert.equal(addedAs({ name: 'Cy', messages: [m('gm', prompt)] }, both).id, 'c');
});
