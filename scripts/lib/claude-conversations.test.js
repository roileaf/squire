import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationOptions, turnsToSend } from './claude-conversations.js';

test('the picker lists the conversations and marks the one in use', () => {
  const list = [{ id: 'a', title: 'Dana', at: 2 }, { id: 'b', title: 'Omer', at: 1 }];
  assert.deepEqual(conversationOptions(list, { id: 'b', title: 'Omer' }), [
    { id: 'a', title: 'Dana', selected: false },
    { id: 'b', title: 'Omer', selected: true },
  ]);
  assert.ok(conversationOptions(list, null).every((o) => !o.selected));
});

test('the one in use stays in the picker when the bot does not list it', () => {
  assert.deepEqual(conversationOptions([], { id: 'c', title: 'Old' }), [{ id: 'c', title: 'Old', selected: true }]);
  assert.deepEqual(conversationOptions(undefined, null), []);
});

test('what the conversation already holds is not sent again', () => {
  const turns = [{ question: '1' }, { question: '2', savedIn: 'a' }, { question: '3', savedIn: 'b' }];
  assert.deepEqual(turnsToSend(turns, 'a').map((t) => t.question), ['1', '3']);
  assert.deepEqual(turnsToSend(turns, undefined), turns);
});
