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

export class InvalidAnswerError extends Error {
  constructor() {
    super('That answer isn’t accepted. Try another.');
  }
}

export class Question {
  #answers = new Map();
  #choices = [];

  constructor({ id, prompt, answers }) {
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
    Object.freeze(this);
  }

  // Abstraction: callers can resolve an answer without knowing how aliases are indexed.
  match(value) {
    const normalized = normalizeAnswer(value);
    const direct = this.#answers.get(normalized);
    if (direct) return direct;
    const matches = new Set(singularForms(normalized).map(form => this.#answers.get(form)).filter(Boolean));
    return matches.size === 1 ? matches.values().next().value : null;
  }

  resolveSubmission(answer) {
    if (typeof answer !== 'string' || !answer.trim() || [...answer].length > 80 || /\p{Cc}/u.test(answer)) {
      throw new Error('Enter an answer between 1 and 80 characters.');
    }
    const submission = answer.trim();
    const choice = this.match(submission);
    if (!choice) throw new InvalidAnswerError();
    return { submission, choice };
  }

  pickAnswer(random, submitted) {
    const choices = submitted ? this.#choices.filter(choice => !submitted.has(choice.key)) : this.#choices;
    return choices[Math.floor(random() * choices.length)]?.answer;
  }

  toPublic() {
    return { id: this.id, prompt: this.prompt };
  }
}
