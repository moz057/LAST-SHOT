import { createRequire } from 'node:module';
import { PartialMatcher } from './partialMatch.js';

export function normalizeAnswer(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/['’]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function singularForms(value) {
  if (value.endsWith('ies')) return [value.slice(0, -3) + 'y', value.slice(0, -1)];
  if (/(ches|shes|sses|xes|zes|oes)$/.test(value)) return [value.slice(0, -2), value.slice(0, -1)];
  if (value.endsWith('s') && !value.endsWith('ss')) return [value.slice(0, -1)];
  return [];
}

// Autocorrect forgives one typo in answers of 5 to 9 letters and two typos from 10 letters.
// Shorter answers are too easily another real word, so they must be typed correctly.
const TYPO_MIN_LENGTH = 5;
const TWO_TYPO_MIN_LENGTH = 10;

function typoAllowance(length) {
  if (length >= TWO_TYPO_MIN_LENGTH) return 2;
  return length >= TYPO_MIN_LENGTH ? 1 : 0;
}

// Counts the edits between two lists of characters: an added, missing or wrong character,
// or two neighbors typed in the wrong order. Returns limit + 1 as soon as it is exceeded.
function editDistance(typed, target, limit) {
  if (Math.abs(typed.length - target.length) > limit) return limit + 1;
  let twoRowsUp = null;
  let rowAbove = Array.from({ length: target.length + 1 }, (_, index) => index);
  for (let i = 1; i <= typed.length; i++) {
    const row = [i];
    let rowBest = i;
    for (let j = 1; j <= target.length; j++) {
      const cost = typed[i - 1] === target[j - 1] ? 0 : 1;
      row[j] = Math.min(rowAbove[j] + 1, row[j - 1] + 1, rowAbove[j - 1] + cost);
      if (twoRowsUp && j > 1 && typed[i - 1] === target[j - 2] && typed[i - 2] === target[j - 1]) {
        row[j] = Math.min(row[j], twoRowsUp[j - 2] + 1);
      }
      rowBest = Math.min(rowBest, row[j]);
    }
    if (rowBest > limit) return limit + 1;
    twoRowsUp = rowAbove;
    rowAbove = row;
  }
  return rowAbove[target.length];
}

// Common English words, from the SCOWL lists up to size 35 in the wordlist-english package.
// Typing one of these is a real word, not a typo, so autocorrect does not turn it into another answer.
const loadWords = createRequire(import.meta.url);
const COMMON_WORDS = new Set(['english', 'american', 'british']
  .flatMap(dialect => [10, 20, 35].flatMap(size => loadWords(`wordlist-english/${dialect}-words-${size}.json`)))
  .map(normalizeAnswer));

// True when two answers differ only by spaces or a final s, such as "bathrobe" and "bath robe".
function sameWord(a, b) {
  const bare = text => text.replaceAll(' ', '').replace(/s$/, '');
  return bare(a) === bare(b);
}

export class InvalidAnswerError extends Error {
  constructor() {
    super('That answer isn’t accepted. Try another.');
  }
}

export class Question {
  #answers = new Map();
  #choices = [];
  #spellings = [];
  #bankWords;
  #partial;

  // bankWords holds every accepted spelling in the whole bank. A word from it, typed for another
  // prompt, is a real answer and not a typo, so it is treated like a common English word.
  constructor({ id, prompt, answers }, { bankWords = new Set() } = {}) {
    this.id = id;
    this.prompt = prompt;
    for (const { answer, rarity, aliases = [] } of answers) {
      const key = normalizeAnswer(answer);
      if (!key || !Number.isInteger(rarity) || rarity < 1 || rarity > 30) {
        throw new Error(`Invalid answer or rarity in question ${id}`);
      }
      const choice = Object.freeze({ key, answer, rarity });
      this.#choices.push(choice);
      for (const form of [answer, ...aliases]) {
        const normalized = normalizeAnswer(form);
        const existing = this.#answers.get(normalized);
        if (!normalized || (existing && existing !== choice)) {
          throw new Error(`Conflicting answer alias "${form}" in question ${id}`);
        }
        this.#answers.set(normalized, choice);
      }
    }
    if (!this.#choices.length) throw new Error(`Question ${id} has no answers`);
    this.#spellings = Array.from(this.#answers, ([form, choice]) => ({ form, letters: Array.from(form), choice }));
    this.#bankWords = bankWords;
    this.#partial = new PartialMatcher(normalizeAnswer(prompt), answers.flatMap(({ answer, aliases = [] }) => (
      [answer, ...aliases].map((form, index) => ({ text: normalizeAnswer(form), choice: this.#answers.get(normalizeAnswer(answer)), canonical: index === 0 }))
    )));
    Object.freeze(this);
  }

  // Abstraction: callers can resolve an answer without knowing how aliases are indexed.
  match(value) {
    return this.resolve(value).choice;
  }

  // Tries the exact text and aliases, then plural endings, then autocorrect, then partial
  // answers such as "peanu butter" for "Peanut butter sandwich" (see partialMatch.js).
  // corrected is true only when a misspelling was changed into an accepted answer.
  resolve(value) {
    const normalized = normalizeAnswer(value);
    const direct = this.#answers.get(normalized);
    if (direct) return { choice: direct, corrected: false };
    const singulars = singularForms(normalized);
    const matches = new Set(singulars.map(form => this.#answers.get(form)).filter(Boolean));
    if (matches.size) return { choice: matches.size === 1 ? matches.values().next().value : null, corrected: false };
    const typed = [normalized, ...singulars];
    const realWord = typed.some(form => COMMON_WORDS.has(form) || this.#bankWords.has(form));
    const choice = this.#closestSpelling(typed, realWord)
      ?? this.#partial.match(normalized, { known: realWord })?.choice ?? null;
    return { choice, corrected: Boolean(choice) };
  }

  // Returns the one answer within the allowed number of typos, or null when none or several are.
  // The first letter must match, which keeps different words such as "goose" and "moose" apart.
  // A real word is only corrected when the difference is spacing or a plural s.
  #closestSpelling(forms, realWord) {
    let best = Infinity;
    let closest = new Set();
    for (const form of forms) {
      const typed = Array.from(form);
      if (typed.length < TYPO_MIN_LENGTH) continue;
      for (const { form: spelling, letters, choice } of this.#spellings) {
        if (letters[0] !== typed[0] || (realWord && !sameWord(form, spelling))) continue;
        const limit = Math.min(typoAllowance(Math.min(typed.length, letters.length)), best);
        if (!limit) continue;
        const distance = editDistance(typed, letters, limit);
        if (distance > limit) continue;
        if (distance < best) {
          best = distance;
          closest = new Set([choice]);
        } else closest.add(choice);
      }
    }
    return closest.size === 1 ? closest.values().next().value : null;
  }

  resolveSubmission(answer) {
    if (typeof answer !== 'string' || !answer.trim() || [...answer].length > 80 || /\p{Cc}/u.test(answer)) {
      throw new Error('Enter an answer between 1 and 80 characters.');
    }
    const typed = answer.trim();
    const { choice, corrected } = this.resolve(typed);
    if (!choice) throw new InvalidAnswerError();
    // A corrected answer is stored and shown as the accepted spelling, not the typo.
    return { submission: corrected ? choice.answer : typed, choice, corrected };
  }

  pickAnswer(random, submitted) {
    const choices = submitted ? this.#choices.filter(choice => !submitted.has(choice.key)) : this.#choices;
    return choices[Math.floor(random() * choices.length)]?.answer;
  }

  toPublic() {
    return { id: this.id, prompt: this.prompt };
  }
}
