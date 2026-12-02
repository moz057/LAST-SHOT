import { ShootAction } from '../actions/ShootAction.js';
import { HealAction } from '../actions/HealAction.js';
import { BlockAction } from '../actions/BlockAction.js';
import { MAX_HEALTH } from './Player.js';

// Actual HP lost is credited proportionally. Largest remainders go first,
// with a fixed seat order breaking exact ties, so stats do not depend on submission order.
function damageCredits(shots, actual, total) {
  if (!actual || !total) return [];
  const credits = shots.map(({ actor, shot }) => ({
    actor, points: Math.floor(shot * actual / total), remainder: (shot * actual) % total,
  }));
  const unassigned = actual - credits.reduce((sum, credit) => sum + credit.points, 0);
  credits.sort((a, b) => b.remainder - a.remainder || a.actor.seat - b.actor.seat);
  return credits.map((credit, index) => ({
    actor: credit.actor, points: credit.points + (index < unassigned ? 1 : 0),
  }));
}

export class RoundResolver {
  #actions = new Map([new ShootAction(), new HealAction(), new BlockAction()].map(action => [action.kind, action]));

  resolve(players, decisions, rules) {
    const plan = this.plan(players, decisions, rules);
    this.apply(plan);
    return plan.reports;
  }

  plan(players, decisions, rules) {
    const live = players.filter(player => player.isAlive());
    const reports = new Map(live.map(player => [player.id, {
      id: player.id, kind: null, targetId: null, shot: 0, healed: 0, shield: 0,
      blocked: 0, damage: 0, storm: 0, eliminated: false, health: player.getHealth(),
    }]));
    const incoming = new Map(live.map(player => [player.id, []]));

    // Polymorphism: all decisions use execute(). The returned effects are data,
    // so no attack can stop another player's already-locked action.
    const effects = live.map(actor => {
      const decision = decisions.get(actor.id);
      return { actor, ...this.#actions.get(decision.kind).execute(actor, decision, rules) };
    });
    for (const { actor, kind, targetId, shot, heal, shield } of effects) {
      const report = reports.get(actor.id);
      report.kind = kind;
      report.targetId = kind === 'shoot' ? targetId : null;
      if (heal !== undefined) report.healed = Math.min(MAX_HEALTH - report.health, heal);
      if (shield !== undefined) report.shield = shield;
      if (shot !== undefined) {
        report.shot = shot;
        incoming.get(targetId).push({ actor, shot });
      }
    }

    const credits = [];
    const shotEffects = new Map();
    for (const player of live) {
      const report = reports.get(player.id);
      const shots = incoming.get(player.id);
      const total = shots.reduce((sum, shot) => sum + shot.shot, 0);
      report.blocked = Math.min(report.shield, total);
      report.damage = Math.min(report.health + report.healed, total - report.blocked);
      credits.push(...damageCredits(shots, report.damage, total));
      let coverLeft = report.blocked;
      let damageLeft = report.damage;
      for (const { actor, shot } of shots) {
        const blocked = Math.min(coverLeft, shot);
        const damage = Math.min(damageLeft, shot - blocked);
        const breaksCover = blocked > 0 && blocked === coverLeft && report.blocked === report.shield;
        shotEffects.set(actor.id, { blocked, damage, breaksCover });
        coverLeft -= blocked;
        damageLeft -= damage;
      }
      report.health += report.healed - report.damage;
      report.storm = Math.min(report.health, rules.stormDamage);
      report.health -= report.storm;
      report.eliminated = report.health === 0;
    }
    const health = new Map(live.map(player => [player.id, player.getHealth()]));
    const shownCover = new Set();
    const moves = [];
    for (const report of reports.values()) {
      const { id, kind, targetId, healed } = report;
      if (kind === 'cover' && shownCover.has(id)) continue;
      const move = { id, kind, targetId };
      if (kind === 'cover') shownCover.add(id);
      if (kind === 'drink') {
        health.set(id, health.get(id) + healed);
        Object.assign(move, { healed, healthAfter: Math.max(0, health.get(id)) });
      }
      if (kind === 'shoot') {
        const { blocked, damage, breaksCover } = shotEffects.get(id);
        const cover = reports.get(targetId).kind === 'cover';
        const reactWithCover = cover && !shownCover.has(targetId);
        if (cover) shownCover.add(targetId);
        health.set(targetId, health.get(targetId) - damage);
        Object.assign(move, { blocked, damage, breaksCover, reactWithCover, healthAfter: Math.max(0, health.get(targetId)) });
      }
      moves.push(move);
    }
    return { live, reports: [...reports.values()], moves, credits };
  }

  apply({ live, reports, credits }) {
    live.forEach((player, index) => {
      const report = reports[index];
      player.heal(report.healed);
      player.addShield(report.shield);
      player.absorbDamage(report.blocked);
      player.takeDamage(report.damage + report.storm);
      player.resetRound();
    });
    for (const { actor, points } of credits) actor.recordDamage(points);
  }
}
