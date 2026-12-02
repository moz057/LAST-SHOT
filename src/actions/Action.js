// Abstraction: the resolver depends on the execute interface, not concrete action classes.
export class Action {
  constructor(kind) {
    if (new.target === Action) throw new TypeError('Action is abstract.');
    this.kind = kind;
  }

  // Inherited by actions that act on the player who chose them.
  effect(actor, fields) {
    return { kind: this.kind, targetId: actor.id, ...fields };
  }

  execute() {
    throw new TypeError('Action subclasses must implement execute().');
  }
}
