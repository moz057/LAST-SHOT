import { RoundResolver } from './RoundResolver.js';
import { ScoreCalculator } from './ScoreCalculator.js';
import { ANSWER_REVEAL_BEATS, revealInOrder } from './revealInOrder.js';
import { DEFAULT_ZONE_DAMAGE, STANDARD_ROUND, eventForRound, finalStandoff } from '../events/RoundEvent.js';

export { InvalidAnswerError } from './Question.js';

export const PHASE_TIMES = Object.freeze({
  countdown: 3_000,
  'question-intro': 2_400,
  'question-transfer': 700,
  question: 20_000,
  'move-intro': 3_000,
  decision: 15_000,
  resolution: 3_800,
  summary: 3_200,
});

const MOVE_REVEAL_BEATS = Object.freeze({ intro: 0, row: 1_500, hold: 1_500 });
const LEAD_IN_PHASES = new Set(['countdown', 'question-intro', 'question-transfer', 'move-intro', 'move-reveal']);

function answerRating(entry, rarestSolo, highestPower) {
  if (entry.answer === null) return 'missing';
  if (!entry.valid) return 'invalid';
  if (entry.matchCount > 1) return 'shared';
  if (entry.rarity !== rarestSolo) return 'solo';
  return entry.power === highestPower ? 'legendary' : 'rarest';
}

export class Game {
  #players;
  #maxRounds;
  #damageMultiplier;
  #finalStandoff;
  #questions;
  #resolver = new RoundResolver();
  #scorer = new ScoreCalculator();
  #random;
  #times;
  #onChange;
  #chooseEvent;
  #specialRounds;
  #lastSpecial;
  #question = null;
  #round = 0;
  #phase = 'lobby';
  #rules = STANDARD_ROUND;
  #answers = new Map();
  #scores = new Map();
  #revealOrder = [];
  #revealed = 0;
  #revealedAt = null;
  #decisions = new Map();
  #roundPlan;
  #pendingWithdrawals = new Set();
  #resolution = null;
  #winnerId = null;
  #phaseStartedAt = null;
  #endsAt = null;
  #timer;
  #revealTimer;
  #botTimers = new Set();

  constructor(players, questions, { random = Math.random, times = {}, specialRounds = true,
    onChange = () => {}, chooseEvent = eventForRound, maxRounds = null, damageMultiplier = 1,
    zoneDamage = DEFAULT_ZONE_DAMAGE } = {}) {
    this.#players = [...players].sort((a, b) => a.seat - b.seat);
    this.#damageMultiplier = damageMultiplier;
    this.#finalStandoff = finalStandoff(zoneDamage);
    this.#maxRounds = maxRounds;
    this.#questions = questions;
    this.#random = random;
    this.#times = { ...PHASE_TIMES, ...times };
    this.#onChange = onChange;
    this.#chooseEvent = chooseEvent;
    this.#specialRounds = specialRounds;
    for (const player of this.#players) player.resetMatch();
  }

  get phase() { return this.#phase; }

  #alive() { return this.#players.filter(player => player.isAlive()); }
  #playedThisRound(player) { return player.isAlive() || player.eliminatedRound === this.#round; }
  #hasAll(map) { return this.#alive().every(player => map.has(player.id)); }
  #accepting(phase, round) {
    return this.#phase === phase && round === this.#round && Date.now() < this.#endsAt;
  }

  #scheduleBots(phase, act) {
    for (const player of this.#alive().filter(player => player.bot)) {
      const delay = Math.max(0, Math.min(
        this.#times[phase] - 1,
        Math.round(this.#times[phase] * (0.12 + this.#random() * 0.25)),
      ));
      const round = this.#round;
      const timer = setTimeout(() => {
        this.#botTimers.delete(timer);
        if (this.#accepting(phase, round) && player.isAlive()) act(player, round);
      }, delay);
      timer.unref();
      this.#botTimers.add(timer);
    }
  }

  #setPhase(phase, onTimeout) {
    this.dispose();
    this.#phase = phase;
    this.#phaseStartedAt = Date.now();
    this.#endsAt = onTimeout ? this.#phaseStartedAt + this.#times[phase] : null;
    if (onTimeout) this.#timer = setTimeout(onTimeout, this.#times[phase]).unref();
  }

  dispose() {
    clearTimeout(this.#timer);
    this.#revealTimer?.cancel();
    this.#revealTimer = undefined;
    this.#botTimers.forEach(clearTimeout);
    this.#botTimers.clear();
  }

  startRound() {
    if (this.#phase !== 'lobby' && this.#phase !== 'summary') return;
    const outcome = this.checkWinner(this.#phase === 'summary');
    if (outcome.ended) {
      this.#finish(outcome.winnerId);
      return;
    }
    this.#round++;
    this.#question = null;
    this.#rules = STANDARD_ROUND;
    this.#answers.clear();
    this.#scores.clear();
    this.#revealOrder = [];
    this.#revealed = 0;
    this.#decisions.clear();
    this.#roundPlan = undefined;
    this.#resolution = null;
    for (const player of this.#players) player.resetRound();
    this.#setPhase('countdown', () => this.#prepareQuestion());
    this.#onChange();
  }

  #prepareQuestion() {
    this.#question = this.#questions.next();
    const event = this.#chooseEvent(this.#round, {
      enabled: this.#specialRounds, random: this.#random, previous: this.#lastSpecial,
    });
    this.#rules = event.id === 'final-standoff' ? this.#finalStandoff : event;
    this.#lastSpecial = this.#rules.id ?? this.#lastSpecial;
    this.#setPhase('question-intro', () => {
      this.#setPhase('question-transfer', () => this.#openQuestion());
      this.#onChange();
    });
    this.#onChange();
  }

  #openQuestion() {
    this.#setPhase('question', () => this.#finishAnswers());
    this.#scheduleBots('question', (player, round) => {
      this.submitAnswer(player, this.#question.pickAnswer(this.#random), round);
    });
    this.#onChange();
  }

  submitAnswer(player, answer, round) {
    if (!this.#accepting('question', round)) throw new Error('This question is closed.');
    if (!player.isAlive()) throw new Error('Eliminated players are spectating.');
    if (this.#answers.has(player.id)) throw new Error('Your answer is already locked.');
    const { submission, corrected } = this.#question.resolveSubmission(answer);
    this.#answers.set(player.id, submission);
    if (this.#hasAll(this.#answers)) this.#finishAnswers();
    else this.#onChange();
    return { answer: submission, corrected };
  }

  #finishAnswers() {
    this.#scores = this.#scorer.evaluate(this.#question, this.#answers, this.#rules.scoring);
    for (const player of this.#alive()) {
      const score = this.#scores.get(player.id);
      player.setPower(score?.power ?? 0);
      if (score?.unique) player.recordUniqueAnswer();
    }
    this.#startReveal();
  }

  #startReveal() {
    const entries = this.#players.filter(player => this.#playedThisRound(player)).map(player => {
      const score = this.#scores.get(player.id);
      return {
        id: player.id, seat: player.seat, rarity: score?.accepted?.rarity ?? 0,
        answer: score?.answer ?? null, valid: Boolean(score?.accepted),
        matchCount: score?.count ?? 0, power: this.#rules.blind ? null : score?.power ?? 0,
      };
    });
    const rarestSolo = entries.reduce((best, entry) => (
      entry.matchCount === 1 ? Math.max(best, entry.rarity) : best
    ), 0);
    const highestPower = Math.max(0, ...entries.map(entry => entry.power ?? 0));
    const ordered = entries.sort((a, b) => (a.power ?? 0) - (b.power ?? 0)
      || Number(a.valid) - Number(b.valid) || b.matchCount - a.matchCount
      || a.rarity - b.rarity || a.seat - b.seat)
      .map(entry => {
        const { seat, rarity, ...publicEntry } = entry;
        return { ...publicEntry, rating: answerRating(entry, rarestSolo, highestPower) };
      });

    this.#revealInOrder('reveal', ordered, ANSWER_REVEAL_BEATS, () => this.#showMoveIntro());
  }

  #revealInOrder(phase, entries, beats, onComplete) {
    this.#revealOrder = entries;
    this.#revealed = 0;
    this.#revealedAt = null;
    this.#setPhase(phase);
    this.#revealTimer = revealInOrder(entries.length, beats, this.#times[phase], (count, revealedAt, endsAt) => {
      this.#revealed = count;
      this.#revealedAt = revealedAt;
      if (endsAt !== null) this.#endsAt = endsAt;
      this.#onChange();
    }, onComplete);
    this.#endsAt = this.#phaseStartedAt + this.#revealTimer.duration;
    this.#onChange();
  }

  #showMoveIntro() {
    this.#setPhase('move-intro', () => this.#beginDecision());
    this.#onChange();
  }

  #beginDecision() {
    this.#setPhase('decision', () => this.#lockMoves());
    this.#scheduleBots('decision', (player, round) => this.submitAction(player, this.#botDecision(player), round));
    this.#onChange();
  }

  #botDecision(player) {
    const available = this.#rules.availableActions;
    const targets = this.#alive().filter(other => other !== player);
    const roll = this.#random();
    if (available.includes('drink') && player.getHealth() <= 75 && roll < 0.38) return { kind: 'drink' };
    if (available.includes('cover') && roll > 0.8) return { kind: 'cover' };
    if (available.includes('shoot') && targets.length) {
      const ordered = [...targets].sort((a, b) => a.getHealth() - b.getHealth());
      const target = roll < 0.5 ? ordered[0] : targets[Math.floor(this.#random() * targets.length)];
      return { kind: 'shoot', targetId: target.id };
    }
    return this.#fallback(player);
  }

  #fallback(player) {
    const kind = ['cover', 'drink', 'shoot'].find(action => this.#rules.availableActions.includes(action));
    const targetId = kind === 'shoot' ? this.#alive().find(other => other !== player)?.id : null;
    return { kind, targetId };
  }

  submitAction(player, { kind, targetId }, round) {
    if (!this.#accepting('decision', round)) throw new Error('Action selection is closed.');
    if (!player.isAlive()) throw new Error('Eliminated players are spectating.');
    if (this.#decisions.has(player.id)) throw new Error('Your action is already locked.');
    if (!this.#rules.availableActions.includes(kind)) throw new Error('That action is unavailable this round.');
    if (kind === 'shoot' && !this.#alive().some(other => other !== player && other.id === targetId)) {
      throw new Error('Choose another surviving cowboy.');
    }
    this.#decisions.set(player.id, { kind, targetId: kind === 'shoot' ? targetId : null });
    if (this.#hasAll(this.#decisions)) this.#lockMoves();
    else this.#onChange();
  }

  #lockMoves() {
    if (this.#phase !== 'decision') return;
    const live = this.#alive();
    const liveIds = new Set(live.map(player => player.id));
    for (const player of live) {
      const decision = this.#decisions.get(player.id);
      if (!decision || (decision.kind === 'shoot' && !liveIds.has(decision.targetId))) {
        this.#decisions.set(player.id, this.#fallback(player));
      }
    }
    this.#roundPlan = this.#resolver.plan(live, this.#decisions, { ...this.#rules, damageMultiplier: this.#damageMultiplier });
    this.#revealInOrder('move-reveal', this.#roundPlan.moves, MOVE_REVEAL_BEATS, () => this.resolveRound());
  }

  resolveRound() {
    if (this.#phase !== 'move-reveal' || this.#revealed < this.#revealOrder.length) return;
    const { live, reports } = this.#roundPlan;
    this.#resolver.apply(this.#roundPlan);
    this.#roundPlan = undefined;
    for (const player of live) player.markEliminated(this.#round);
    if (!this.checkWinner().ended) {
      for (const player of this.#pendingWithdrawals) this.#forfeit(player);
    }
    this.#pendingWithdrawals.clear();
    const outcome = this.checkWinner(true);
    this.#resolution = { round: this.#round, players: reports, winnerId: outcome.winnerId };
    this.#setPhase('resolution', () => {
      this.#setPhase('summary', () => this.startRound());
      this.#onChange();
    });
    this.#onChange();
  }

  withdraw(player) {
    if (this.#phase === 'ended' || !player.isAlive()) return;
    if (this.#phase === 'move-reveal') {
      // A revealed move is already locked. Finish the standoff before removing its actor.
      this.#pendingWithdrawals.add(player);
      return;
    }
    const reviewing = this.#phase === 'resolution' || this.#phase === 'summary';
    if (reviewing && this.checkWinner(true).ended) return;
    this.#forfeit(player);
    if (reviewing) return;
    const outcome = this.checkWinner();
    if (outcome.ended) this.#finish(outcome.winnerId);
    else if (this.#phase === 'question' && this.#hasAll(this.#answers)) this.#finishAnswers();
    else if (this.#phase === 'decision' && this.#hasAll(this.#decisions)) this.#lockMoves();
    else this.#onChange();
  }

  #forfeit(player) {
    player.takeDamage(player.getHealth());
    player.markEliminated(this.#round);
    player.resetRound();
  }

  checkWinner(roundComplete = false) {
    const live = this.#alive();
    if (live.length <= 1) return { ended: true, winnerId: live[0]?.id ?? null };
    if (!roundComplete || !this.#roundLimitReached()) return { ended: false, winnerId: null };
    const [first, second] = live.sort((a, b) => b.getHealth() - a.getHealth());
    return { ended: true, winnerId: first.getHealth() > second.getHealth() ? first.id : null };
  }

  #roundLimitReached() {
    return this.#maxRounds !== null && this.#round >= this.#maxRounds;
  }

  #finish(winnerId) {
    this.#winnerId = winnerId;
    for (const player of this.#players) player.resetRound();
    this.#setPhase('ended');
    this.#onChange();
  }

  #rankings() {
    const rankValue = player => player.isAlive() ? Infinity : player.eliminatedRound;
    const compare = (a, b) => this.#roundLimitReached() && a.isAlive() && b.isAlive()
      ? b.getHealth() - a.getHealth() : rankValue(b) - rankValue(a);
    const sorted = [...this.#players].sort((a, b) => compare(a, b) || a.seat - b.seat);
    let place = 1;
    return sorted.map((player, index) => {
      if (index && compare(sorted[index - 1], player)) place = index + 1;
      return { id: player.id, name: player.name, avatar: player.avatar, place, stats: player.getStats() };
    });
  }

  snapshot() {
    const movesApproaching = ['move-intro', 'decision', 'move-reveal'].includes(this.#phase);
    const answersVisible = Boolean(this.#resolution) || movesApproaching;
    const powerVisible = Boolean(this.#resolution) || (movesApproaching && !this.#rules.blind);
    const ended = this.#phase === 'ended';
    const reveal = this.#phase === 'reveal' || this.#phase === 'move-reveal'
      ? { total: this.#revealOrder.length, entries: this.#revealOrder.slice(0, this.#revealed) }
      : null;
    return {
      phase: this.#phase, round: this.#round, phaseStartedAt: this.#phaseStartedAt, endsAt: this.#endsAt,
      question: this.#question?.toPublic() ?? null,
      event: this.#rules.toPublic(), availableActions: LEAD_IN_PHASES.has(this.#phase) ? [] : this.#rules.availableActions,
      answerReveal: this.#phase === 'reveal' ? reveal : null,
      moveReveal: this.#phase === 'move-reveal' ? { ...reveal, revealedAt: this.#revealedAt } : null,
      resolution: this.#resolution, winnerId: this.#winnerId, rankings: ended ? this.#rankings() : [],
      players: this.#players.map(player => {
        const result = this.#scores.get(player.id);
        const playedThisRound = this.#playedThisRound(player);
        return {
          ...player.toPublic(), answered: this.#answers.has(player.id), decided: this.#decisions.has(player.id),
          ...(answersVisible && playedThisRound ? { answer: result?.answer ?? null } : {}),
          ...(powerVisible && playedThisRound ? { power: result?.power ?? 0 } : {}),
          ...(ended ? { stats: player.getStats() } : {}),
        };
      }),
    };
  }
}
