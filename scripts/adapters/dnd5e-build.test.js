import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dnd5eRollables, doubleDice } from './dnd5e-build.js';

const data = {
  abilities: { str: { label: 'Strength', check: 3, save: 5 }, dex: { label: 'Dexterity', check: 2, save: 2 } },
  skills: { ath: { label: 'Athletics', total: 5 } },
  tools: { thief: { label: "Thieves' Tools", total: 4 } },
  init: 2,
  attacks: [{ id: 'sword:atk', name: 'Longsword', toHit: 5, damage: [{ formula: '1d8 + 3', type: 'slashing' }, { formula: '1d6', type: 'fire' }] }],
  saveDamage: [{ id: 'fireball', name: 'Fireball', damage: [{ formula: '8d6', type: 'fire' }] }],
  hitDice: [{ id: 'fighter', name: 'Fighter', denomination: 10, conMod: 2 }],
  spellDC: 14,
};
const byKey = (list) => Object.fromEntries(list.map((r) => [r.key, r]));
const ADV = ['advantage', 'disadvantage'];

test('ability checks, saves, skills, tools, initiative are pass-fail with advantage', () => {
  const r = byKey(dnd5eRollables(data));
  assert.deepEqual(r['check:str'], { key: 'check:str', label: 'Strength Check', group: 'Ability Check', dice: 'd20', mod: 3, rule: 'pass-fail', modes: ADV });
  assert.equal(r['save:str'].mod, 5);
  assert.equal(r['save:str'].label, 'Strength Save');
  assert.equal(r['skill:ath'].mod, 5);
  assert.equal(r['tool:thief'].group, 'Tool');
  assert.equal(r.initiative.mod, 2);
  assert.equal(r['check:str'].critOnNat, undefined);
});

test('death save', () => {
  assert.deepEqual(byKey(dnd5eRollables(data)).death, { key: 'death', label: 'Death Saving Throw', group: 'Save', dice: 'd20', mod: 0, rule: 'dnd5e-death-save', modes: ADV, dc: 10 });
});

test('attacks crit on nat 20 with doubled-dice crit damage', () => {
  const a = byKey(dnd5eRollables(data))['attack:sword:atk'];
  assert.equal(a.group, 'Attack');
  assert.equal(a.mod, 5);
  assert.equal(a.critOnNat, true);
  assert.deepEqual(a.damage, { normal: '1d8 + 3 slashing + 1d6 fire', critical: '2d8 + 3 slashing + 2d6 fire' });
});

test('save-only spell damage, hit dice, spell DC', () => {
  const r = byKey(dnd5eRollables(data));
  assert.deepEqual(r['spelldmg:fireball'], { key: 'spelldmg:fireball', label: 'Fireball Damage (fire)', group: 'Spell', dice: '8d6', mod: 0, rule: 'damage', modes: [] });
  assert.deepEqual(r['hd:fighter'], { key: 'hd:fighter', label: 'Hit Die (Fighter)', group: 'Other', dice: '1d10', mod: 2, rule: 'total', modes: [] });
  assert.equal(r.spelldc.rule, 'info');
  assert.equal(r.spelldc.mod, 14);
});

test('doubleDice doubles every die count, not modifiers', () => {
  assert.equal(doubleDice('1d8 + 3'), '2d8 + 3');
  assert.equal(doubleDice('2d6+1d4+2'), '4d6+2d4+2');
  assert.equal(doubleDice('d10'), '2d10');
});

test('empty data still gives death save', () => {
  assert.deepEqual(dnd5eRollables({}).map((r) => r.key), ['death']);
});

test('save spells become spell-save rollables (Dex save, DC, half on a success)', () => {
  const r = byKey(
    dnd5eRollables({
      saveDamage: [
        { id: 'fb', name: 'Fireball', damage: [{ formula: '8d6', type: 'Fire' }], save: { stat: 'dex', dc: 15, onSave: 'half' } },
        { id: 'hp', name: 'Hold Person', damage: [], save: { stat: 'wis', dc: 15, onSave: 'none' } },
      ],
    }),
  );
  assert.deepEqual(r['spellsave:fb'], {
    key: 'spellsave:fb',
    label: 'Fireball (Dex save, DC 15)',
    group: 'Spell',
    dice: '',
    mod: 0,
    rule: 'spell-save',
    modes: [],
    save: { stat: 'dex', dc: 15, onSave: 'half' },
    damage: { normal: '8d6 Fire' },
  });
  assert.equal(r['spelldmg:fb'], undefined);
  assert.equal(r['spellsave:hp'].label, 'Hold Person (Wis save, DC 15)');
  assert.equal(r['spellsave:hp'].damage, undefined);
});

test('5e target: AC and its rolls', async () => {
  const { dnd5eTarget } = await import('./dnd5e-build.js');
  assert.deepEqual(dnd5eTarget({ tokenId: 't', sceneId: 's', name: 'Goblin', ac: 15 }), { tokenId: 't', sceneId: 's', name: 'Goblin', img: null, ac: 15, offGuard: false, weaknesses: [], statuses: [] });
  assert.deepEqual(dnd5eTarget({ tokenId: 't', name: 'Goblin', ac: 15, statuses: ['prone'] }).statuses, ['prone']);
  assert.equal(dnd5eTarget({ tokenId: 't', name: 'x', ac: undefined }), null);
});

test('the advantage dnd5e worked out becomes defaultMode; a skill also takes its ability check mode', () => {
  const r = byKey(
    dnd5eRollables({
      abilities: { str: { label: 'Strength', check: 3, save: 5, checkMode: -1, saveMode: 0 }, dex: { label: 'Dexterity', check: 2, save: 2, checkMode: 0, saveMode: 1 } },
      skills: { ath: { label: 'Athletics', total: 5, mode: 0, ability: 'str' }, acr: { label: 'Acrobatics', total: 2, mode: 1, ability: 'str' }, ste: { label: 'Stealth', total: 2, mode: 1, ability: 'dex' } },
      init: 2,
      initMode: 1,
    }),
  );
  assert.equal(r['check:str'].defaultMode, 'disadvantage');
  assert.equal(r['save:str'].defaultMode, undefined);
  assert.equal(r['save:dex'].defaultMode, 'advantage');
  assert.equal(r['skill:ath'].defaultMode, 'disadvantage');
  assert.equal(r['skill:acr'].defaultMode, undefined); // advantage and disadvantage cancel
  assert.equal(r['skill:ste'].defaultMode, 'advantage');
  assert.equal(r.initiative.defaultMode, 'advantage');
});

test('attacks say whether they are melee or ranged', () => {
  const r = byKey(dnd5eRollables({ attacks: [{ id: 'bow', name: 'Longbow', toHit: 5, damage: [], range: 'ranged' }, { id: 'sw', name: 'Sword', toHit: 5, damage: [] }] }));
  assert.equal(r['attack:bow'].range, 'ranged');
  assert.equal(r['attack:sw'].range, 'melee');
});

test('grapple and shove (2024 rules): one creature saves with Str or Dex against 8 + Str + proficiency', () => {
  const r = byKey(dnd5eRollables({ grappleDC: 13 }));
  assert.deepEqual(r.grapple, {
    key: 'grapple',
    label: 'Grapple (DC 13)',
    group: 'Action',
    dice: '',
    mod: 0,
    rule: 'spell-save',
    modes: [],
    single: true,
    save: { stat: 'str', stats: ['str', 'dex'], dc: 13 },
    outcomes: { 1: { conditions: [{ slug: 'grappled' }] } },
  });
  assert.deepEqual(r['shove:prone'].outcomes, { 1: { conditions: [{ slug: 'prone' }] } });
  assert.equal(r['shove:prone'].label, 'Shove: Prone (DC 13)');
  assert.equal(r['shove:push'].label, 'Shove: Push 5 ft (DC 13)');
  assert.deepEqual(r['shove:push'].outcomes, { 1: { text: 'Pushed 5 feet away' } });
  assert.equal(byKey(dnd5eRollables({})).grapple, undefined);
});

test('concentration save: its own bonus and advantage (War Caster)', () => {
  const r = byKey(dnd5eRollables({ concentration: { save: 6, mode: 1 } }));
  assert.deepEqual(r.concentration, { key: 'concentration', label: 'Concentration Save', group: 'Save', dice: 'd20', mod: 6, rule: 'pass-fail', modes: ADV, defaultMode: 'advantage' });
});
