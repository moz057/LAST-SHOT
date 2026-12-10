import { PHASE_TIMES } from './Game.js';
import { ANSWER_REVEAL_BEATS, revealInOrder } from './revealInOrder.js';

export const BLITZ_RULES = Object.freeze({ maxRounds: 5 });
const BLITZ_REVEAL_BEATS = { ...ANSWER_REVEAL_BEATS, row: 900, windup: 900 };
const LEADERBOARD_SIZE = 3;

export class BlitzGame {
  #players;
  #maxRounds;
  #questions;
  #random;
  #times;
  #onChange;
  #phase = 'lobby';
  #round = 0;
  #question = null;
  #answers = new Map();
  #totals = new Map();
  #roundResults = [];
  #leaderboard = [];
  #revealed = 0;
  #windingUp = false;
  #outcome;
  #phaseStartedAt = null;
  #endsAt = null;
  #timer;
  #revealTimer;
  #botTimers = new Set();

  constructor(players, questions, { random = Math.random, times = {}, onChange = () => {},
    maxRounds = BLITZ_RULES.maxRounds } = {}) {
    this.#players = [...players].sort((a, b) => a.seat - b.seat);
    this.#maxRounds = maxRounds;
    this.#questions = questions;
    this.#random = random;
    this.#times = { ...PHASE_TIMES, question: 35_000, summary: 1_200, ...times };
    this.#onChange = onChange;
    for (const player of this.#players) {
      player.resetMatch();
      this.#totals.set(player.id, { blitzPoints: 0, jinxes: 0 });
    }
  }

  get phase() { return this.#phase; }
  #alive() { return this.#players.filter(player => player.isAlive()); }
  #accepting(round) {
    return this.#phase === 'question' && this.#round === round && Date.now() < this.#endsAt;
  }

  #enter(phase, onTimeout) {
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
    this.#round++;
    this.#question = null;
    this.#answers.clear();
    this.#enter('countdown', () => {
      this.#question = this.#questions.next();
      this.#enter('question-intro', () => {
        this.#enter('question-transfer', () => this.#openQuestion());
        this.#onChange();
      });
      this.#onChange();
    });
    this.#onChange();
  }

  #openQuestion() {
    this.#enter('question', () => this.#scoreRound());
    const round = this.#round;
    const duration = this.#times.question;
    for (const bot of this.#alive().filter(player => player.bot)) {
      const attempts = 3 + Math.floor(this.#random() * 5);
      for (let index = 0; index < attempts; index++) {
        const fraction = 0.08 + (index + this.#random() * 0.7) * 0.75 / attempts;
        const delay = Math.max(0, Math.min(duration - 1, Math.floor(fraction * duration)));
        const timer = setTimeout(() => {
          this.#botTimers.delete(timer);
          if (!this.#accepting(round) || !bot.isAlive()) return;
          const answer = this.#question.pickAnswer(this.#random, this.#answers.get(bot.id));
          if (answer !== undefined) this.#saveAnswer(bot, this.#question.match(answer));
        }, delay);
        this.#botTimers.add(timer.unref());
      }
    }
    this.#onChange();
  }

  submitAnswer(player, answer, round) {
    if (!this.#accepting(round)) throw new Error('This question is closed.');
    if (!player.isAlive()) throw new Error('Eliminated players are spectating.');
    const { choice, corrected } = this.#question.resolveSubmission(answer);
    this.#saveAnswer(player, choice);
    this.#onChange(player.id);
    return { answer: choice.answer, corrected };
  }

  #saveAnswer(player, choice) {
    const answers = this.#answers.get(player.id) ?? new Map();
    if (answers.has(choice.key)) throw new Error('You already entered that answer.');
    answers.set(choice.key, choice);
    this.#answers.set(player.id, answers);
  }

  #scoreRound() {
    const live = this.#alive();
    const words = new Map();
    for (const player of live) {
      for (const { key, answer, rarity } of this.#answers.get(player.id)?.values() ?? []) {
        if (!words.has(key)) words.set(key, { answer, rarity, playerIds: [] });
        words.get(key).playerIds.push(player.id);
      }
    }
    for (const word of words.values()) {
      word.matchCount = word.playerIds.length;
      word.points = Math.floor(word.rarity / word.matchCount);
    }
    this.#leaderboard = [...words.values()]
      .sort((a, b) => b.points - a.points || a.matchCount - b.matchCount
        || b.rarity - a.rarity || a.answer.localeCompare(b.answer, 'en'))
      .slice(0, LEADERBOARD_SIZE)
      .map(({ answer, points, matchCount, playerIds }, index) => ({ rank: index + 1, answer, points, matchCount, playerIds }))
      .reverse();
    this.#revealed = 0;
    this.#enter('reveal');
    this.#revealTimer = revealInOrder(this.#leaderboard.length, BLITZ_REVEAL_BEATS, this.#times.reveal, (count, _, endsAt) => {
      this.#revealed = count;
      this.#windingUp = false;
      if (endsAt !== null) this.#endsAt = endsAt;
      this.#onChange();
    }, () => this.#finishRound(live, words), () => {
      this.#windingUp = true;
      this.#onChange();
    });
    this.#endsAt = this.#phaseStartedAt + this.#revealTimer.duration;
    this.#onChange();
  }

  #finishRound(players, words) {
    const results = players.map(player => {
      let points = 0;
      let jinxes = 0;
      const answers = Array.from(this.#answers.get(player.id)?.keys() ?? [], key => {
        const word = words.get(key);
        const jinxed = word.matchCount > 1;
        if (jinxed) jinxes++;
        else player.recordUniqueAnswer();
        points += word.points;
        return { text: word.answer, points: word.points, jinxed };
      });
      const totals = this.#totals.get(player.id);
      totals.blitzPoints += points;
      totals.jinxes += jinxes;
      return { id: player.id, points, answers };
    });
    this.#roundResults.push({ round: this.#round, players: results });
    this.#outcome = this.#findWinner(this.#round >= this.#maxRounds);
    this.#enter('summary', () => {
      if (this.#outcome === undefined) this.startRound();
      else this.#finish(this.#outcome);
    });
    this.#onChange();
  }

  #compareScores(a, b) {
    return this.#totals.get(b.id).blitzPoints - this.#totals.get(a.id).blitzPoints;
  }

  #findWinner(finalRound = false) {
    const live = this.#alive();
    if (live.length <= 1) return live[0]?.id ?? null;
    if (!finalRound) return undefined;
    const [first, second] = live.sort((a, b) => this.#compareScores(a, b));
    return this.#compareScores(first, second) === 0 ? null : first.id;
  }

  #finish(winnerId) {
    this.#outcome = winnerId;
    this.#enter('ended');
    this.#onChange();
  }

  withdraw(player) {
    const reviewing = this.#phase === 'summary';
    if (this.#phase === 'ended' || !player.isAlive() || (reviewing && this.#outcome !== undefined)) return;
    player.takeDamage(player.getHealth());
    player.markEliminated(this.#round);
    if (this.#phase === 'reveal') return;
    const winner = this.#findWinner();
    if (reviewing) this.#outcome = winner;
    else if (winner !== undefined) this.#finish(winner);
  }

  #stats(player) {
    return { ...player.getStats(), ...this.#totals.get(player.id) };
  }

  #rankings() {
    const compare = (a, b) => {
      if (a.isAlive() && b.isAlive()) return this.#compareScores(a, b);
      return (b.eliminatedRound ?? Infinity) - (a.eliminatedRound ?? Infinity);
    };
    const sorted = [...this.#players].sort((a, b) => compare(a, b) || a.seat - b.seat);
    let place = 1;
    return sorted.map((player, index) => {
      if (index && compare(sorted[index - 1], player)) place = index + 1;
      return { id: player.id, name: player.name, avatar: player.avatar, place, stats: this.#stats(player) };
    });
  }

  answersFor(playerId) {
    return Array.from(this.#answers.get(playerId)?.values() ?? [], choice => choice.answer);
  }

  snapshot() {
    const ended = this.#phase === 'ended';
    const answerReveal = this.#phase === 'reveal' ? {
      total: this.#leaderboard.length, entries: this.#leaderboard.slice(0, this.#revealed), windingUp: this.#windingUp,
    } : null;
    return {
      phase: this.#phase, round: this.#round, phaseStartedAt: this.#phaseStartedAt, endsAt: this.#endsAt,
      question: this.#question?.toPublic() ?? null, event: null, availableActions: [],
      answerReveal, moveReveal: null, resolution: null,
      winnerId: ended ? this.#outcome : null, rankings: ended ? this.#rankings() : [],
      blitz: { maxRounds: this.#maxRounds, ownAnswers: [], roundResults: ended ? this.#roundResults : null },
      players: this.#players.map(player => ({
        ...player.toPublic(), answered: false, decided: false,
        blitzPoints: this.#totals.get(player.id).blitzPoints,
        ...(ended ? { stats: this.#stats(player) } : {}),
      })),
    };
  }
}
