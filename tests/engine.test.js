import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Action } from '../src/actions/Action.js';
import { Game } from '../src/classes/Game.js';
import { Player } from '../src/classes/Player.js';
import { InvalidAnswerError, normalizeAnswer, Question } from '../src/classes/Question.js';
import { QuestionManager } from '../src/classes/QuestionManager.js';
import { RoundResolver } from '../src/classes/RoundResolver.js';
import { ScoreCalculator } from '../src/classes/ScoreCalculator.js';
import { FINAL_STANDOFF, SPECIAL_EVENTS, STANDARD_ROUND, eventForRound, finalStandoff } from '../src/events/RoundEvent.js';

const database = JSON.parse(readFileSync(new URL('../src/data/questions.json', import.meta.url)));
const fruit = new Question(database.find(question => question.id === 'fruit'));
const scorer = new ScoreCalculator();
const resolver = new RoundResolver();

function player(id, seat, power, damage = 0) {
  const cowboy = new Player({ id, name: id, avatar: 'bandit', seat });
  cowboy.setPower(power);
  cowboy.takeDamage(damage);
  return cowboy;
}

async function waitForPhase(game, phase) {
  const deadline = Date.now() + 1_000;
  while (game.phase !== phase && Date.now() < deadline) await delay(10);
  assert.equal(game.phase, phase);
}

test('normalizes spacing, accents, and punctuation, and resolves plural and explicit aliases', () => {
  assert.equal(normalizeAnswer('   Crème—Brûlée!!  '), 'creme brulee');
  const question = new Question({
    id: 'instruments', prompt: 'Name a musical instrument.',
    answers: [{ answer: 'Trumpet', rarity: 9, aliases: ['trumpit'] },
      { answer: 'Double bass', rarity: 19, aliases: ['upright bass'] }],
  });
  assert.equal(question.match(' TRUMPETS ').answer, 'Trumpet');
  assert.equal(question.match('Trumpit').answer, 'Trumpet');
  assert.equal(question.match('upright-bass').answer, 'Double bass');
  assert.equal(question.match('a thing with strings'), null);
});

test('autocorrects a close misspelling only when it is long enough and points to one answer', () => {
  const question = new Question({
    id: 'mixed', prompt: 'Name something.',
    answers: ['Mango', 'Moose', 'Mouse', 'Pear', 'Austria', 'Philippines']
      .map(answer => ({ answer, rarity: 10, aliases: [] })),
  });
  const corrected = text => {
    const { choice, corrected: changed } = question.resolve(text);
    return changed ? choice.answer : choice;
  };
  assert.equal(corrected('Mangoo'), 'Mango');
  assert.equal(corrected('mnago'), 'Mango');
  assert.equal(corrected('Mangoos'), 'Mango');
  assert.equal(corrected('Phillipines'), 'Philippines');
  assert.equal(corrected('Australia'), null, 'two typos are too many for a seven-letter answer');
  assert.equal(corrected('Peer'), null, 'answers under five letters must be spelled correctly');
  assert.equal(corrected('Goose'), null, 'a different first letter is a different word');
  assert.equal(corrected('Mosse'), null, 'Moose and Mouse are equally close');
  assert.deepEqual(question.resolve('Mango'), { choice: question.match('Mango'), corrected: false });

  const typo = question.resolveSubmission('  mangoo ');
  assert.deepEqual([typo.submission, typo.choice.answer, typo.corrected], ['Mango', 'Mango', true]);
  const plural = question.resolveSubmission('Mangoes');
  assert.deepEqual([plural.submission, plural.choice.answer, plural.corrected], ['Mangoes', 'Mango', false]);
  assert.throws(() => question.resolveSubmission('Goose'), InvalidAnswerError);

  assert.equal(fruit.resolve('Rambuton').choice.answer, 'Rambutan');
  assert.equal(fruit.resolve('Durain').choice.answer, 'Durian');
  const europe = new Question(database.find(entry => entry.id === 'europe'));
  assert.equal(europe.match('Australia'), null);
  assert.equal(europe.resolve('Portugual').choice.answer, 'Portugal');
});

test('autocorrect does not turn a real word into a different answer', () => {
  const question = new Question({
    id: 'mixed', prompt: 'Name something.',
    answers: ['Mango', 'Hiking boots'].map(answer => ({ answer, rarity: 10, aliases: [] })),
  }, { bankWords: new Set(['mangu', 'hiking boot']) });
  assert.equal(question.match('Mange'), null, 'mange is a common English word');
  assert.equal(question.match('Mangu'), null, 'mangu is an answer to another prompt');
  assert.equal(question.resolve('Hiking boot').choice.answer, 'Hiking boots', 'a missing plural s is still fixed');

  const manager = new QuestionManager(database, () => 0.5);
  const bank = new Map(database.map(() => manager.next()).map(entry => [entry.id, entry]));
  assert.notEqual(bank.get('occupations').match('Writer')?.answer, 'Waiter');
  assert.notEqual(bank.get('beach-items').match('Shades')?.answer, 'Sand shovel');
  assert.notEqual(bank.get('trees').match('Banana')?.answer, 'Banaba');
  assert.notEqual(bank.get('africa').match('Suman')?.answer, 'Sudan', 'suman is a Filipino merienda answer');
  assert.equal(bank.get('camping-gear').resolve('Hiking boot').choice.answer, 'Hiking boots');
  assert.equal(bank.get('africa').resolve('Cameron').choice.answer, 'Cameroon');
});

test('a Classic round stores and reveals the corrected spelling', async context => {
  const a = player('a', 0, 0);
  const b = player('b', 1, 0);
  const game = new Game([a, b], new QuestionManager([fruit]), {
    times: { countdown: 5, 'question-intro': 5, 'question-transfer': 5, reveal: 5, 'move-intro': 5 },
    specialRounds: false,
  });
  context.after(() => game.dispose());
  game.startRound();
  await waitForPhase(game, 'question');
  assert.deepEqual(game.submitAnswer(a, 'Mangosten', 1), { answer: 'Mangosteen', corrected: true });
  assert.deepEqual(game.submitAnswer(b, 'mangosteens', 1), { answer: 'mangosteens', corrected: false });
  await waitForPhase(game, 'decision');
  const shown = game.snapshot().players.map(cowboy => [cowboy.answer, cowboy.power]);
  assert.deepEqual(shown, [['Mangosteen', 15], ['mangosteens', 15]]);
});

test('the real question bank has at least 30 prompts and each authored answer and alias resolves', () => {
  assert.ok(database.length >= 30);
  const manager = new QuestionManager(database, () => 0.5);
  const deck = Array.from({ length: database.length }, () => manager.next().id);
  assert.equal(new Set(deck).size, database.length);
  assert.notEqual(manager.next().id, deck.at(-1));
  for (const entry of database) {
    assert.ok(entry.answers.length >= 20, entry.prompt);
    const question = new Question(entry);
    for (const { answer, rarity, aliases } of entry.answers) {
      for (const form of [answer, ...aliases]) {
        assert.equal(question.match(form)?.answer, answer);
        assert.equal(question.match(form)?.rarity, rarity);
      }
    }
    assert.deepEqual(Object.keys(question.toPublic()), ['id', 'prompt']);
  }
});

test('rarity divides across normalized duplicates, valid answers have a floor, and invalid answers score zero', () => {
  const results = scorer.evaluate(fruit, new Map(Object.entries({
    a: ' Rambutan ', b: 'rambutans', c: 'Mangosteen', d: 'Banana peel', e: '',
  })));
  assert.deepEqual([...results.values()].map(result => result.power), [12, 12, 30, 0, 0]);
  assert.deepEqual([...results.values()].map(result => result.unique), [false, false, true, false, false]);
  const common = scorer.evaluate(fruit, new Map(Array.from({ length: 6 }, (_, index) => [index, 'Apple'])));
  assert.ok([...common.values()].every(result => result.power === 1));
});

test('Follow the Herd gives common duplicates a boost and caps the reward', () => {
  const results = scorer.evaluate(fruit, new Map([['a', 'Apple'], ['b', 'Apples'], ['c', 'Mangosteen']]), 'herd');
  assert.deepEqual([...results.values()].map(result => result.power), [30, 30, 1]);
});

test('Player enforces health, Power Point, and stat boundaries', () => {
  const cowboy = player('a', 0, 100);
  assert.equal(cowboy.getPower(), 30);
  assert.equal(cowboy.heal(50), 0);
  assert.equal(cowboy.takeDamage(-50), 0);
  assert.equal(cowboy.takeDamage(500), 100);
  assert.equal(cowboy.getHealth(), 0);
  assert.equal(cowboy.heal(50), 0);
  assert.equal(cowboy.isAlive(), false);
  cowboy.markEliminated(5);
  assert.equal(cowboy.eliminatedRound, 5);
  cowboy.resetMatch();
  assert.equal(cowboy.getHealth(), 100);
  assert.equal(cowboy.getPower(), 0);
  assert.equal(cowboy.eliminatedRound, null);
  const stats = cowboy.getStats();
  stats.damage = 999;
  assert.equal(cowboy.getStats().damage, 0);
  assert.throws(() => new Action('test'), /abstract/);
});

test('drinking heals before simultaneous incoming damage and respects the HP cap', () => {
  const shooter = player('a', 0, 25);
  const drinker = player('b', 1, 30, 4);
  const result = resolver.resolve([shooter, drinker], new Map([
    ['a', { kind: 'shoot', targetId: 'b' }], ['b', { kind: 'drink' }],
  ]), STANDARD_ROUND);
  assert.equal(result[1].healed, 4);
  assert.equal(drinker.getHealth(), 75);
  assert.equal(drinker.getStats().healed, 4);

  drinker.setPower(30);
  const [recap] = resolver.resolve([drinker], new Map([['b', { kind: 'drink' }]]), STANDARD_ROUND);
  assert.equal(recap.healed, 22);
  assert.equal(drinker.getHealth(), 97);
});

test('combined shots are absorbed by one shield before HP loss, with deterministic damage credit', () => {
  const a = player('a', 0, 30);
  const b = player('b', 1, 30);
  const c = player('c', 2, 20);
  const result = resolver.resolve([b, c, a], new Map([
    ['c', { kind: 'shoot', targetId: 'b' }], ['b', { kind: 'cover' }], ['a', { kind: 'shoot', targetId: 'b' }],
  ]), STANDARD_ROUND);
  assert.equal(result[0].shield, 45);
  assert.equal(result[0].blocked, 45);
  assert.equal(result[0].damage, 5);
  assert.equal(b.getHealth(), 95);
  assert.equal(a.getStats().damage, 3);
  assert.equal(c.getStats().damage, 2);
  assert.equal(b.getStats().blocked, 45);
  assert.ok([a, b, c].every(cowboy => cowboy.getPower() === 0));

  b.setPower(30);
  resolver.resolve([b], new Map([['b', { kind: 'cover' }]]), STANDARD_ROUND);
  assert.equal(b.absorbDamage(10), 0);
});

test('simultaneously eliminated actors still fire, including during High Noon', () => {
  const a = player('a', 0, 30, 50);
  const b = player('b', 1, 30, 50);
  const result = resolver.resolve([a, b], new Map([
    ['a', { kind: 'shoot', targetId: 'b' }], ['b', { kind: 'shoot', targetId: 'a' }],
  ]), SPECIAL_EVENTS.find(event => event.id === 'high-noon'));
  assert.ok(result.every(report => report.shot === 60 && report.eliminated));
  assert.equal(a.getStats().damage, 50);
  assert.equal(b.getStats().damage, 50);
});

test('the room damage modifier scales shots, stacks with High Noon, and rounds to whole HP', () => {
  const shot = (power, rules) => resolver.plan([player('a', 0, power), player('b', 1, 0)], new Map([
    ['a', { kind: 'shoot', targetId: 'b' }], ['b', { kind: 'drink' }],
  ]), rules).reports.find(report => report.id === 'a').shot;
  const highNoon = SPECIAL_EVENTS.find(event => event.id === 'high-noon');
  assert.equal(shot(30, STANDARD_ROUND), 30);
  assert.equal(shot(30, { ...STANDARD_ROUND, damageMultiplier: 2 }), 60);
  assert.equal(shot(30, { ...highNoon, damageMultiplier: 1.5 }), 90);
  assert.equal(shot(25, { ...STANDARD_ROUND, damageMultiplier: 0.5 }), 13);
});

test('cover reacts to the first shot, consumes its turn, and protects later shots only with cover left', () => {
  const a = player('a', 0, 30);
  const b = player('b', 1, 15);
  const c = player('c', 2, 20);
  const d = player('d', 3, 8, 20);
  const plan = resolver.plan([a, b, c, d], new Map([
    ['a', { kind: 'shoot', targetId: 'c' }],
    ['b', { kind: 'shoot', targetId: 'c' }],
    ['c', { kind: 'cover' }],
    ['d', { kind: 'drink' }],
  ]), STANDARD_ROUND);
  assert.deepEqual(plan.moves, [
    { id: 'a', kind: 'shoot', targetId: 'c', blocked: 30, damage: 0, breaksCover: true, reactWithCover: true, healthAfter: 100 },
    { id: 'b', kind: 'shoot', targetId: 'c', blocked: 0, damage: 15, breaksCover: false, reactWithCover: false, healthAfter: 85 },
    { id: 'd', kind: 'drink', targetId: null, healed: 6, healthAfter: 86 },
  ]);
  assert.equal(c.getHealth(), 100);
  resolver.apply(plan);
  assert.equal(c.getHealth(), 85);
  assert.equal(d.getHealth(), 86);
});

test('Final Standoff begins on round 10 and its damage bypasses cover', () => {
  const options = { enabled: true, random: () => 0 };
  assert.notEqual(eventForRound(9, options), FINAL_STANDOFF);
  assert.equal(eventForRound(10, options), FINAL_STANDOFF);
  assert.equal(eventForRound(12, { ...options, enabled: false }), STANDARD_ROUND);
  assert.ok(!FINAL_STANDOFF.availableActions.includes('drink'));
  const a = player('a', 0, 30, 90);
  const [report] = resolver.resolve([a], new Map([['a', { kind: 'cover' }]]), FINAL_STANDOFF);
  assert.equal(report.shield, 45);
  assert.equal(report.storm, 10);
  assert.equal(report.eliminated, true);
});

test('final zone damage follows the room setting and can be turned off', () => {
  const off = finalStandoff(0);
  assert.ok(!off.availableActions.includes('drink'));
  assert.doesNotMatch(off.description, /loses/);
  const a = player('a', 0, 0, 95);
  assert.equal(resolver.resolve([a], new Map([['a', { kind: 'cover' }]]), off)[0].storm, 0);
  assert.equal(a.getHealth(), 5);

  const heavy = finalStandoff(25);
  assert.match(heavy.description, /loses 25 HP/);
  const b = player('b', 0, 0, 50);
  assert.equal(resolver.resolve([b], new Map([['b', { kind: 'cover' }]]), heavy)[0].storm, 25);
  assert.equal(b.getHealth(), 25);
});

test('a completed combat result keeps its winner if they leave during the recap', async context => {
  const a = player('a', 0, 0);
  const b = player('b', 1, 0);
  const game = new Game([a, b], new QuestionManager([fruit]), {
    times: {
      countdown: 5, 'question-intro': 5, 'question-transfer': 5, reveal: 5,
      'move-intro': 5, 'move-reveal': 15, resolution: 100, summary: 5,
    },
    chooseEvent: () => SPECIAL_EVENTS.find(event => event.id === 'high-noon'),
  });
  context.after(() => game.dispose());
  game.startRound();
  b.takeDamage(50);
  await waitForPhase(game, 'question');
  game.submitAnswer(a, 'Mangosteen', 1);
  game.submitAnswer(b, 'Apple', 1);
  await waitForPhase(game, 'decision');
  game.submitAction(a, { kind: 'shoot', targetId: 'b' }, 1);
  game.submitAction(b, { kind: 'cover' }, 1);
  assert.equal(b.getHealth(), 50);
  await waitForPhase(game, 'resolution');
  assert.equal(game.snapshot().resolution.winnerId, a.id);
  game.withdraw(a);
  await waitForPhase(game, 'ended');
  assert.equal(game.snapshot().winnerId, a.id);
});

test('a Classic game applies the room zone damage when the Final Standoff arrives', async context => {
  for (const zoneDamage of [0, 30]) {
    const a = player('a', 0, 0);
    const b = player('b', 1, 0);
    const game = new Game([a, b], new QuestionManager([fruit]), {
      times: { countdown: 5, 'question-intro': 5, 'question-transfer': 5 },
      chooseEvent: () => FINAL_STANDOFF, zoneDamage,
    });
    context.after(() => game.dispose());
    game.startRound();
    await waitForPhase(game, 'question');
    const { event } = game.snapshot();
    assert.equal(event.id, 'final-standoff');
    if (zoneDamage) assert.match(event.description, /loses 30 HP/);
    else assert.doesNotMatch(event.description, /loses/);
  }
});
