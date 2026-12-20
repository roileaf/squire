import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUICK_HINTS, quickQuery, quickRequest, statusKey, nearBottom, answerBlocks, textDir, formatUsage, sourcesLine, campaignVocabulary, localOptions, sourceTitles, askLocal, modelBadge } from './assistant-ui.js';

test('answerBlocks carries link markers as parts with a ref, inside speech too', () => {
  const [p] = answerBlocks('פגשו את [[גריגורי|Grigori]] שאמר "שלום [[אולג|Oleg]]" ליד');
  assert.deepEqual(p.parts.filter((x) => x.ref).map((x) => [x.kind, x.text, x.ref]), [
    ['text', 'גריגורי', 'Grigori'],
    ['speech', 'אולג', 'Oleg'],
  ]);
  assert.ok(!p.parts.some((x) => x.text.includes('[[')));
});

test('answerBlocks hides markers in headings and a marker still streaming in', () => {
  assert.deepEqual(answerBlocks('If they ask about [[Oleg]]:'), [{ type: 'h', text: 'If they ask about Oleg' }]);
  const [p] = answerBlocks('Then [[גריג');
  assert.equal(p.parts.map((x) => x.text).join('').trim(), 'Then');
});

test('sourceTitles lists every source, past the six the line shows', () => {
  const sections = Array.from({ length: 9 }, (_, i) => ({ title: `S${i}`, text: 'x' }));
  assert.deepEqual(sourceTitles(sections), ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8']);
  assert.match(sourcesLine(sections), /\+3$/);
});

test('localOptions shows each local model, greyed out when the bot has none', () => {
  const opts = localOptions({ local: { summary: 'squire-moe', fast: null } }, { summary: false, fast: true });
  assert.deepEqual(opts, [
    { key: 'summary', model: 'squire-moe', available: true, checked: false },
    { key: 'fast', model: null, available: false, checked: true },
    { key: 'typed', model: null, available: false, checked: false },
  ]);
  // No status yet (or an older bot): all unavailable, ticks kept as saved.
  assert.deepEqual(localOptions(null, { summary: true, fast: true }).map((o) => o.available), [false, false, false]);
});

test('typed questions use the local model only when the GM opts in', () => {
  const opts = localOptions({ local: { summary: null, fast: 'squire-gemma' } }, {});
  assert.deepEqual(opts.find((o) => o.key === 'typed'), { key: 'typed', model: 'squire-gemma', available: true, checked: false });
  assert.equal(askLocal({}, 'here'), true);
  assert.equal(askLocal({ fast: false }, 'here'), false);
  assert.equal(askLocal({}, undefined), false);
  assert.equal(askLocal({ typed: true }, undefined), true);
  // Typed on local still needs the local model switched on.
  assert.equal(askLocal({ typed: true, fast: false }, undefined), false);
});

test('modelBadge names the model that answered', () => {
  assert.equal(modelBadge({ model: 'squire-gemma', local: true }), 'squire-gemma · local');
  assert.equal(modelBadge({ model: 'haiku', local: false }), 'haiku');
  assert.equal(modelBadge({}), '');
});

test('quickQuery searches for the NPC, actor, scene and template words, not the key', () => {
  const q = quickQuery({ quick: 'npc', target: 'Old Bokken', actorName: 'Bokken', sceneName: 'Oleg\'s Trading Post' });
  assert.match(q, /Old Bokken/);
  assert.match(q, /Bokken/);
  assert.match(q, /Oleg's Trading Post/);
  assert.match(q, /say/);
  assert.doesNotMatch(q, /\bnpc\b/);
});

test('quickQuery keeps a typed question and skips empty parts', () => {
  assert.equal(quickQuery({ question: 'where is the lair?' }), 'where is the lair?');
  const q = quickQuery({ quick: 'here', sceneName: 'Stag Lord Fort' });
  assert.equal(q, `${QUICK_HINTS.here} Stag Lord Fort`);
  assert.equal(quickQuery({ quick: 'bogus' }), '');
  assert.equal(quickQuery({}), '');
});

test('QUICK_HINTS covers every quick button', () => {
  assert.deepEqual(Object.keys(QUICK_HINTS).sort(), ['here', 'name', 'next', 'npc']);
});

test('statusKey changes only when what the status bar shows changes', () => {
  const status = { listening: false, channel: null, people: 0, stt: { ok: true }, lines: [], optedOut: 0 };
  const channels = [{ id: '333333333333333333', name: 'Table', members: 2 }];
  const k = statusKey({ status, error: null, channels });
  assert.equal(statusKey({ status: { ...status }, error: null, channels: [{ ...channels[0] }] }), k);
  assert.notEqual(statusKey({ status, error: null, channels: [{ ...channels[0], members: 3 }] }), k);
  assert.notEqual(statusKey({ status: { ...status, lines: ['[10:00:00] Ann: hi'] }, error: null, channels }), k);
  assert.notEqual(statusKey({ status: null, error: 'down', channels }), k);
  assert.notEqual(statusKey({ status, error: null, channels, channel: 'x' }), k);
});

const kinds = (parts) => parts.map((p) => `${p.kind}:${p.text}`);

test('answerBlocks splits stage directions and spoken lines', () => {
  const blocks = answerBlocks('(wipes his hands) "Fine. Fine." He sighs.\n\n(if pressed) "Not one step closer!"');
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].type, 'p');
  assert.deepEqual(kinds(blocks[0].parts), ['stage:(wipes his hands)', 'text: ', 'speech:"Fine. Fine."', 'text: He sighs.']);
  assert.deepEqual(kinds(blocks[1].parts), ['stage:(if pressed)', 'text: ', 'speech:"Not one step closer!"']);
});

test('answerBlocks handles Hebrew quote marks but not gershayim inside words', () => {
  const [b] = answerBlocks('(מתעטש) ״טוב. חול.״ אמר צה״ל');
  assert.deepEqual(kinds(b.parts), ['stage:(מתעטש)', 'text: ', 'speech:״טוב. חול.״', 'text: אמר צה״ל']);
});

test('answerBlocks groups dash lines into a list with bold labels', () => {
  const blocks = answerBlocks('Bokken\'s hut: small and smoky.\n- On the table: bottles of all kinds.\n- The task: three potions.\n- plain item');
  assert.deepEqual(blocks.map((b) => b.type), ['p', 'list']);
  assert.deepEqual(kinds(blocks[0].parts), ['label:Bokken\'s hut:', 'text: small and smoky.']);
  assert.equal(blocks[1].items.length, 3);
  assert.deepEqual(kinds(blocks[1].items[0]), ['label:On the table:', 'text: bottles of all kinds.']);
  assert.deepEqual(kinds(blocks[1].items[2]), ['text:plain item']);
});

test('answerBlocks drops stray Markdown bold markers and blank lines', () => {
  const blocks = answerBlocks('**Bokken:** hello\n\n\n');
  assert.equal(blocks.length, 1);
  assert.deepEqual(kinds(blocks[0].parts), ['label:Bokken:', 'text: hello']);
});

test('answerBlocks does not treat a long sentence with a colon as a label', () => {
  const [b] = answerBlocks('He says that the reason he came here today is simple: money.');
  assert.deepEqual(kinds(b.parts), ['text:He says that the reason he came here today is simple: money.']);
});

test('answerBlocks makes a short line ending with a colon a heading', () => {
  const blocks = answerBlocks('אם השחקנים שואלים למה הוא מתעניין:\nהוא מתקדם צעד ״לא לגעת.״\n\nIf they press:   \nHe flinches.');
  assert.deepEqual(blocks.map((b) => b.type), ['h', 'p', 'h', 'p']);
  assert.equal(blocks[0].text, 'אם השחקנים שואלים למה הוא מתעניין');
  assert.equal(blocks[2].text, 'If they press');
});

test('answerBlocks keeps long colon lines, spoken lines and list items out of headings', () => {
  const long = `${'word '.repeat(30)}and then:`;
  assert.equal(answerBlocks(long)[0].type, 'p');
  assert.equal(answerBlocks('״מה אתם רוצים:״')[0].type, 'p');
  assert.equal(answerBlocks('- On the table:')[0].type, 'list');
});

test('answerBlocks only makes condition lines headings, not narration before speech', () => {
  const blocks = answerBlocks('אחרי רגע הוא ממלמל, יותר לעצמו:\n\nהוא מוסיף בשקט:\n\nHe adds quietly:\n\nכשהם מאיימים עליו:\n\nWhen they threaten him:');
  assert.deepEqual(blocks.map((b) => b.type), ['p', 'p', 'p', 'h', 'h']);
});

test('quickRequest sends the typed text with a preset button', () => {
  const token = { name: 'Bokken', actorName: 'Bokken the Alchemist' };
  assert.deepEqual(quickRequest({ quick: 'npc', typed: '  סלדר לובש את השרשרת ', token }), {
    quick: 'npc', question: 'סלדר לובש את השרשרת', target: 'Bokken', actorName: 'Bokken the Alchemist',
  });
  assert.deepEqual(quickRequest({ quick: 'here', typed: 'they enter the hut' }), { quick: 'here', question: 'they enter the hut' });
  assert.deepEqual(quickRequest({ quick: 'next' }), { quick: 'next', question: '' });
});

test('quickRequest needs a token for the NPC button and a known preset', () => {
  assert.deepEqual(quickRequest({ quick: 'npc', typed: 'x' }), { error: 'NoToken' });
  assert.equal(quickRequest({ quick: 'bogus', typed: 'x' }), null);
});

test('nearBottom is true at or close to the bottom, false when scrolled up', () => {
  assert.equal(nearBottom({ scrollTop: 300, scrollHeight: 400, clientHeight: 100 }), true);
  assert.equal(nearBottom({ scrollTop: 290, scrollHeight: 400, clientHeight: 100 }), true);
  assert.equal(nearBottom({ scrollTop: 100, scrollHeight: 400, clientHeight: 100 }), false);
  assert.equal(nearBottom({ scrollTop: 0, scrollHeight: 80, clientHeight: 100 }), true);
});

test('textDir follows the first strong letter', () => {
  assert.equal(textDir('(מתעטש) hello'), 'rtl');
  assert.equal(textDir('- "Fine." שלום'), 'ltr');
  assert.equal(textDir('123 ...'), 'ltr');
});

test('formatUsage shows the last ask and the session total in k tokens', () => {
  assert.equal(formatUsage({ sent: 12345, received: 420, session: 48000 }), '≈12.3k sent · 0.4k back · session ≈48k');
  assert.equal(formatUsage({ sent: 800, received: 50, session: 850 }), '≈0.8k sent · 0.1k back · session ≈0.9k');
  assert.equal(formatUsage({ sent: 0, received: 0, session: 0 }), '');
});

test('sourcesLine lists unique section titles, capped', () => {
  const s = (title) => ({ title, text: 'x' });
  assert.equal(sourcesLine([s('Scene: Hut'), s('Bokken'), s('Bokken'), s('')]), 'Scene: Hut · Bokken');
  assert.equal(sourcesLine([s('a'), s('b'), s('c'), s('d'), s('e'), s('f'), s('g'), s('h')]), 'a · b · c · d · e · f · +2');
  assert.equal(sourcesLine([{ title: 'Empty', text: '' }]), '');
  assert.equal(sourcesLine(undefined), '');
});

test('sourcesLine names the story passages instead of the story section', () => {
  const sections = [{ title: 'Scene', text: 'x' }, { title: 'Story passages', text: 'y', story: true, sources: ['Bokken', 'Oleg\'s Trading Post', 'Bokken'] }];
  assert.equal(sourcesLine(sections), 'Scene · Bokken · Oleg\'s Trading Post');
});

test('campaignVocabulary keeps priority order, unique short names, capped', () => {
  const v = campaignVocabulary([['Amiri', ' Valeros '], ['Bokken', 'Amiri'], ['', 'x'.repeat(80), 'Oleg\'s Trading Post']]);
  assert.deepEqual(v, ['Amiri', 'Valeros', 'Bokken', 'Oleg\'s Trading Post']);
  const many = campaignVocabulary([Array.from({ length: 300 }, (_, i) => `n${i}`)]);
  assert.equal(many.length, 120);
  assert.equal(many[0], 'n0');
});

test('statusKey changes when the transcriber state or who runs it changes', async () => {
  const { statusKey } = await import('./assistant-ui.js');
  const at = (stt) => statusKey({ status: { listening: false, stt }, channels: [], channel: '' });
  assert.notEqual(at({ ok: true, managed: true, process: 'loading' }), at({ ok: true, managed: true, process: 'running' }));
  assert.notEqual(at({ ok: true, managed: false, process: null }), at({ ok: true, managed: true, process: null }));
});
