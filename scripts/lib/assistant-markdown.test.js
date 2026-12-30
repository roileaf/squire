import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerBlocks, lineDir } from './assistant-ui.js';

const plain = (b) => b.parts.map((p) => [p.kind, p.text]);

test('a quoted passage is marked as one, without the > signs, and a rule is dropped', () => {
  const blocks = answerBlocks('> "לך," הוא אומר.\n>\n> **דנה, מה עושים עכשיו?**\n\n---\n\n**בשבילך בלבד:**\n- **DC 20.** בלי גלגול');
  assert.deepEqual(blocks.map((b) => [b.type, !!b.quote]), [['p', true], ['p', true], ['p', false], ['list', false]]);
  assert.deepEqual(plain(blocks[1]), [['strong', 'דנה, מה עושים עכשיו?']]);
  assert.deepEqual(plain(blocks[2]), [['label', 'בשבילך בלבד:']]);
  assert.deepEqual(blocks[3].items[0].map((p) => [p.kind, p.text]), [['strong', 'DC 20.'], ['text', ' בלי גלגול']]);
});

test('bold inside a line is kept, and unfinished bold shows no stars', () => {
  assert.deepEqual(plain(answerBlocks('תבקש **Perception** עכשיו')[0]), [['text', 'תבקש '], ['strong', 'Perception'], ['text', ' עכשיו']]);
  assert.deepEqual(plain(answerBlocks('תבקש **Perc')[0]), [['text', 'תבקש Perc']]);
});

test('a Hebrew line that starts with an English word still reads right to left', () => {
  assert.equal(lineDir('DC 20. זה מול ה־Perception של השומר'), 'rtl');
  assert.equal(lineDir('Oleg says שלום to them and walks off'), 'ltr');
  assert.equal(lineDir('DC 20'), 'auto');
});

test('a table becomes rows of cells, without its ruler line', () => {
  const [before, table, after] = answerBlocks('לפני\n| מה | קורה |\n|---|:--|\n| **שורקים** | שקט |\nאחרי');
  assert.equal(table.type, 'table');
  assert.deepEqual(table.rows.map((r) => r.map((c) => c.map((p) => p.text).join(''))), [['מה', 'קורה'], ['שורקים', 'שקט']]);
  assert.equal(table.rows[1][0][0].kind, 'strong');
  assert.deepEqual([before.type, after.type], ['p', 'p']);
});
