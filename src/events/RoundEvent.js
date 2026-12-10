const ACTIONS = Object.freeze(['shoot', 'drink', 'cover']);

export class RoundEvent {
  constructor({ id = null, name = '', description = '', disabled = [], shootMultiplier = 1,
    blind = false, scoring = 'rarity', stormDamage = 0 } = {}) {
    this.id = id;
    this.name = name;
    this.description = description;
    this.availableActions = Object.freeze(ACTIONS.filter(action => !disabled.includes(action)));
    this.shootMultiplier = shootMultiplier;
    this.blind = blind;
    this.scoring = scoring;
    this.stormDamage = stormDamage;
    Object.freeze(this);
  }

  toPublic() {
    return this.id ? { id: this.id, name: this.name, description: this.description } : null;
  }
}

export const STANDARD_ROUND = new RoundEvent();
export const SPECIAL_EVENTS = Object.freeze([
  new RoundEvent({ id: 'high-noon', name: 'High Noon', shootMultiplier: 2,
    description: 'Every shot deals double damage.' }),
  new RoundEvent({ id: 'saloon-closed', name: 'Saloon Closed', disabled: ['drink'],
    description: 'Drinking is disabled this round.' }),
  new RoundEvent({ id: 'blind-draw', name: 'Blind Draw', blind: true,
    description: 'See the answers, then lock your action before Power Points are revealed.' }),
  new RoundEvent({ id: 'follow-the-herd', name: 'Follow the Herd', scoring: 'herd',
    description: 'Common answers and matching submissions earn more Power Points.' }),
  new RoundEvent({ id: 'no-mans-land', name: 'No Man’s Land', disabled: ['cover'],
    description: 'Taking cover is disabled. If time runs out, you drink instead.' }),
]);
export const DEFAULT_ZONE_DAMAGE = 10;

// The closing zone's damage is a room setting; 0 keeps the round but turns the zone off.
export function finalStandoff(stormDamage = DEFAULT_ZONE_DAMAGE) {
  return new RoundEvent({
    id: 'final-standoff', name: 'Final Standoff', disabled: ['drink'], stormDamage,
    description: stormDamage
      ? `Drinking is disabled. After combat, every survivor loses ${stormDamage} HP.`
      : 'Drinking is disabled. No one can patch up now.',
  });
}

export const FINAL_STANDOFF = finalStandoff();

export function eventForRound(round, { enabled, random, previous }) {
  if (!enabled) return STANDARD_ROUND;
  if (round >= 10) return FINAL_STANDOFF;
  if (round % 3 !== 0) return STANDARD_ROUND;
  const choices = SPECIAL_EVENTS.filter(event => event.id !== previous);
  return choices[Math.floor(random() * choices.length)];
}
