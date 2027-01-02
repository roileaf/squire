import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheetText } from './actor-sheet.js';

const actor = {
  system: {
    attributes: { hp: { value: 12, max: 40, temp: 5 } },
    details: { level: { value: 5 }, languages: { value: ['common', 'elven'] } },
  },
  items: [
    { type: 'class', name: 'Ranger' },
    { type: 'ancestry', name: 'Elf' },
    { type: 'condition', name: 'Frightened', system: { value: { value: 2 } } },
    { type: 'weapon', name: 'Longbow', system: { quantity: 1 } },
    { type: 'consumable', name: 'Healing Potion', system: { quantity: 3 } },
    { type: 'spell', name: 'Heal', system: { level: { value: 2 } } },
    { type: 'feat', name: 'Hunted Shot' },
    { type: 'action', name: 'Hunt Prey' },
    { type: 'lore', name: 'Forest Lore' },
  ],
};

test('a character in a few lines: health, conditions, gear, spells and feats', () => {
  assert.equal(sheetText(actor), [
    'Level 5, Elf, Ranger',
    'HP 12/40, 5 temporary',
    'Conditions: Frightened 2',
    'Languages: common, elven',
    'Gear: Longbow, Healing Potion x3',
    'Spells: Heal (2)',
    'Feats and features: Hunted Shot, Hunt Prey',
  ].join('\n'));
});

test('other systems and bare characters: what is there, without errors', () => {
  assert.equal(sheetText({ system: { attributes: { hp: { value: 7, max: 9 } }, details: { level: 3 } }, items: [{ type: 'equipment', name: 'Rope' }, { type: 'spell', name: 'Light', system: { level: 0 } }] }), 'Level 3\nHP 7/9\nGear: Rope\nSpells: Light (0)');
  assert.equal(sheetText({}), '');
  assert.equal(sheetText(null), '');
  assert.ok(sheetText({ items: Array.from({ length: 900 }, (_, i) => ({ type: 'feat', name: `Feat number ${i}` })) }).length <= 6000);
});
