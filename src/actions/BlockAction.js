import { Action } from './Action.js';

export class BlockAction extends Action {
  constructor() { super('cover'); }

  execute(actor) {
    return this.effect(actor, { shield: Math.floor(actor.getPower() * 1.5) });
  }
}
