// Partial answer matching: lets a player type a shorter or slightly misspelled
// form of an answer, for example "peanu butter" for "Peanut butter sandwich"
// when the prompt is "Name a type of sandwich.".
//
// Rules, in order of preference (the first tier with any candidate decides):
//   0. exact: the typed words equal an answer once the prompt's category word
//      ("sandwich", "fruit", ...) is dropped from both sides.
//   1. typo: the same words, each allowing a small spelling slip.
//   2. partial: the typed words are the leading words of an answer's canonical
//      name (not its aliases), with small slips allowed, and cover at least
//      half of that name's letters.
// A tier that fits more than one different answer is ambiguous and matches
// nothing, so a vague partial never picks an answer at random.

const PROMPT_FILLER = new Set([
  'name', 'a', 'an', 'the', 'type', 'types', 'kind', 'kinds', 'of', 'or', 'and', 'something',
  'someone', 'thing', 'things', 'you', 'people', 'might', 'could', 'would', 'find', 'found',
  'in', 'on', 'at', 'to', 'for', 'with', 'from', 'that', 'can', 'used', 'use', 'make', 'piece',
  'part', 'other', 'anywhere', 'world', 'some', 'where', 'by', 'is', 'are', 'its', 'your',
]);

const MIN_PARTIAL_LETTERS = 4;
const MIN_PARTIAL_COVERAGE = 0.5;

// Damerau (optimal string alignment) edit distance.
export function editDistance(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d = Array.from({ length: rows }, (_, i) => {
    const row = new Array(cols).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j < cols; j++) d[0][j] = j;
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

function allowedSlips(word) {
  const letters = [...word].length;
  if (letters >= 10) return 2;
  if (letters >= 5) return 1;
  return 0;
}

// True when a typed word is the target word, or a small slip of it.
export function wordsMatch(typed, target) {
  if (typed === target) return true;
  if (typed[0] !== target[0] || /\d/u.test(typed + target)) return false;
  return editDistance(typed, target) <= allowedSlips(target);
}

function pluralForms(word) {
  if (word.endsWith('y') && !/[aeiou]y$/u.test(word)) return [word.slice(0, -1) + 'ies', word + 's'];
  if (/(ch|sh|ss|x|z)$/u.test(word)) return [word + 'es'];
  return [word + 's'];
}

// The category words a prompt implies, e.g. "Name a type of sandwich." gives
// sandwich and sandwiches. A prompt word only counts when at least two answers
// use it as one of their words, which shows it works as a category suffix
// there ("Ham sandwich", "Club sandwich"). Text must already be normalized.
export function impliedWords(normalizedPrompt, normalizedForms = []) {
  const words = new Set();
  for (const word of normalizedPrompt.split(' ')) {
    if (!word || PROMPT_FILLER.has(word) || [...word].length < 3) continue;
    const variants = [word, ...pluralForms(word)];
    const users = normalizedForms.filter(({ text, choice }) => (
      text.split(' ').length > 1 && text.split(' ').some(part => variants.includes(part)) && choice
    ));
    if (new Set(users.map(({ choice }) => choice)).size < 2) continue;
    for (const variant of variants) words.add(variant);
  }
  return words;
}

function stripImplied(words, implied) {
  const kept = words.filter(word => ![...implied].some(category => wordsMatch(word, category)));
  return kept.length ? kept : words;
}

const letterCount = words => words.reduce((sum, word) => sum + [...word].length, 0);

export class PartialMatcher {
  #implied;
  #forms = [];

  // forms: [{ text, choice, canonical }] with text already normalized.
  constructor(normalizedPrompt, forms) {
    this.#implied = impliedWords(normalizedPrompt, forms);
    for (const { text, choice, canonical } of forms) {
      const words = stripImplied(text.split(' ').filter(Boolean), this.#implied);
      if (words.length) this.#forms.push({ words, choice, canonical });
    }
  }

  // Returns { choice, tier } or null. tier is 'exact', 'typo' or 'partial'.
  // When known is true (the typed text is a real answer to some other prompt),
  // only the exact tier may match, so a real answer elsewhere is never bent
  // into a different answer here.
  match(normalizedInput, { known = false } = {}) {
    const typed = stripImplied(normalizedInput.split(' ').filter(Boolean), this.#implied);
    if (!typed.length) return null;
    const tiers = { exact: new Set(), typo: new Set(), partial: new Set() };
    for (const { words, choice, canonical } of this.#forms) {
      if (typed.length === words.length) {
        if (typed.every((word, i) => word === words[i])) tiers.exact.add(choice);
        else if (typed.every((word, i) => wordsMatch(word, words[i]))) tiers.typo.add(choice);
      } else if (canonical && typed.length < words.length
        && typed.every((word, i) => wordsMatch(word, words[i]))
        && letterCount(typed) >= MIN_PARTIAL_LETTERS
        && letterCount(words.slice(0, typed.length)) / letterCount(words) >= MIN_PARTIAL_COVERAGE) {
        tiers.partial.add(choice);
      }
    }
    for (const tier of known ? ['exact'] : ['exact', 'typo', 'partial']) {
      const found = tiers[tier];
      if (found.size === 1) return { choice: found.values().next().value, tier };
      if (found.size > 1) return null;
    }
    return null;
  }
}
