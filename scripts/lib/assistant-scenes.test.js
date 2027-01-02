import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerBlocks, sceneTexts } from './assistant-ui.js';

const ANSWER = 'Here it is:\n\n> "Go," [[he|Oleg]] says.\n>\n> **What do you do?**\n\n---\n\n**For you only:**\n- The DC is 20\n\n> Later, it rains.';

test('only the passages for the players are copied, never the notes for the GM', () => {
  const scenes = sceneTexts(ANSWER);
  assert.deepEqual(scenes, ['"Go," he says.\n\n**What do you do?**', 'Later, it rains.']);
  assert.doesNotMatch(scenes.join(), /For you only|DC/);
});

test('a passage broken by an empty line or a rule is one, as it is shown', () => {
  const text = '> One\n\n> Two\n---\n> Three\nNote\n>\n> Four';
  const shown = answerBlocks(text).reduce((n, b, i, all) => n + (b.quote && !all[i - 1]?.quote ? 1 : 0), 0);
  assert.deepEqual(sceneTexts(text), ['One\n\nTwo\n\nThree', 'Four']);
  assert.equal(shown, 2);
});

test('an answer without a passage has nothing to copy', () => {
  assert.deepEqual(sceneTexts('Just a note\n>'), []);
  assert.deepEqual(sceneTexts(undefined), []);
});

test('a scene the model forgot to mark is still a passage, up to the notes for the GM', () => {
  const hebrew = 'דנה פותחת את הדלת.\n\n״מי שם?״\n\n---\n\nאורי, מה עושים?\n\n---\n\n**בשבילך בלבד:**\n- **DC 20.** בלי גלגול';
  assert.deepEqual(sceneTexts(hebrew), ['דנה פותחת את הדלת.\n\n״מי שם?״\n\nאורי, מה עושים?']);
  assert.deepEqual(answerBlocks(hebrew).map((b) => !!b.quote), [true, true, true, false, false]);
  assert.deepEqual(sceneTexts('Dana opens the door.\n\n"Who is it?"\n\n## For the GM only\nDC 20'), ['Dana opens the door.\n\n"Who is it?"']);
});

test('answers that are not a scene get no passage', () => {
  // One line before the notes is a reply to the GM, a list is a plan, and marks the model did write are left alone.
  for (const text of ['קיבלתי, ממשיכים.\n\n**בשבילך בלבד:**\n- פתק', 'Plan:\n- one\n- two\n\nMore.\n\n**For you:**\n- note', 'One.\n\nTwo.\n\nFor you, she opens the door.']) assert.deepEqual(sceneTexts(text), []);
  assert.deepEqual(sceneTexts('Here it is.\n\nAs asked.\n\n> Scene\n\n**For you only:**\n- note'), ['Scene']);
});
