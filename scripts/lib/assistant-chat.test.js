import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyFor, historyTokens, followUpQuery, conversationText, chatHtml, sameName } from './assistant-chat.js';

const turn = (question, answer) => ({ question, answer });

test('history: the last six answered turns, oldest first, without link markers', () => {
  const turns = Array.from({ length: 8 }, (_, i) => turn(`q${i}`, `a${i}`));
  turns.push(turn('unanswered', '  '));
  assert.deepEqual(historyFor(turns).map((t) => t.question), ['q2', 'q3', 'q4', 'q5', 'q6', 'q7']);
  assert.deepEqual(historyFor([turn('who?', 'It is [[the trapper|Oleg]].')]), [{ question: 'who?', answer: 'It is the trapper.' }]);
  assert.deepEqual(historyFor(undefined), []);
});

test('history: long answers are cut and the oldest turns give way to the size limit', () => {
  const long = 'x'.repeat(9000);
  const got = historyFor([turn('q1', long), turn('q2', long), turn('q3', long), turn('q4', long)]);
  assert.deepEqual(got.map((t) => t.question), ['q3', 'q4']);
  assert.ok(got.every((t) => t.answer.length <= 4001 && t.answer.endsWith('…')));
});

test('history: a very long question is cut, not dropped with everything before it', () => {
  const got = historyFor([turn('q1', 'a1'), turn('x'.repeat(50_000), 'a2')]);
  assert.deepEqual(got.map((t) => t.answer), ['a1', 'a2']);
  assert.equal(got[1].question, `${'x'.repeat(4000)}…`);
});

test('history size in estimated tokens', () => {
  assert.equal(historyTokens([]), 0);
  assert.equal(historyTokens([turn('abcd', 'efgh')]), 2);
});

test('a short follow-up also searches with the previous question', () => {
  assert.equal(followUpQuery('and why?', [turn('Who is Oleg?', 'A trapper')]), 'and why? Who is Oleg?');
  assert.equal(followUpQuery('Who is Oleg?', []), 'Who is Oleg?');
});

test('the copied conversation names who said what and leaves out unanswered turns', () => {
  const text = conversationText([turn('Who?', '[[Oleg]].'), turn('lost', '')], { intro: 'Continued in Foundry:', gm: 'GM', assistant: 'Assistant' });
  assert.equal(text, 'Continued in Foundry:\n\nGM: Who?\n\nAssistant: Oleg.');
  assert.equal(conversationText([], { intro: 'x', gm: 'GM', assistant: 'A' }), '');
});

test('a pasted conversation becomes headings, lists and paragraphs', () => {
  const html = chatHtml('## Characters\n**Oleg** runs the post.\nHe is gruff.\n\n- Svetlana\n- Kesten\n1. First\n\n---\nEnd');
  assert.equal(html, '<h3>Characters</h3><p>Oleg runs the post.<br>He is gruff.</p><ul><li>Svetlana</li><li>Kesten</li><li>First</li></ul><p>End</p>');
});

test('pasted HTML is shown as text, never as markup', () => {
  const html = chatHtml('<img src=x onerror=alert(1)>\n# <b>x</b>\n- <script>');
  assert.doesNotMatch(html, /<(img|b|script)/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('a mostly Hebrew conversation reads right to left', () => {
  assert.equal(chatHtml('Oleg הוא סוחר זקן\n- דמות'), '<p dir="rtl">Oleg הוא סוחר זקן</p><ul dir="rtl"><li>דמות</li></ul>');
});

test('conversation names match whatever the case and spaces', () => {
  assert.equal(sameName(' Oleg ', 'oleg'), true);
  assert.equal(sameName('Oleg', 'Olga'), false);
});
