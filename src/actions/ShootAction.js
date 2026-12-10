import { Action } from './Action.js';

export class ShootAction extends Action {
  constructor() { super('shoot'); }

  execute(actor, decision, rules) {
    return this.effect(actor, {
      targetId: decision.targetId,
      // The room's damage modifier can be fractional; shots stay whole HP.
      shot: Math.round(actor.getPower() * rules.shootMultiplier * (rules.damageMultiplier ?? 1)),
    });
  }
}
