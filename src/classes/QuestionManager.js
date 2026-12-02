import { Question } from './Question.js';

export class QuestionManager {
  #questions;
  #random;
  #deck = [];
  #previous;

  constructor(data, random = Math.random) {
    this.#questions = data.map(question => question instanceof Question ? question : new Question(question));
    if (!this.#questions.length) throw new Error('At least one question is required.');
    if (new Set(this.#questions.map(question => question.id)).size !== this.#questions.length) {
      throw new Error('Question IDs must be unique.');
    }
    this.#random = random;
  }

  next() {
    if (!this.#deck.length) {
      this.#deck = [...this.#questions];
      for (let index = this.#deck.length - 1; index > 0; index--) {
        const other = Math.floor(this.#random() * (index + 1));
        [this.#deck[index], this.#deck[other]] = [this.#deck[other], this.#deck[index]];
      }
      const last = this.#deck.length - 1;
      if (last > 0 && this.#deck[last] === this.#previous) {
        [this.#deck[last], this.#deck[0]] = [this.#deck[0], this.#deck[last]];
      }
    }
    this.#previous = this.#deck.pop();
    return this.#previous;
  }
}
