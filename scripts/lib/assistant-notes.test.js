import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOTES_PAGES, NOTES_FLAG, appendEntry, notesText, spellingMap, spellingRows, withCharacters, withHeardNames } from './assistant-notes.js';

test('constants', () => {
  assert.deepEqual(NOTES_PAGES, ['Sessions', 'Improvised', 'Notes']);
  assert.equal(NOTES_FLAG, 'assistantNotes');
});

test('appendEntry appends a dated entry', () => {
  assert.equal(appendEntry('<p>old</p>', { date: '2026-12-02', text: 'a\nb' }), '<p>old</p><h3>2026-12-02</h3><p>a<br>b</p>');
  assert.equal(appendEntry('', { date: 'd', text: 't' }), '<h3>d</h3><p>t</p>');
});

test('appendEntry escapes HTML', () => {
  const out = appendEntry('', { date: 'd', text: `<script>alert("x")</script> & 'y'` });
  assert.ok(out.includes('&lt;script&gt;'));
  assert.ok(!out.includes('<script>'));
  assert.ok(out.includes('&amp;') && out.includes('&quot;') && out.includes('&#39;'));
});

test('appendEntry with sections: "## " lines are headings, 🔒 ones open a secret block until the next heading', () => {
  let n = 0;
  const makeId = () => `id${++n}`;
  const text = 'Draft\n## What happened\n- a <b>\n- b\n\n## 🔒 Open threads\n- c\n## 🔒Improvised facts\n- d & e';
  assert.equal(
    appendEntry('<p>old</p>', { date: 'd', text, sections: true, makeId }),
    '<p>old</p><h3>d</h3><p>Draft</p>'
      + '<h4>What happened</h4><p>- a &lt;b&gt;<br>- b</p>'
      + '<section class="secret" id="secret-id1"><h4>Open threads</h4><p>- c</p></section>'
      + '<section class="secret" id="secret-id2"><h4>Improvised facts</h4><p>- d &amp; e</p></section>',
  );
});

test('appendEntry with sections: no headings saves the text as before', () => {
  assert.equal(appendEntry('', { date: 'd', text: 'a\nb', sections: true }), '<h3>d</h3><p>a<br>b</p>');
});

test('appendEntry saves right-to-left text as such, also when a line starts with an English word', () => {
  assert.equal(
    appendEntry('', { date: 'd', text: '- Grapple על הדרקון\n- הוא תקף (Frightened 2).' }),
    '<h3 dir="rtl">d</h3><p dir="rtl">- Grapple על הדרקון<br>- הוא תקף (Frightened 2).</p>',
  );
  assert.equal(
    appendEntry('', { date: 'd', text: 'טיוטה\n## מה קרה\n- קרב\n## 🔒 Loose ends\n- קצה\n- Dragon', sections: true, makeId: () => 'x' }),
    '<h3 dir="rtl">d</h3><p dir="rtl">טיוטה</p><h4 dir="rtl">מה קרה</h4><p dir="rtl">- קרב</p>'
      + '<section class="secret" id="secret-x"><h4 dir="rtl">Loose ends</h4><p dir="rtl">- קצה<br>- Dragon</p></section>',
  );
});

test('appendEntry leaves mostly English text left-to-right, with a Hebrew name in it too', () => {
  assert.equal(appendEntry('', { date: 'd', text: 'דנה opened the old gate' }), '<h3>d</h3><p>דנה opened the old gate</p>');
});

test('spellingRows trims rows and drops incomplete ones; the last spelling of a name wins', () => {
  assert.deepEqual(
    spellingRows([{ name: ' DANA ', spelled: ' דנה ' }, { name: 'x', spelled: '' }, { name: '', spelled: 'y' }, null, { name: 'A, B=C', spelled: 'אב' }, { name: 'dana', spelled: 'דינה' }]),
    [{ name: 'dana', spelled: 'דינה' }, { name: 'A, B=C', spelled: 'אב' }],
  );
  assert.deepEqual(spellingRows(undefined), []);
});

test('spellingMap turns saved rows into the name → spelling map the bot takes', () => {
  assert.deepEqual(spellingMap([{ name: 'DANA', spelled: 'דנה' }, { name: 'Omer', spelled: 'עומר' }]), { DANA: 'דנה', Omer: 'עומר' });
  assert.deepEqual(spellingMap([]), {});
});

test('withHeardNames adds an empty row for each speaker not listed yet', () => {
  const rows = [{ name: 'DANA', spelled: 'דנה' }];
  const lines = ['[20:01:02] Dana: hello: there', '[20:01:05] Omer: hi', '[20:01:09] Omer: again', 'not a line'];
  assert.deepEqual(withHeardNames(rows, lines), [{ name: 'DANA', spelled: 'דנה' }, { name: 'Omer', spelled: '' }]);
  assert.deepEqual(withHeardNames([], undefined), []);
});

test('notesText keeps page headers and secret blocks', () => {
  const out = notesText([
    { name: 'Sessions', html: '<h3>Day 1</h3><p>Met the <b>king</b>.&nbsp;Fine &amp; well.</p>' },
    { name: 'Notes', html: '<p>Public</p><section class="secret"><p>Traitor is Bob</p></section>' },
  ]);
  assert.ok(out.startsWith('# Sessions\n'));
  assert.ok(out.includes('# Notes\n'));
  assert.ok(out.includes('Met the king. Fine & well.'));
  assert.ok(out.includes('Traitor is Bob'));
  assert.ok(!out.includes('<'));
});

test('withCharacters adds an empty row for each character not listed yet', () => {
  const rows = [{ name: 'amiri', spelled: 'אמירי' }];
  assert.deepEqual(withCharacters(rows, ['Amiri', 'Bo "Red" Baker', 'Bo "Red" Baker', '', 'A: B', undefined]), [
    { name: 'amiri', spelled: 'אמירי' },
    { name: 'Bo "Red" Baker', spelled: '' },
  ]);
  assert.equal(rows.length, 1, 'the saved rows are left alone');
});
