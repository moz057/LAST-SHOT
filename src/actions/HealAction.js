import { Action } from './Action.js';

export class HealAction extends Action {
  constructor() { super('drink'); }

  execute(actor) {
    return this.effect(actor, { heal: Math.floor(actor.getPower() * 0.75) });
  }
}
