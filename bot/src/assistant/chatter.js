// Out-of-game table talk (dice, turns, sheets, snacks) left out of session summaries.
// Works sentence by sentence and errs on the side of keeping text: a sentence goes only
// when it is plainly mechanics or table chatter. Opinions ("I don't trust him") stay,
// since they can be roleplay; the summary prompt deals with those.

const NOT_LETTER_BEFORE = '(?<!\\p{L})';
const NOT_LETTER_AFTER = '(?!\\p{L})';
const word = (alternatives) => new RegExp(`${NOT_LETTER_BEFORE}(?:${alternatives})${NOT_LETTER_AFTER}`, 'iu');

const CHATTER = [
  // Dice
  /קובי{1,2}ה|קוביות|יצא לי|הטלתי|גלגלתי/u,
  word('dice|d\\d{1,3}|nat(?:ural)?\\s*(?:1|20)'),
  /\b(?:I|you|he|she|we|they)\s+rolled\b|\broll(?:ed)?\s+(?:a\s+)?(?:\d|nat)/i,
  // Hits, armour, hit points
  /זה פוגע|זה נכנס|דרגת שריון|נקודות חיים|נק["״]ח/u,
  /\bdoes (?:that|it) hit\b|\bhit points\b/i,
  new RegExp(`${NOT_LETTER_BEFORE}(?:AC|HP)${NOT_LETTER_AFTER}`, 'u'), // case-sensitive on purpose
  // Turns and actions ("בתור" alone also means "as", so only turn phrases count)
  /מי בתור|בתור עכשיו|התור של|עוד פעולה|פעולה אחת|יוזמה/u,
  word('תורי|תורך|תורו|תורה'),
  /\bwhose turn\b|\b(?:my|your|his|her|their) turn\b|\binitiative\b|\bbonus action\b/i,
  // Character sheet and tokens on the map
  /גיליון|אסימון|טוקן/u,
  /\bcharacter sheet\b|\bsheet\b|\btoken\b/i,
  // Snack and drink offers (in-game coffee or beer, without an offer, stays)
  /(?:רוצה|רוצים|להזמין|מזמינים)[^.!?]*(?:קפה|פיצה|בירה|שתייה|נשנוש)/u,
  /\b(?:want|wants|order)\b[^.!?]*\b(?:coffee|pizza|beer|snacks?|drinks?)\b/i,
];

const ACKS = new Set([
  'אוקיי', 'אוקי', 'רגע', 'כן', 'לא', 'יאללה', 'סבבה', 'טוב', 'נו', 'אממ', 'אהה',
  'okay', 'ok', 'wait', 'yeah', 'yes', 'no', 'hmm', 'uh', 'um', 'right', 'cool',
]);

const NUMBERS = new Set([
  'אפס', 'אחת', 'אחד', 'שתיים', 'שניים', 'שלוש', 'שלושה', 'ארבע', 'ארבעה', 'חמש', 'חמישה', 'שש', 'שישה',
  'שבע', 'שבעה', 'שמונה', 'תשע', 'תשעה', 'עשר', 'עשרה', 'עשרים', 'שלושים', 'ארבעים', 'חמישים', 'ו',
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty',
]);

const tokens = (sentence) => sentence.toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').split(/\s+/).filter(Boolean);

function isChatter(sentence) {
  const words = tokens(sentence);
  if (!words.length) return true;
  if (words.every((w) => ACKS.has(w))) return true;
  if (words.every((w) => /^\d+$/.test(w) || NUMBERS.has(w))) return true;
  return CHATTER.some((re) => re.test(sentence));
}

/** The text without its chatter sentences; '' when nothing else is left. */
export function stripChatter(text) {
  const sentences = String(text ?? '').trim().split(/(?<=[.!?…])\s+/);
  return sentences.filter((s) => s.trim() && !isChatter(s)).join(' ').trim();
}
