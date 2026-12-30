import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followsEnd } from './assistant-ui.js';

const at = (scrollTop) => ({ scrollTop, scrollHeight: 1000, clientHeight: 200 });

test('scrolling up stops following the text at once, even by a little', () => {
  assert.equal(followsEnd(true, 800, at(790)), false);
  assert.equal(followsEnd(true, 800, at(100)), false);
});

test('scrolling back to the bottom follows again, part of the way does not', () => {
  assert.equal(followsEnd(false, 100, at(800)), true);
  assert.equal(followsEnd(false, 100, at(500)), false);
});

test('without a scroll by the GM nothing changes, however long the text has grown', () => {
  assert.equal(followsEnd(true, 300, at(300)), true);
  assert.equal(followsEnd(false, 799, at(800)), false);
});
