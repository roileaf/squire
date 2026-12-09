import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripChatter } from '../src/assistant/chatter.js';

test('dice, hit and number-only sentences are chatter', () => {
  assert.equal(stripChatter('כמה יצא בקובייה? שמונה עשרה, זה פוגע?'), '');
  assert.equal(stripChatter('I rolled a nat 20! Does that hit?'), '');
  assert.equal(stripChatter('18.'), '');
  assert.equal(stripChatter('שבע עשרה'), '');
});

test('turns, actions, hit points and the sheet are chatter', () => {
  assert.equal(stripChatter('רגע, מי בתור עכשיו? יש לי עוד פעולה אחת.'), '');
  assert.equal(stripChatter('כמה נקודות חיים נשארו לך? אני בודק את הגיליון שלי רגע.'), '');
  assert.equal(stripChatter("Whose turn is it? I'll use my bonus action. What's its AC?"), '');
  assert.equal(stripChatter('אוקיי, אני מזיז את האסימון קדימה.'), '');
});

test('snack offers and bare acknowledgements are chatter', () => {
  assert.equal(stripChatter('מישהו רוצה עוד קפה?'), '');
  assert.equal(stripChatter('Anyone want pizza?'), '');
  assert.equal(stripChatter('אוקיי.'), '');
  assert.equal(stripChatter('Okay! Wait.'), '');
});

test('story sentences stay, and only the chatter around them goes', () => {
  assert.equal(stripChatter('בוקן מבקש פרחים כחולים מהביצה בתמורה לשיקויי ריפוי.'), 'בוקן מבקש פרחים כחולים מהביצה בתמורה לשיקויי ריפוי.');
  assert.equal(stripChatter('יצא לי שמונה עשרה. הוא נופל לתוך הנהר!'), 'הוא נופל לתוך הנהר!');
  assert.equal(stripChatter('Wait. The innkeeper says the stag lord took three wagons.'), 'The innkeeper says the stag lord took three wagons.');
});

test('in-game words that look like chatter are kept', () => {
  // "בתור" also means "as"; a guide is not a turn.
  assert.equal(stripChatter('ניקח את קסטן בתור מדריך.'), 'ניקח את קסטן בתור מדריך.');
  // A story number is not a dice result.
  assert.equal(stripChatter('יש במבצר עשרים שודדים.'), 'יש במבצר עשרים שודדים.');
  // Opinions can be roleplay; the prompt handles them.
  assert.equal(stripChatter('אני לא סומך עליו בכלל.'), 'אני לא סומך עליו בכלל.');
  // The tavern's coffee is not a snack offer.
  assert.equal(stripChatter('The barkeep pours them coffee and whispers about the fort.'), 'The barkeep pours them coffee and whispers about the fort.');
});

test('empty and odd input is safe', () => {
  assert.equal(stripChatter(''), '');
  assert.equal(stripChatter(undefined), '');
  assert.equal(stripChatter('   '), '');
  assert.equal(stripChatter('a'), 'a');
});
