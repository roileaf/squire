import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateTokens, words, scorePassages, splitPassages, buildContext, pinnedText } from './assistant-context.js';

const world = { title: 'Kingmaker', system: 'pf2e' };
const total = (ctx) => ctx.sections.reduce((n, s) => n + estimateTokens(s.text), 0);

test('estimateTokens is ceil(len/4)', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
});

test('words handles Hebrew and drops stopwords', () => {
  const w = words('The dragon שומר את המערה');
  assert.ok(w.includes('dragon'));
  assert.ok(w.includes('המערה'));
  assert.ok(!w.includes('the'));
});

test('scorePassages ranks the matching passage first and drops zeros', () => {
  const passages = [
    { id: 'a', title: 'Inn', text: 'A cozy tavern with ale.' },
    { id: 'b', title: 'Lair', text: 'The red dragon sleeps on gold. The dragon is old.' },
    { id: 'c', title: 'Road', text: 'A muddy road.' },
  ];
  const out = scorePassages(passages, 'where does the dragon sleep dragon');
  assert.deepEqual(out.map((p) => p.id), ['b']);
  assert.ok(out[0].score > 0);
});

test('title hits weigh more', () => {
  const passages = [
    { id: 'body', title: 'Misc', text: 'Something about the goblin here.' },
    { id: 'title', title: 'Goblin', text: 'Something about the thing here.' },
  ];
  const out = scorePassages(passages, 'goblin');
  assert.equal(out[0].id, 'title');
});

test('splitPassages packs paragraphs under maxChars', () => {
  const text = ['aaaa aaaa', 'bbbb bbbb', 'cccc cccc'].join('\n\n');
  const out = splitPassages('T', text, 25);
  assert.equal(out.length, 2);
  assert.ok(out.every((p) => p.title === 'T' && p.text.length <= 25));
  assert.equal(splitPassages('T', 'one\n\ntwo').length, 1);
});

test('buildContext stays within budget', () => {
  const big = 'word '.repeat(5000);
  const passages = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, title: `P${i}`, text: `dragon ${big}` }));
  const ctx = buildContext({ world, notes: big, scene: big, combat: big, tokens: big, passages, query: 'dragon', budgetTokens: 1000 });
  assert.ok(total(ctx) <= 1000, `total ${total(ctx)}`);
  assert.deepEqual(ctx.world, world);
});

test('buildContext orders sections and marks stability', () => {
  const passages = [{ id: 'a', title: 'Lair', text: 'dragon lair' }];
  const ctx = buildContext({ world, notes: 'n', scene: 's', combat: 'c', tokens: 't', passages, query: 'dragon', budgetTokens: 1000 });
  assert.deepEqual(
    // Story passages are re-ranked per question, so they sit outside the cached (stable) prefix.
    ctx.sections.map((s) => [s.title, s.stable, !!s.story]),
    [['Assistant Notes', true, false], ['Scene', true, false], ['Combat', false, false], ['Selected and targeted', false, false], ['Story passages', false, true]],
  );
  assert.equal(ctx.sections[4].text, '### Lair\ndragon lair');
});

test('pinned items go after the scene, within their share of the budget', () => {
  const ctx = buildContext({ world, notes: 'n', scene: 's', pinned: 'Actor: Bokken\nan old alchemist', passages: [], query: 'x', budgetTokens: 1000 });
  assert.deepEqual(ctx.sections.map((s) => s.title), ['Assistant Notes', 'Scene', 'Pinned by the GM']);
  assert.match(ctx.sections[2].text, /Bokken/);
  const big = buildContext({ world, pinned: 'word '.repeat(5000), passages: [], query: 'x', budgetTokens: 1000 });
  assert.ok(estimateTokens(big.sections[0].text) <= 300);
});

test('pinned journal passages: best matches for the question, in chapter order, not repeated as story passages', () => {
  const filler = 'river '.repeat(200);
  const pinnedPassages = [
    { id: 'c#0', title: 'Ch4 / Intro', text: `The chapter begins. ${filler}` },
    { id: 'c#1', title: 'Ch4 / Event 1', text: 'The first kingdom event: rumours spread through the kingdom.' },
    { id: 'c#2', title: 'Ch4 / Event 2', text: 'The second kingdom event follows: the rabble gather.' },
    { id: 'c#3', title: 'Ch4 / Hunting', text: `Hunting the beast. ${filler}` },
  ];
  const ctx = buildContext({ world, passages: [pinnedPassages[2]], pinnedPassages, query: 'kingdom event', budgetTokens: 1000 });
  const pinned = ctx.sections.find((s) => s.title === 'Pinned by the GM');
  assert.ok(pinned.text.indexOf('Event 1') < pinned.text.indexOf('Event 2'), pinned.text);
  assert.doesNotMatch(pinned.text, /Hunting/);
  assert.equal(ctx.sections.find((s) => s.story), undefined);
  assert.deepEqual(pinned.sources, ['Ch4 / Event 1', 'Ch4 / Event 2']);
});

test('pinned journal passages with no match for the question are sent from the start, within the share', () => {
  const pinnedPassages = Array.from({ length: 10 }, (_, i) => ({ id: `p#${i}`, title: `P${i}`, text: 'word '.repeat(150) }));
  const ctx = buildContext({ world, pinnedPassages, query: 'dragon', budgetTokens: 1000 });
  const pinned = ctx.sections.find((s) => s.title === 'Pinned by the GM');
  assert.match(pinned.text, /### P0/);
  assert.ok(estimateTokens(pinned.text) <= 300);
});

test('pinnedText heads each item with its kind and name', () => {
  assert.equal(
    pinnedText([{ kind: 'Actor', name: 'Bokken', text: 'an old alchemist' }, { kind: 'Journal', name: 'Oleg', text: '' }]),
    'Actor: Bokken\nan old alchemist\n\nJournal: Oleg',
  );
});

test('buildContext omits empty sections', () => {
  const ctx = buildContext({ world, notes: '', scene: '', combat: '', tokens: '', passages: [], query: 'x', budgetTokens: 1000 });
  assert.deepEqual(ctx.sections, []);
});

test('large notes keep the latest sessions', () => {
  const notes = Array.from({ length: 1000 }, (_, i) => `Session ${i} line of notes here.`).join('\n') + '\nFINAL SESSION END';
  assert.ok(estimateTokens(notes) > 5000);
  const ctx = buildContext({ world, notes, scene: '', combat: '', tokens: '', passages: [], query: 'x', budgetTokens: 5000 });
  const section = ctx.sections.find((s) => s.title === 'Assistant Notes');
  assert.ok(section.text.endsWith('FINAL SESSION END'));
  assert.ok(estimateTokens(section.text) <= 2000);
});

test('dropped notes text can still surface as a passage', () => {
  const head = 'The secret passphrase is xyzzyplugh.\n\n';
  const notes = head + 'filler line\n'.repeat(2000);
  const ctx = buildContext({ world, notes, scene: '', combat: '', tokens: '', passages: [], query: 'passphrase xyzzyplugh', budgetTokens: 2000 });
  const story = ctx.sections.find((s) => s.title === 'Story passages');
  assert.ok(story && story.text.includes('xyzzyplugh'));
  assert.ok(total(ctx) <= 2000);
});

test('the story section lists the titles of the passages it carries', () => {
  const passages = [{ id: 'a', title: 'Bokken', text: 'Bokken the hermit lives by the river.' }, { id: 'b', title: 'Stag Lord', text: 'Bandit king of the fort.' }];
  const ctx = buildContext({ world, notes: '', scene: '', combat: '', tokens: '', passages, query: 'bokken hermit', budgetTokens: 2000 });
  const story = ctx.sections.find((s) => s.story);
  assert.ok(story.sources.includes('Bokken'));
  assert.equal(story.sources.length, new Set(story.sources).size);
});

test('weak passages are left out even when the budget has room', () => {
  const passages = [
    { id: 'a', title: 'Bokken', text: 'Bokken the hermit alchemist wears a silver chain with a strange symbol.' },
    { id: 'b', title: 'Hut', text: 'The hut is cluttered with bottles. A hermit lived here once.' },
    ...Array.from({ length: 6 }, (_, i) => ({ id: `w${i}`, title: `Filler ${i}`, text: `Travel notes ${i}: a chain of hills along the river.` })),
  ];
  const ctx = buildContext({ world, notes: '', scene: '', combat: '', tokens: '', passages, query: 'Bokken silver chain symbol', budgetTokens: 30000 });
  const story = ctx.sections.find((s) => s.story);
  assert.deepEqual(story.sources, ['Bokken']);
});

test('at most 6 story passages are sent', () => {
  const passages = Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, title: `Bokken ${i}`, text: 'Bokken the hermit and his silver chain.' }));
  const ctx = buildContext({ world, notes: '', scene: '', combat: '', tokens: '', passages, query: 'Bokken silver chain', budgetTokens: 30000 });
  assert.equal(ctx.sections.find((s) => s.story).sources.length, 6);
});

test('a brought-in conversation is sent whole while it fits, not only the matching part', () => {
  const text = (size) => ({
    world: {},
    pinnedPassages: [
      { id: 'c0', title: 'Chat', text: `Oleg runs the post. ${'x'.repeat(size)}`, whole: true },
      { id: 'c1', title: 'Chat', text: 'Svetlana keeps a secret', whole: true },
      { id: 'j0', title: 'Journal', text: 'Unrelated chapter text' },
    ],
    query: 'Oleg',
    budgetTokens: 1000,
  });
  const pinned = (c) => c.sections.find((s) => s.title === 'Pinned by the GM')?.text ?? '';
  const small = pinned(buildContext(text(10)));
  assert.match(small, /Oleg runs/);
  assert.match(small, /Svetlana/);
  assert.doesNotMatch(small, /Unrelated/);
  const big = buildContext({ ...text(10), pinnedPassages: [...text(10).pinnedPassages, { id: 'c2', title: 'Chat', text: 'y'.repeat(2000), whole: true }] });
  assert.match(pinned(big), /Oleg runs/);
  assert.doesNotMatch(pinned(big), /Svetlana/);
});
