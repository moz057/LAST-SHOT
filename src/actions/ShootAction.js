import { Action } from './Action.js';

export class ShootAction extends Action {
  constructor() { super('shoot'); }

  execute(actor, decision, rules) {
    return this.effect(actor, {
      targetId: decision.targetId,
      shot: actor.getPower() * rules.shootMultiplier,
    });
  }
}
