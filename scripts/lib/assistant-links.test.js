import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitLinks, plainAnswer, linkIndex, resolveLink } from './assistant-links.js';

test('splitLinks turns [[shown|Target]] and [[Name]] into link parts', () => {
  assert.deepEqual(splitLinks('ראו את [[צרות עם ננס מוזר|Trouble with a Strange Gnome]] עכשיו'), [
    { text: 'ראו את ' },
    { text: 'צרות עם ננס מוזר', ref: 'Trouble with a Strange Gnome' },
    { text: ' עכשיו' },
  ]);
  assert.deepEqual(splitLinks('Ask [[Oleg]].'), [{ text: 'Ask ' }, { text: 'Oleg', ref: 'Oleg' }, { text: '.' }]);
  assert.deepEqual(splitLinks('no links'), [{ text: 'no links' }]);
});

test('plainAnswer keeps the shown text and hides a marker still streaming in', () => {
  assert.equal(plainAnswer('Meet [[גריגורי|Grigori]] and [[Oleg]].'), 'Meet גריגורי and Oleg.');
  assert.equal(plainAnswer('Meet [[גריגו'), 'Meet ');
  assert.equal(plainAnswer('Meet [[גריגורי|Grig'), 'Meet ');
});

const docs = [
  { name: 'Grigori', uuid: 'Actor.g', kind: 'actor', rank: 0 },
  { name: 'Trouble with a Strange Gnome', uuid: 'JournalEntry.k.JournalEntryPage.t', kind: 'page', rank: 1 },
  { name: "Oleg's Trading Post", uuid: 'JournalEntry.o', kind: 'journal', rank: 2 },
  { name: 'Grigori', uuid: 'Compendium.km.actors.Actor.g2', kind: 'actor', rank: 3 },
  { name: 'Rivers Run Red', uuid: 'JournalEntry.r', kind: 'journal', rank: 2 },
];

test('resolveLink matches names regardless of case, punctuation and a leading "The"', () => {
  const index = linkIndex(docs);
  assert.equal(resolveLink(index, 'grigori')?.uuid, 'Actor.g');
  assert.equal(resolveLink(index, 'Trouble With A Strange Gnome!')?.uuid, 'JournalEntry.k.JournalEntryPage.t');
  assert.equal(resolveLink(index, "the Oleg's Trading Post")?.uuid, 'JournalEntry.o');
});

test('resolveLink prefers world documents over compendium copies', () => {
  assert.equal(resolveLink(linkIndex(docs), 'Grigori')?.uuid, 'Actor.g');
});

test('resolveLink prefers a pinned document (rank below 0) even over an exact name elsewhere', () => {
  const index = linkIndex([
    { name: 'Troll Trouble', uuid: 'cover', kind: 'page', rank: 2 },
    { name: 'Part 2: Troll Trouble', uuid: 'pinned', kind: 'page', rank: -1 },
  ]);
  assert.equal(resolveLink(index, 'Troll Trouble')?.uuid, 'pinned');
});

test('resolveLink finds a known name inside a longer reference', () => {
  const index = linkIndex(docs);
  assert.equal(resolveLink(index, 'Event: Trouble with a Strange Gnome')?.uuid, 'JournalEntry.k.JournalEntryPage.t');
  assert.equal(resolveLink(index, 'Grigori the rabble-rouser')?.uuid, 'Actor.g');
  // A single word never matches part of a longer name.
  assert.equal(resolveLink(index, 'Oleg'), null);
  assert.equal(resolveLink(index, 'Red'), null);
  assert.equal(resolveLink(index, 'Nobody Here'), null);
});
