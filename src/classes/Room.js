import { randomBytes, randomUUID } from 'node:crypto';
import { BlitzGame, BLITZ_RULES } from './BlitzGame.js';
import { Game } from './Game.js';
import { Player } from './Player.js';
import { QuestionManager } from './QuestionManager.js';

export const AVATARS = Object.freeze(['bandit', 'sheriff', 'outlaw', 'gunslinger', 'gambler', 'undertaker']);
const BOT_NAMES = ['Dusty', 'Sage', 'Cinder', 'Clover', 'Talon', 'Dusk'];
const SEATS = Array.from({ length: 6 }, (_, index) => index);
const CHAT_HISTORY = 50;
const CHAT_MAX_LENGTH = 200;
const CHAT_INTERVAL_MS = 1_000;

function defaultRoundLimit(mode) {
  return mode === 'blitz' ? BLITZ_RULES.maxRounds : null;
}

export const DAMAGE_MULTIPLIERS = Object.freeze([0.5, 1, 1.5, 2]);

function validateSettingsObject(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Invalid room settings.');
}

function roomSettings(mode, settings = {}) {
  if (mode !== 'classic' && mode !== 'blitz') throw new Error('Choose Classic or Blitz.');
  validateSettingsObject(settings);
  const { answerSeconds, maxPlayers = 6, roundLimit = defaultRoundLimit(mode),
    visibility = 'private', damageMultiplier = 1, zoneDamage = 0 } = settings;
  if (answerSeconds !== undefined && (!Number.isInteger(answerSeconds) || answerSeconds < 10 || answerSeconds > 90)) {
    throw new Error('Choose an answer time from 10 to 90 seconds.');
  }
  if (!Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > 6) throw new Error('Choose 2 to 6 players.');
  if (!(mode === 'classic' && roundLimit === null)
    && (!Number.isInteger(roundLimit) || roundLimit < 1 || roundLimit > 15)) {
    throw new Error('Choose 1 to 15 rounds.');
  }
  if (!['private', 'public', 'locked'].includes(visibility)) throw new Error('Choose Code Only, Public, or Locked.');
  if (!DAMAGE_MULTIPLIERS.includes(damageMultiplier)) throw new Error('Choose a damage modifier of 0.5×, 1×, 1.5× or 2×.');
  if (!Number.isInteger(zoneDamage) || zoneDamage < 0 || zoneDamage > 50) {
    throw new Error('Choose final zone damage from 1 to 50 HP, or turn it off.');
  }
  return Object.freeze({ answerSeconds, maxPlayers, roundLimit, visibility, damageMultiplier, zoneDamage });
}

export class Room {
  #entries = new Map();
  #hostId = null;
  #game = null;
  #mode;
  #settings;
  #questions;
  #gameOptions;
  #disconnectGraceMs;
  #onChange;
  #rematchVotes = new Set();
  #chat = [];
  #nextChatId = 1;

  constructor(code, { questions, gameOptions, disconnectGraceMs = 30_000, mode = 'classic', settings, onChange }) {
    this.code = code;
    this.#mode = mode;
    this.#settings = roomSettings(mode, settings);
    this.#questions = questions;
    this.#gameOptions = gameOptions;
    this.#disconnectGraceMs = disconnectGraceMs;
    this.#onChange = onChange;
  }

  get phase() { return this.#game?.phase ?? 'lobby'; }
  get empty() { return ![...this.#entries.values()].some(entry => !entry.player.bot); }

  publicLobby() {
    if (this.#settings.visibility !== 'public' || this.phase !== 'lobby'
      || !this.#hostId || this.#entries.size >= this.#settings.maxPlayers) return null;
    return { code: this.code, mode: this.#mode, host: this.#entries.get(this.#hostId).player.name,
      players: this.#entries.size, maxPlayers: this.#settings.maxPlayers };
  }

  #available() {
    return [...this.#entries.values()].map(entry => entry.player).filter(player => player.connected)
      .sort((a, b) => a.seat - b.seat);
  }

  #updateHost() {
    if (this.#entries.get(this.#hostId)?.player.connected) return;
    this.#hostId = this.#available().find(player => !player.bot)?.id ?? null;
  }

  #notify(playerId) { this.#onChange(this, playerId); }

  #ensureAvailableName(name, currentPlayerId) {
    if ([...this.#entries.values()].some(({ player }) =>
      player.id !== currentPlayerId && player.name.toLowerCase() === name.toLowerCase())) {
      throw new Error('That name is already in use in this room.');
    }
  }

  addPlayer({ name, avatar }, socketId) {
    if (this.phase !== 'lobby') throw new Error('That room is already playing.');
    if (socketId !== null && this.#entries.size && this.#settings.visibility === 'locked') {
      throw new Error('The host has locked this room.');
    }
    const roster = [...this.#entries.values()].map(entry => entry.player);
    if (roster.length >= this.#settings.maxPlayers) {
      throw new Error(this.#settings.maxPlayers === 6 ? 'This room already has six players.' : 'This room is full.');
    }
    this.#ensureAvailableName(name);
    const seat = SEATS.find(index => !roster.some(player => player.seat === index));
    const bot = socketId === null;
    const player = new Player({ id: randomUUID(), name, avatar, seat, bot });
    const token = bot ? null : randomBytes(24).toString('base64url');
    this.#entries.set(player.id, { player, token, socketId });
    this.#updateHost();
    return { player, token };
  }

  addBot(actor) {
    if (actor.id !== this.#hostId) throw new Error('Only the host can add practice opponents.');
    const used = new Set([...this.#entries.values()].map(entry => entry.player.name.toLowerCase()));
    const base = BOT_NAMES.find(name => !used.has(`bot ${name.toLowerCase()}`));
    const avatars = new Set(this.#available().map(player => player.avatar));
    this.addPlayer({ name: `Bot ${base ?? 'Ranger'}`, avatar: AVATARS.find(avatar => !avatars.has(avatar)) ?? AVATARS[0] }, null);
    this.#notify();
  }

  resume(token, socketId) {
    const entry = [...this.#entries.values()].find(candidate => candidate.token && candidate.token === token);
    if (!entry) throw new Error('This seat has expired. Join or create a room again.');
    const previous = entry.socketId;
    clearTimeout(entry.graceTimer);
    entry.graceTimer = null;
    entry.socketId = socketId;
    entry.player.setConnected(true);
    this.#updateHost();
    return { player: entry.player, token, previous };
  }

  getConnections() {
    return [...this.#entries.values()].filter(entry => entry.socketId)
      .map(({ player, socketId }) => ({ playerId: player.id, socketId }));
  }

  playerForSocket(playerId, socketId) {
    const entry = this.#entries.get(playerId);
    return entry?.socketId === socketId ? entry.player : null;
  }

  disconnect(player, socketId) {
    const entry = this.#entries.get(player.id);
    if (entry?.socketId !== socketId) return;
    player.setConnected(false);
    entry.socketId = null;
    this.#rematchVotes.delete(player.id);
    this.#updateHost();
    entry.graceTimer = setTimeout(() => this.removePlayer(player), this.#disconnectGraceMs);
    entry.graceTimer.unref();
    if (!this.#tryRematch()) this.#notify();
  }

  removePlayer(player) {
    const entry = this.#entries.get(player.id);
    if (!entry) return;
    clearTimeout(entry.graceTimer);
    this.#entries.delete(player.id);
    player.setConnected(false);
    this.#rematchVotes.delete(player.id);
    this.#updateHost();
    this.#game?.withdraw(player);
    if (!this.#tryRematch()) this.#notify();
  }

  setReady(player, ready) {
    if (this.phase !== 'lobby') throw new Error('The match has already started.');
    if (typeof ready !== 'boolean') throw new Error('Choose ready or not ready.');
    player.setReady(ready);
    this.#notify();
  }

  updateSettings(player, { mode = this.#mode, settings = {} }) {
    if (player.id !== this.#hostId) throw new Error('Only the host can change room settings.');
    if (this.phase !== 'lobby') throw new Error('Room settings can only change in the lobby.');
    validateSettingsObject(settings);

    const previous = { ...this.#settings };
    if (mode !== this.#mode && previous.roundLimit === defaultRoundLimit(this.#mode)) {
      previous.roundLimit = undefined;
    }
    const next = roomSettings(mode, { ...previous, ...settings });
    if (next.maxPlayers < this.#entries.size) throw new Error('Allow at least as many players as there are occupied seats.');

    this.#mode = mode;
    this.#settings = next;
    this.#notify();
  }

  updateProfile(player, profile) {
    if (this.phase !== 'lobby') throw new Error('Customize your cowboy before the match starts.');
    this.#ensureAvailableName(profile.name, player.id);
    player.setProfile(profile);
    this.#notify();
    return { profile };
  }

  postChat(player, text) {
    const entry = this.#entries.get(player.id);
    if (!entry?.socketId) throw new Error('Join a room first.');
    if (typeof text !== 'string' || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) {
      throw new Error('Enter a chat message on one line.');
    }
    const message = text.trim();
    if (!message || [...message].length > CHAT_MAX_LENGTH) {
      throw new Error(`Enter a chat message between 1 and ${CHAT_MAX_LENGTH} characters.`);
    }
    const now = performance.now();
    if (entry.lastChatAt !== undefined && now - entry.lastChatAt < CHAT_INTERVAL_MS) {
      throw new Error('Wait a second before sending another message.');
    }

    entry.lastChatAt = now;
    this.#chat.push({ id: this.#nextChatId++, playerId: player.id, name: player.name, text: message });
    if (this.#chat.length > CHAT_HISTORY) this.#chat.shift();
    this.#notify();
  }

  #canStart() {
    return this.phase === 'lobby' && this.#entries.get(this.#hostId)?.player.ready === true
      && this.#available().length >= 2;
  }

  start(player) {
    if (this.phase !== 'lobby') throw new Error('The match has already started.');
    if (player.id !== this.#hostId) throw new Error('Only the host can start the match.');
    if (!this.#canStart()) throw new Error('Ready up and invite at least one more cowboy.');
    this.#startMatch();
  }

  #startMatch() {
    // New matches fill from currently present players. Expired or offline seats no longer reserve a slot.
    this.#pruneOffline();
    this.#game?.dispose();
    this.#rematchVotes.clear();
    const Match = this.#mode === 'blitz' ? BlitzGame : Game;
    const { answerSeconds, roundLimit, damageMultiplier, zoneDamage } = this.#settings;
    this.#game = new Match(this.#available(), new QuestionManager(this.#questions, this.#gameOptions.random), {
      ...this.#gameOptions, maxRounds: roundLimit,
      ...(this.#mode === 'classic' && { damageMultiplier, zoneDamage }),
      times: { ...this.#gameOptions.times, ...(answerSeconds !== undefined && { question: answerSeconds * 1000 }) },
      onChange: playerId => this.#notify(playerId),
    });
    this.#game.startRound();
  }

  #pruneOffline() {
    for (const [id, { player, graceTimer }] of this.#entries) {
      if (player.connected) continue;
      clearTimeout(graceTimer);
      this.#entries.delete(id);
    }
  }

  submitAnswer(player, answer, round) {
    if (!this.#game) throw new Error('The match has not started.');
    return this.#game.submitAnswer(player, answer, round);
  }

  submitAction(player, decision, round) {
    if (!this.#game) throw new Error('The match has not started.');
    if (this.#mode === 'blitz') throw new Error('Blitz rounds are decided by your answers.');
    this.#game.submitAction(player, decision, round);
  }

  answersFor(playerId) {
    return this.#mode === 'blitz' ? this.#game?.answersFor(playerId) ?? [] : [];
  }

  #canRematch() {
    const available = this.#available();
    return this.phase === 'ended' && available.length >= 2 && available.some(player => !player.bot);
  }

  #tryRematch() {
    if (!this.#canRematch() || !this.#available().every(player => player.bot || this.#rematchVotes.has(player.id))) {
      return false;
    }
    this.#startMatch();
    return true;
  }

  voteRematch(player) {
    if (!this.#canRematch()) throw new Error('At least two cowboys are needed for a rematch.');
    this.#rematchVotes.add(player.id);
    if (!this.#tryRematch()) this.#notify();
  }

  returnToLobby() {
    if (this.phase !== 'ended') throw new Error('The match is still in progress.');
    this.#game.dispose();
    this.#game = null;
    this.#rematchVotes.clear();
    this.#pruneOffline();
    for (const player of this.#available()) {
      player.resetMatch();
      player.setReady(false);
    }
    this.#notify();
  }

  snapshot() {
    const match = this.#game?.snapshot();
    return {
      ...(match ?? {
        phase: 'lobby', round: 0, phaseStartedAt: null, endsAt: null, question: null, event: null, availableActions: [],
        answerReveal: null, moveReveal: null, resolution: null, winnerId: null, rankings: [],
        players: [...this.#entries.values()].map(({ player }) => ({
          ...player.toPublic(), answered: false, decided: false,
        })).sort((a, b) => a.seat - b.seat),
      }),
      mode: this.#mode,
      settings: { ...this.#settings, answerSeconds: this.#settings.answerSeconds ?? (this.#mode === 'blitz' ? 35 : 20) },
      blitz: this.#mode === 'blitz' ? match?.blitz ?? { maxRounds: this.#settings.roundLimit, ownAnswers: [], roundResults: null } : null,
      chat: [...this.#chat],
      code: this.code, hostId: this.#hostId, canStart: this.#canStart(),
      canRematch: this.#canRematch(), rematchVotes: [...this.#rematchVotes], serverNow: Date.now(),
    };
  }

  dispose() {
    this.#game?.dispose();
    for (const entry of this.#entries.values()) clearTimeout(entry.graceTimer);
    this.#entries.clear();
    this.#chat.length = 0;
  }
}
