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
