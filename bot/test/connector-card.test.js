import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CARD, CARD_URI, partsOf } from '../src/connector-card.js';
import { sceneTexts } from '../../scripts/lib/assistant-ui.js';

const ANSWERS = [
  '> Dana opens the door.\n>\n> **Uri, what do you do?**\n\n---\n\n**For you only:**\n- DC 20',
  'דנה פותחת את הדלת.\n\n״מי שם?״\n\n---\n\nאורי, מה עושים?\n\n---\n\n**בשבילך בלבד:**\n- **DC 20.** בלי גלגול',
  '> One\n>\n> Two\n\nA note.\n\n> Three',
  'Got it.\n\n**For you:**\n- note',
  'Plan:\n- one\n- two\n\nMore.\n\n**For you:**\n- note',
  'Meet.\n\n> [[גריגורי|Grigori]] waves at [[Oleg]].\r\n> He sits.',
  'Just a note.',
  '',
];

const scenesOf = (text) => partsOf(text).filter((p) => p.scene).map((p) => p.text);

test('the card finds the same scenes as the window in Foundry', () => {
  assert.deepEqual(scenesOf(ANSWERS[1]), ['דנה פותחת את הדלת.\n\n״מי שם?״\n\nאורי, מה עושים?']);
  for (const text of ANSWERS) assert.deepEqual(scenesOf(text), sceneTexts(text), text);
  assert.deepEqual(scenesOf(undefined), []);
});

test('the card shows the whole answer in order, with the notes apart from the scene', () => {
  assert.deepEqual(partsOf(ANSWERS[0]), [{ scene: true, text: 'Dana opens the door.\n\n**Uri, what do you do?**' }, { scene: false, text: '**For you only:**\n- DC 20' }]);
  assert.deepEqual(partsOf(ANSWERS[2]).map((p) => p.text), ['One\n\nTwo', 'A note.', 'Three']);
  assert.deepEqual(partsOf(ANSWERS[4]), [{ scene: false, text: ANSWERS[4] }]);
  assert.deepEqual(partsOf(''), []);
});

test('the card works alone: its script runs, and it loads nothing from elsewhere', () => {
  const script = /<script>([\s\S]*)<\/script>/.exec(CARD)[1];
  assert.doesNotThrow(() => new Function(script));
  assert.ok(script.includes('function partsOf'));
  assert.doesNotMatch(CARD, /https?:\/\/|innerHTML|\bsrc=/);
  assert.match(CARD_URI, /^ui:\/\/squire\//);
});
