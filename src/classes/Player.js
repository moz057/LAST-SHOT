export const MAX_HEALTH = 100;

function points(amount) {
  return Number.isFinite(amount) ? Math.max(0, Math.floor(amount)) : 0;
}

export class Player {
  // Encapsulation: combat state and statistics are only changed through these methods.
  #health = MAX_HEALTH;
  #power = 0;
  #shield = 0;
  #ready = false;
  #connected = true;
  #eliminatedRound = null;
  #stats = { damage: 0, blocked: 0, healed: 0, uniqueAnswers: 0 };
  #name;
  #avatar;

  constructor({ id, name, avatar, seat, bot = false }) {
    Object.defineProperties(this, {
      id: { value: id, enumerable: true },
      seat: { value: seat, enumerable: true },
      bot: { value: bot, enumerable: true },
    });
    this.setProfile({ name, avatar });
    this.#ready = bot;
  }

  get name() { return this.#name; }
  get avatar() { return this.#avatar; }
  get ready() { return this.#ready; }
  get connected() { return this.#connected; }
  get eliminatedRound() { return this.#eliminatedRound; }
  getHealth() { return this.#health; }
  getPower() { return this.#power; }
  isAlive() { return this.#health > 0; }
  getStats() { return { ...this.#stats }; }

  setProfile({ name, avatar }) {
    this.#name = name;
    this.#avatar = avatar;
  }

  setReady(ready) { this.#ready = this.bot || ready === true; }
  setConnected(connected) { this.#connected = this.bot || connected === true; }
  setPower(power) { this.#power = this.isAlive() ? Math.min(30, points(power)) : 0; }

  heal(amount) {
    if (!this.isAlive()) return 0;
    const restored = Math.min(MAX_HEALTH - this.#health, points(amount));
    this.#health += restored;
    this.#stats.healed += restored;
    return restored;
  }

  addShield(amount) {
    if (this.isAlive()) this.#shield += points(amount);
    return this.#shield;
  }

  absorbDamage(amount) {
    const blocked = Math.min(this.#shield, points(amount));
    this.#shield -= blocked;
    this.#stats.blocked += blocked;
    return blocked;
  }

  takeDamage(amount) {
    const lost = Math.min(this.#health, points(amount));
    this.#health -= lost;
    return lost;
  }

  recordDamage(amount) { this.#stats.damage += points(amount); }
  recordUniqueAnswer() { this.#stats.uniqueAnswers++; }

  markEliminated(round) {
    if (!this.isAlive()) this.#eliminatedRound ??= round;
  }

  resetRound() {
    this.#power = 0;
    this.#shield = 0;
  }

  resetMatch() {
    this.resetRound();
    this.#health = MAX_HEALTH;
    this.#eliminatedRound = null;
    this.#stats = { damage: 0, blocked: 0, healed: 0, uniqueAnswers: 0 };
  }

  toPublic() {
    return {
      id: this.id, name: this.name, avatar: this.avatar, seat: this.seat, bot: this.bot,
      ready: this.ready, connected: this.connected, alive: this.isAlive(), health: this.getHealth(),
    };
  }
}
