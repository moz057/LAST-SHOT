import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { normalizeAnswer, Question } from '../src/classes/Question.js';
import { QuestionManager } from '../src/classes/QuestionManager.js';
import { editDistance, impliedWords, PartialMatcher, wordsMatch } from '../src/classes/partialMatch.js';

const database = JSON.parse(readFileSync(new URL('../src/data/questions.json', import.meta.url)));
const sandwiches = new Question(database.find(question => question.id === 'sandwiches'));

function matcher(prompt, answers) {
  const forms = answers.flatMap(({ answer, aliases = [] }) => [answer, ...aliases]
    .map((form, index) => ({ text: normalizeAnswer(form), choice: answer, canonical: index === 0 })));
  return new PartialMatcher(normalizeAnswer(prompt), forms);
}

test('edit distance counts swaps as one slip and word slips scale with length', () => {
  assert.equal(editDistance('sandwhich', 'sandwich'), 1);
  assert.equal(editDistance('peanu', 'peanut'), 1);
  assert.equal(editDistance('teh', 'the'), 1);
  assert.ok(wordsMatch('peanu', 'peanut'));
  assert.ok(!wordsMatch('hm', 'ham'), 'short words must be exact');
  assert.ok(!wordsMatch('beanut', 'peanut'), 'the first letter must match');
  assert.ok(wordsMatch('chiken', 'chicken'));
  assert.ok(!wordsMatch('chkn', 'chicken'));
});

test('a prompt word is implied only when several answers end in it', () => {
  const forms = ['Ham sandwich', 'Club sandwich', 'Hamburger'].map(text => ({ text: normalizeAnswer(text), choice: text }));
  assert.deepEqual([...impliedWords('name a type of sandwich', forms)], ['sandwich', 'sandwiches']);
  assert.deepEqual([...impliedWords('name a type of sandwich', forms.slice(1))], []);
});

test('the sandwich prompt accepts peanu butter as Peanut butter sandwich', () => {
  for (const typed of ['peanu butter', 'Peanut Butter', 'peanut butter sandwhich', 'PEANUT BUTER SANDWICHES']) {
    assert.equal(sandwiches.match(typed)?.answer, 'Peanut butter sandwich', typed);
  }
  assert.equal(sandwiches.match('peanut butter and jelly')?.answer, 'Peanut butter and jelly');
  assert.equal(sandwiches.match('ham')?.answer, 'Ham sandwich');
  assert.equal(sandwiches.match('turky')?.answer, 'Turkey sandwich');
  assert.equal(sandwiches.match('chicken')?.answer, 'Chicken sandwich');
  assert.equal(sandwiches.match('fried chicken')?.answer, 'Fried chicken sandwich');
  assert.equal(sandwiches.match('pimiento')?.answer, 'Pimiento cheese sandwich');
});

test('resolveSubmission reports the canonical answer for a partial match', () => {
  const resolved = sandwiches.resolveSubmission('peanu butter');
  assert.equal(resolved.choice.answer, 'Peanut butter sandwich');
  assert.equal(resolved.submission, 'Peanut butter sandwich');
  assert.equal(resolved.corrected, true);
  assert.deepEqual(sandwiches.resolve('Ham sandwich'), { choice: sandwiches.match('ham'), corrected: false });
});

test('partial matches never guess between different answers', () => {
  const question = matcher('Name a type of sandwich.', [
    { answer: 'Chicken salad sandwich' }, { answer: 'Chicken parm sandwich' }, { answer: 'Club sandwich' },
  ]);
  assert.equal(question.match('chicken'), null, 'fits two answers');
  assert.equal(question.match('chicken salad')?.choice, 'Chicken salad sandwich');
  assert.equal(question.match('chicken salad sandwich')?.choice, 'Chicken salad sandwich');
});

test('partial matches need enough of the answer and leading words only', () => {
  const question = matcher('Name a type of sandwich.', [
    { answer: 'Philly cheesesteak sandwich' }, { answer: 'Grilled cheese sandwich' }, { answer: 'Club sandwich' },
  ]);
  assert.equal(question.match('philly'), null, 'covers under half the name');
  assert.equal(question.match('cheese'), null, 'not the leading word');
  assert.equal(question.match('sandwich'), null, 'the category word alone is not an answer');
  assert.equal(question.match('grilled')?.tier, 'partial');
  assert.equal(question.match('gril'), null, 'a cut-off word is not a partial');
});

test('partial matches use canonical names, not aliases', () => {
  const question = matcher('Name a type of sandwich.', [
    { answer: 'Elvis sandwich', aliases: ['peanut butter and banana'] }, { answer: 'Club sandwich' },
  ]);
  assert.equal(question.match('peanut butter'), null);
  assert.equal(question.match('peanut butter and banana')?.choice, 'Elvis sandwich');
});

test('an answer known from another prompt is only matched exactly', () => {
  const question = matcher('Name a type of sandwich.', [
    { answer: 'Chicken salad sandwich' }, { answer: 'Peanut butter sandwich' }, { answer: 'Club sandwich' },
  ]);
  assert.equal(question.match('chicken', { known: true }), null);
  assert.equal(question.match('chicken')?.choice, 'Chicken salad sandwich');
  assert.equal(question.match('peanut butter', { known: true })?.choice, 'Peanut butter sandwich');
});

test('other prompts imply their own category words', () => {
  const fruit = new Question(database.find(question => question.id === 'fruit'));
  assert.equal(fruit.match('dragon')?.answer, 'Dragon fruit');
  assert.equal(fruit.match('pasion')?.answer, 'Passion fruit');
  assert.equal(fruit.match('fruit'), null);
});

test('in the real bank, a common word is not partial-matched into a longer answer', () => {
  const manager = new QuestionManager(database, () => 0.5);
  const questions = new Map(Array.from(database, () => manager.next()).map(question => [question.id, question]));
  const bankSandwiches = questions.get('sandwiches');
  assert.equal(bankSandwiches.match('grilled'), null, 'a real English word');
  assert.equal(bankSandwiches.match('peanut butter')?.answer, 'Peanut butter sandwich', 'an exact match once the category word is dropped');
  assert.equal(bankSandwiches.match('peanu butter')?.answer, 'Peanut butter sandwich');
  assert.equal(bankSandwiches.match('chicken')?.answer, 'Chicken sandwich');
  assert.equal(questions.get('fruit').match('dragon')?.answer, 'Dragon fruit');
});
