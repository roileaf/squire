import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skillActionRollables, skillAction, defenseKey } from '../src/skill-actions.js';

const skill = (slug, label, mod) => ({ key: `skill:${slug}`, label, group: 'Skill', dice: 'd20', mod, rule: 'pf2e-degrees', modes: [] });
const pc = [skill('deception', 'Deception', 9), skill('thievery', 'Thievery', 8), skill('athletics', 'Athletics', 10), skill('acrobatics', 'Acrobatics', 6), skill('diplomacy', 'Diplomacy', 7)];

test('new skill actions: Create a Diversion, Steal, Escape (both skills), Make an Impression', () => {
  const keys = skillActionRollables(pc).map((r) => r.key);
  for (const k of ['action:create-a-diversion', 'action:steal', 'action:escape-athletics', 'action:escape-acrobatics', 'action:make-an-impression']) assert.ok(keys.includes(k), k);
  const escape = skillActionRollables(pc).find((r) => r.key === 'action:escape-acrobatics');
  assert.equal(escape.label, 'Escape (Acrobatics)');
  assert.deepEqual(escape.variants, [{ label: 'MAP 2', mod: 1 }, { label: 'MAP 3', mod: -4 }]);
  assert.equal(skillActionRollables(pc).find((r) => r.key === 'action:steal').variants, undefined);
});

test('Bon Mot needs the feat', () => {
  assert.ok(!skillActionRollables(pc).some((r) => r.key === 'action:bon-mot'));
  assert.ok(!skillActionRollables(pc, { feats: [] }).some((r) => r.key === 'action:bon-mot'));
  const bon = skillActionRollables(pc, { feats: ['bon-mot'] }).find((r) => r.key === 'action:bon-mot');
  assert.equal(bon.label, 'Bon Mot (Diplomacy)');
  assert.equal(bon.mod, 7);
});

test('what each new action is rolled against', () => {
  assert.equal(defenseKey(skillAction('create-a-diversion')), 'perception');
  assert.equal(defenseKey(skillAction('steal')), 'perception');
  assert.equal(defenseKey(skillAction('escape-athletics')), 'skill:athletics');
  assert.equal(defenseKey(skillAction('escape-acrobatics')), 'skill:athletics');
  assert.equal(defenseKey(skillAction('make-an-impression')), 'save:will');
  assert.equal(defenseKey(skillAction('bon-mot')), 'save:will');
  assert.equal(defenseKey(skillAction('trip')), 'save:reflex');
});

test('new actions have four outcomes, and Bon Mot conditions are text only', () => {
  for (const slug of ['create-a-diversion', 'steal', 'escape-athletics', 'escape-acrobatics', 'make-an-impression', 'bon-mot']) {
    assert.equal(skillAction(slug).effects.length, 4, slug);
  }
  assert.match(skillAction('bon-mot').effects[3].text, /−3/);
  assert.match(skillAction('make-an-impression').effects[0].text, /worsens/);
});

test('Sense Motive comes from Perception, against the Deception DC, and is secret', () => {
  const withPerception = [...pc, { key: 'perception', label: 'Perception', group: 'Perception', dice: 'd20', mod: 11, rule: 'pf2e-degrees', modes: [] }];
  const sense = skillActionRollables(withPerception).find((r) => r.key === 'action:sense-motive');
  assert.equal(sense.label, 'Sense Motive (Perception)');
  assert.equal(sense.mod, 11);
  assert.equal(sense.variants, undefined);
  assert.ok(!skillActionRollables(pc).some((r) => r.key === 'action:sense-motive'));
  assert.equal(defenseKey(skillAction('sense-motive')), 'skill:deception');
  assert.equal(skillAction('sense-motive').secret, true);
  assert.equal(skillAction('sense-motive').effects.length, 4);
  assert.match(skillAction('sense-motive').effects[3].text, /intentions/);
});

test('Lie is Deception against the Perception DC, and is secret', () => {
  const lie = skillActionRollables(pc).find((r) => r.key === 'action:lie');
  assert.equal(lie.label, 'Lie (Deception)');
  assert.equal(lie.mod, 9);
  assert.equal(defenseKey(skillAction('lie')), 'perception');
  assert.equal(skillAction('lie').secret, true);
  assert.equal(skillAction('lie').effects.length, 4);
  assert.match(skillAction('lie').effects[1].text, /\+4/);
});
