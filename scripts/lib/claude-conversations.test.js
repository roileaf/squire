import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caughtUp, conversationOptions, latestTurns, threadFor, turnsToSend } from './claude-conversations.js';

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

test('the window shows the saved history, then what was asked here and not saved', () => {
  const here = [{ question: 'loose', answer: '1' }, { question: 'other', answer: '2', savedIn: 'b' }];
  const thread = threadFor(here, 'a', { turns: [{ question: 'old', answer: '0' }], more: true });
  assert.deepEqual(thread.map((t) => [t.question, t.savedIn]), [['old', 'a'], ['loose', undefined]]);
  assert.equal(thread[0].more, true);
  // Already saved in the conversation, so it is not sent to it again.
  assert.deepEqual(turnsToSend(thread, 'a').map((t) => t.question), ['loose']);
});

test('without a conversation only the questions saved nowhere stay', () => {
  assert.deepEqual(threadFor([{ question: 'loose' }, { question: 'x', savedIn: 'b' }], undefined, null).map((t) => t.question), ['loose']);
});

test('a long conversation keeps its latest 30 on screen, but nothing that is saved nowhere is dropped', () => {
  const turns = [{ question: 'loose' }, ...Array.from({ length: 35 }, (_, i) => ({ question: String(i), savedIn: 'a' }))];
  const shown = latestTurns(turns);
  assert.equal(shown.length, 30);
  assert.deepEqual([shown[0].question, shown[1].question, shown.at(-1).question], ['loose', '6', '34']);
  assert.equal(shown[0].more, true);
  assert.equal(latestTurns(turns.slice(0, 30)).length, 30);
  assert.equal(latestTurns(turns.slice(0, 30))[0].more, undefined);
  assert.equal(latestTurns(Array.from({ length: 40 }, () => ({ question: 'x' }))).length, 40);
});

test('messages written elsewhere join the window; what it already shows stays as it is', () => {
  const shown = { question: 'Next scene', answer: 'Rain.\nWind.', savedIn: 'a', sources: 'Journal' };
  const loose = { question: 'loose', answer: 'x' };
  const turns = [{ question: 'old', answer: '0', savedIn: 'a' }, shown, loose];
  const saved = [{ question: 'old', answer: '0' }, { question: 'the whole quick prompt', answer: 'Rain.\n\nWind.' }];
  assert.equal(caughtUp(turns, 'a', { turns: saved, more: false }), null);
  const next = caughtUp(turns, 'a', { turns: [...saved, { question: 'from the phone', answer: 'Sun.' }], more: false });
  assert.deepEqual(next.map((x) => x.question), ['old', 'Next scene', 'from the phone', 'loose']);
  assert.equal(next[1], shown);
  assert.equal(next[2].savedIn, 'a');
  // An empty window gets all of it.
  assert.equal(caughtUp([], 'a', { turns: saved, more: true }).length, 2);
  assert.equal(caughtUp([], 'a', { turns: [], more: false }), null);
  // The same short answer twice is two messages.
  const twice = [{ question: '1', answer: 'Yes.' }, { question: '2', answer: 'Yes.' }];
  assert.deepEqual(caughtUp([{ question: '1', answer: 'Yes.', savedIn: 'a' }], 'a', { turns: twice, more: false }).map((x) => x.question), ['1', '2']);
});
