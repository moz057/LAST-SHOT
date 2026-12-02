import { AudioManager } from './AudioManager.js';
import { GameRenderer } from './GameRenderer.js';

const AVATARS = [
  { id: 'bandit', title: 'Bandit', name: 'Red bandit' },
  { id: 'sheriff', title: 'Sheriff', name: 'Blue sheriff' },
  { id: 'outlaw', title: 'Outlaw', name: 'Green outlaw' },
  { id: 'gunslinger', title: 'Gunslinger', name: 'Yellow gunslinger' },
  { id: 'gambler', title: 'Gambler', name: 'Purple gambler' },
  { id: 'undertaker', title: 'Undertaker', name: 'Black-clad undertaker' }
];
const PHASE_NAMES = {
  countdown: 'Countdown', 'question-intro': 'New question', 'question-transfer': 'New question',
  question: 'Answer', reveal: 'Reveal', 'move-intro': 'Get ready', decision: 'Choose a move',
  'move-reveal': 'Revealing moves', resolution: 'The standoff', summary: 'Round results'
};
const STAGE_CUE_MODES = {
  countdown: 'countdown',
  'question-intro': 'question',
  'question-transfer': 'question-transfer',
  'move-intro': 'move',
};
const ANSWER_RATINGS = {
  legendary: 'Legendary Draw',
  solo: 'Lone Rider',
  shared: 'Posse Pick',
  invalid: 'Misfire',
  missing: 'No Draw',
};
const PROFILE_KEY = 'last-shot.profile';
const SESSION_KEY = 'last-shot.room';
const $ = (selector) => document.querySelector(selector);
const avatarPath = (id) => `/assets/characters/${AVATARS.some((avatar) => avatar.id === id) ? id : 'bandit'}.png`;
const savedProfile = readStorage('localStorage', PROFILE_KEY);
const profile = {
  name: typeof savedProfile?.name === 'string' ? savedProfile.name : '',
  avatar: AVATARS.some((avatar) => avatar.id === savedProfile?.avatar) ? savedProfile.avatar : 'bandit'
};
const screens = Object.fromEntries(['menu', 'lobby', 'game', 'end'].map((name) => [name, $(`#${name}-screen`)]));
const avatarButtons = new Map();
const hudNodes = new Map();
const audio = new AudioManager();
const canvas = element('canvas', 'stage-canvas');
canvas.width = 400;
canvas.height = 164;
canvas.setAttribute('aria-hidden', 'true');
const renderer = new GameRenderer(canvas, {
  onTarget: selectTarget, onSound: (cue) => audio.play(cue), onMoveEffect: applyMoveHealth,
});
let shownMoveAt;
const socket = globalThis.io();
const actionButtons = [...document.querySelectorAll('[data-action]')];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const busy = new Set();
let devMode = false;
let state = null;
let visibleScreen;
let toastTimer;
let selection = { kind: null, targetId: null };
let phaseClock = { at: 0, seconds: null };
let questionTransfer;

initialize();

function initialize() {
  paintWordmark();
  for (const avatar of AVATARS) {
    const button = element('button', 'avatar-choice');
    button.type = 'button';
    button.setAttribute('aria-label', avatar.name);
    button.title = avatar.name;
    button.append(avatarImage(avatar.id, 44), element('span', '', avatar.title));
    button.addEventListener('click', () => {
      profile.avatar = avatar.id;
      saveStorage('localStorage', PROFILE_KEY, profile);
      renderMenu();
    });
    avatarButtons.set(avatar.id, button);
    $('#avatar-picker').append(button);
  }
  $('#player-name').value = profile.name;
  bindDialogs();
  bindAudio();
  bindRoomControls();
  bindGameControls();
  bindSocket();
  render();
  setInterval(renderClock, 100);
}

function bindDialogs() {
  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-dialog]');
    const close = event.target.closest('[data-close]');
    if (trigger) {
      if (trigger.dataset.dialog === 'play-dialog') setText($('#play-error'), '');
      document.getElementById(trigger.dataset.dialog).showModal();
    }
    if (close) close.closest('dialog').close();
  });
  $('#home-button').addEventListener('click', requestLeave);
  for (const button of document.querySelectorAll('[data-leave]')) button.addEventListener('click', requestLeave);
  $('#confirm-leave').addEventListener('click', () => leaveRoom($('#leave-dialog')));
}

function bindAudio() {
  const settings = audio.settings;
  for (const channel of ['effects', 'music']) {
    const volume = $(`#${channel}-volume`);
    const mute = $(`#${channel}-muted`);
    volume.value = settings[channel] * 100;
    mute.checked = settings[`${channel}Muted`];
    volume.addEventListener('input', () => audio.setOption(channel, Number(volume.value) / 100));
    mute.addEventListener('change', () => audio.setOption(`${channel}Muted`, mute.checked));
  }
  document.addEventListener('pointerdown', () => audio.unlock(), { once: true, capture: true });
  document.addEventListener('keydown', () => audio.unlock(), { once: true, capture: true });
  document.addEventListener('click', async (event) => {
    if (!event.target.closest('button')) return;
    await audio.unlock();
    audio.play('button');
  }, { capture: true });
}

function bindRoomControls() {
  $('#play-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy.has('enter')) return;
    const name = $('#player-name').value.trim();
    const code = $('#join-code').value.trim().toUpperCase();
    const mode = event.submitter?.value === 'join' || (!event.submitter && code) ? 'join' : 'create';
    const error = $('#play-error');
    if (!name || (mode === 'join' && !code)) {
      setText(error, name ? 'Enter a room code to join.' : 'Enter a username.');
      (name ? $('#join-code') : $('#player-name')).focus();
      return;
    }
    setText(error, '');
    const reply = await perform('enter', `room:${mode}`, { code, name, avatar: profile.avatar });
    if (!reply.ok) return setText(error, reply.error);
    profile.name = name;
    saveStorage('localStorage', PROFILE_KEY, profile);
    if (reply.code && reply.token) saveStorage('sessionStorage', SESSION_KEY, { code: reply.code, token: reply.token });
    if ($('#play-dialog').open) $('#play-dialog').close();
    $('#join-code').value = '';
  });
  $('#join-code').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    $('#play-form').requestSubmit($('#play-form [value="join"]'));
  });
  $('#copy-code').addEventListener('click', copyCode);
  $('#ready-button').addEventListener('click', () => roomOperation('ready', 'lobby:ready', { ready: !selfPlayer()?.ready }));
  $('#start-button').addEventListener('click', () => roomOperation('start', 'lobby:start'));
  $('#bot-button').addEventListener('click', () => roomOperation('bot', 'lobby:addBot'));
  $('#rematch-button').addEventListener('click', () => roomOperation('rematch', 'match:rematch'));
  $('#return-lobby').addEventListener('click', () => roomOperation('lobby', 'match:lobby'));
}

function bindGameControls() {
  const answerInput = $('#answer-input');
  answerInput.addEventListener('input', clearAnswerError);
  $('#answer-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state?.phase !== 'question' || selfPlayer()?.answered || busy.has('answer') || phaseClock.seconds === 0) return;
    const answer = answerInput.value.trim();
    if (!answer) {
      showAnswerError('Enter an answer to lock it.');
      return;
    }
    const { code, round } = state;
    const reply = await perform('answer', 'match:answer', { answer, round });
    if (reply.ok) return;
    if (reply.errorCode !== 'invalid-answer') {
      notify(reply.error);
      return;
    }
    if (state?.phase === 'question' && state.code === code && state.round === round
      && answerInput.value.trim() === answer) {
      showAnswerError(reply.error);
    }
  });
  for (const button of actionButtons) {
    button.addEventListener('click', () => {
      selection = { kind: button.dataset.action, targetId: null };
      renderGame();
    });
  }
  $('#confirm-action').addEventListener('click', async () => {
    if (!canChoose() || !selection.kind || (selection.kind === 'shoot' && !selection.targetId)) return;
    const reply = await perform('action', 'match:action', { ...selection, round: state.round });
    if (!reply.ok) notify(reply.error);
  });
}

function clearAnswerError() {
  $('#answer-input').removeAttribute('aria-invalid');
  setText($('#answer-error'), '');
}

function showAnswerError(message) {
  const input = $('#answer-input');
  input.setAttribute('aria-invalid', 'true');
  setText($('#answer-error'), message);
  if (!document.querySelector('dialog[open]')) input.focus({ preventScroll: true });
  if (reducedMotion.matches) return;

  const field = $('#answer-field');
  field.getAnimations().forEach(animation => animation.cancel());
  field.animate(
    [0, -6, 5, -3, 2, 0].map(offset => ({ transform: `translateX(${offset}px)` })),
    { duration: 290, easing: 'ease-out' },
  );
}

function bindSocket() {
  socket.on('config', (config) => {
    devMode = Boolean(config.devMode);
    render();
  });
  socket.on('connect', async () => {
    render();
    const saved = readStorage('sessionStorage', SESSION_KEY);
    if (!saved?.code || !saved?.token) return;
    const reply = await perform('resume', 'room:resume', { code: saved.code, token: saved.token });
    if (!reply.ok && !reply.retryable) {
      clearRoom();
      notify(reply.error);
    }
  });
  socket.on('disconnect', () => {
    if (state) notify('Connection lost. Reconnecting to the room…');
    render();
  });
  socket.on('connect_error', render);
  socket.on('state', (snapshot) => {
    if (!snapshot) return clearRoom();
    const previous = state;
    const phaseChanged = previous?.phase !== snapshot.phase || previous?.round !== snapshot.round;
    if (previous?.round !== snapshot.round || previous?.code !== snapshot.code
      || snapshot.phase === 'lobby' || (snapshot.phase === 'question' && phaseChanged)) {
      selection = { kind: null, targetId: null };
      $('#answer-input').value = '';
      clearAnswerError();
    }
    state = snapshot;
    if (snapshot.phase !== 'move-reveal') shownMoveAt = undefined;
    const clientNow = performance.now();
    phaseClock = {
      at: snapshot.endsAt ? clientNow + snapshot.endsAt - snapshot.serverNow : 0,
      seconds: phaseChanged ? null : phaseClock.seconds,
    };
    if (snapshot.phase === 'question' && phaseChanged) audio.play('bell');
    render();
    // Each live row gets a cue. A reconnect can restore several rows at once.
    const previousReveal = previous?.answerReveal;
    const currentReveal = snapshot.answerReveal;
    if (!phaseChanged && previousReveal && currentReveal
      && currentReveal.entries.length === previousReveal.entries.length + 1) {
      audio.play('answer-reveal');
    }
    renderClock();
    if (phaseChanged) {
      const self = selfPlayer();
      let announcement = '';
      if (snapshot.phase === 'countdown') {
        announcement = snapshot.round === 1 ? 'Get ready. The match is starting.' : `Get ready for round ${snapshot.round}.`;
      } else if (snapshot.phase === 'question-intro') {
        announcement = snapshot.question.prompt;
      } else if (snapshot.phase === 'reveal') {
        announcement = 'Revealing answers one at a time.';
      } else if (snapshot.phase === 'move-intro' && self?.alive) {
        announcement = 'Make your move. Actions open in three seconds.';
      } else if (snapshot.phase === 'decision' && self?.alive && !self.decided) {
        announcement = 'Actions are open.';
      } else if (snapshot.phase === 'move-reveal') {
        announcement = 'Moves are locked. Revealing them one at a time.';
      }
      setText($('#phase-announcement'), announcement);
    }
  });
}

function render() {
  renderConnection();
  const nextScreen = !state ? 'menu' : state.phase === 'lobby' ? 'lobby' : state.phase === 'ended' ? 'end' : 'game';
  const screenChanged = nextScreen !== visibleScreen;
  if (screenChanged) {
    for (const [name, screen] of Object.entries(screens)) screen.hidden = name !== nextScreen;
    visibleScreen = nextScreen;
  }
  for (const button of $('#play-form').querySelectorAll('button[type="submit"]')) button.disabled = !socket.connected || busy.has('enter') || busy.has('resume');
  if (nextScreen === 'menu') renderMenu();
  if (nextScreen === 'lobby') renderLobby();
  if (nextScreen === 'game') renderGame();
  if (nextScreen === 'end') renderEnd();
  if (screenChanged && nextScreen === 'end') $('#end-title').focus({ preventScroll: true });
  if (screenChanged && nextScreen === 'lobby' && !$('#play-dialog').open) $('#lobby-title').focus({ preventScroll: true });
}

function renderMenu() {
  if (canvas.parentElement !== $('#menu-stage')) $('#menu-stage').prepend(canvas);
  renderer.setView({ mode: 'menu', avatar: profile.avatar });
  for (const [avatar, button] of avatarButtons) button.setAttribute('aria-pressed', String(avatar === profile.avatar));
}

function renderConnection() {
  const status = $('#connection-status');
  status.classList.toggle('online', socket.connected);
  status.classList.toggle('offline', !socket.connected);
  setText(status.lastElementChild, socket.connected ? 'Server connected' : socket.active ? 'Connecting' : 'Server unavailable');
}

function renderLobby() {
  const self = selfPlayer();
  const host = state.selfId === state.hostId;
  const roster = [...state.players].sort(bySeat);
  const present = roster.filter((player) => player.connected || player.bot).length;
  setText($('#room-code'), state.code);
  setText($('#room-count'), `${present}/6`);
  const rows = roster.map((player) => {
    const row = element('li', 'roster-row');
    const identity = element('div');
    const markers = [player.id === state.selfId && 'You', player.id === state.hostId && 'Host', player.bot && 'Practice bot'].filter(Boolean);
    identity.append(element('span', 'roster-name', player.name), element('small', 'roster-flags', markers.join(' · ')));
    const status = element('span', player.ready ? 'roster-state is-ready' : 'roster-state');
    setText(status, !player.connected && !player.bot ? 'Reconnecting' : player.ready ? 'Ready' : 'Not ready');
    row.append(avatarImage(player.avatar, 50), identity, status);
    return row;
  });
  $('#roster').replaceChildren(...rows);
  const ready = $('#ready-button');
  ready.disabled = !socket.connected || busy.has('ready') || !self;
  ready.setAttribute('aria-pressed', String(Boolean(self?.ready)));
  setText(ready, self?.ready ? 'Unready' : 'Ready Up');
  const start = $('#start-button');
  start.hidden = !host;
  start.disabled = !socket.connected || !state.canStart || busy.has('start');
  const bot = $('#bot-button');
  bot.hidden = !host || !devMode;
  bot.disabled = !socket.connected || roster.length >= 6 || busy.has('bot');
  const hint = host
    ? present < 2 ? 'Invite another cowboy to start.' : self?.ready ? 'Your room is ready to start.' : 'Ready up to start the game.'
    : 'The host starts the game.';
  setText($('#lobby-status'), hint);
}

function renderGame() {
  const self = selfPlayer();
  const gameStage = $('#game-stage');
  const cueMode = STAGE_CUE_MODES[state.phase];
  const revealing = Boolean(state.answerReveal);
  const move = state.moveReveal?.entries.at(-1);
  if (canvas.parentElement !== gameStage) gameStage.prepend(canvas);
  if (selection.targetId && !state.players.some((player) => player.id === selection.targetId && player.alive)) selection.targetId = null;
  const canTarget = canChoose() && selection.kind === 'shoot';
  renderer.setView({
    mode: 'game', players: state.players, selfId: state.selfId, targetId: canTarget ? selection.targetId : null,
    phase: state.phase, phaseStartedAt: state.phaseStartedAt, serverNow: state.serverNow,
    resolution: state.resolution, moveReveal: state.moveReveal,
    winnerId: state.winnerId, round: state.round, canTarget,
  });
  setText($('#round-label'), `Round ${state.round}`);
  setText($('#phase-label'), PHASE_NAMES[state.phase] ?? '');
  const heading = $('#question-text');
  setText(heading, state.question?.prompt ?? 'The standoff');
  heading.classList.toggle('question-in-arena', state.phase === 'question-intro');
  heading.classList.toggle('question-in-transfer', state.phase === 'question-transfer');
  $('#event-strip').hidden = !state.event;
  if (state.event) {
    setText($('#event-name'), state.event.name);
    setText($('#event-detail'), state.event.description);
  }
  $('#clock').hidden = !phaseClock.at || (state.phase !== 'question' && state.phase !== 'decision');
  gameStage.classList.toggle('is-revealing', revealing);
  gameStage.classList.toggle('showing-results', Boolean(state.resolution));
  $('#arena-hud').hidden = revealing;
  if (!revealing) renderHud(move);
  renderAnswerReveal(state.answerReveal);
  const questionOpen = state.phase === 'question' && self?.alive && !self.answered;
  const decisionOpen = state.phase === 'decision' && self?.alive && !self.decided;
  renderStageCue(cueMode);
  renderQuestionTransfer(heading);
  $('#game-console').hidden = Boolean(cueMode) || revealing;
  $('#answer-form').hidden = !questionOpen;
  $('#answer-button').disabled = !socket.connected || busy.has('answer') || phaseClock.seconds === 0;
  $('#decision-panel').hidden = !decisionOpen;
  if (decisionOpen) renderDecision(self);
  $('#phase-wait').hidden = questionOpen || decisionOpen;
  if (!cueMode && !revealing && !questionOpen && !decisionOpen) renderPhaseMessage(self, move);
  renderRecap();
}

function renderStageCue(mode) {
  const cue = $('#stage-cue');
  cue.hidden = !mode;
  if (cue.hidden) return;
  cue.dataset.mode = mode;
  const countingDown = mode === 'countdown';
  let title = state.question?.prompt ?? '';
  if (countingDown) title = state.round === 1 ? 'Get ready' : 'Next question';
  else if (mode === 'move') title = 'Make your move';
  setText($('#stage-cue-title'), title);
  $('#stage-countdown').hidden = !countingDown || phaseClock.seconds === 0;
}

function textBounds(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect();
}

function renderQuestionTransfer(heading) {
  if (state.phase !== 'question-transfer') {
    questionTransfer?.cancel();
    questionTransfer = undefined;
    return;
  }
  if (questionTransfer || !heading.animate || reducedMotion.matches) return;

  const duration = state.endsAt - state.phaseStartedAt;
  const elapsed = Math.max(0, duration - (phaseClock.at - performance.now()));
  if (elapsed >= duration) return;

  // Move the actual heading from the arena title's text position, so it lands in the same header used to answer.
  const source = $('#stage-cue-title');
  const from = textBounds(source);
  const to = textBounds(heading);
  const headingBox = heading.getBoundingClientRect();
  const scale = Number.parseFloat(getComputedStyle(source).fontSize) / Number.parseFloat(getComputedStyle(heading).fontSize);
  const offsetX = from.left + from.width / 2 - (to.left + to.width / 2);
  const offsetY = from.top + from.height / 2 - (to.top + to.height / 2);
  const transformOrigin = `${to.left + to.width / 2 - headingBox.left}px ${to.top + to.height / 2 - headingBox.top}px`;
  questionTransfer = heading.animate([
    { transform: `translate(${offsetX}px, ${offsetY}px) scale(${scale})`, transformOrigin },
    { transform: 'none', transformOrigin },
  ], { duration, easing: 'cubic-bezier(0.45, 0, 0.2, 1)' });
  questionTransfer.currentTime = elapsed;
}

function renderAnswerReveal(reveal) {
  const panel = $('#answer-reveal');
  const list = $('#answer-reveal-list');
  if (!reveal) {
    panel.hidden = true;
    if (list.childElementCount) list.replaceChildren();
    return;
  }

  const { entries, total } = reveal;
  panel.hidden = false;
  list.style.setProperty('--reveal-rows', total);
  setText($('#answer-reveal-order'), state.event?.id === 'blind-draw' ? 'Most unique first' : 'Highest points first');
  setText($('#answer-reveal-progress'), `${entries.length} / ${total}`);
  for (const entry of entries.slice(list.childElementCount)) {
    const player = state.players.find(candidate => candidate.id === entry.id);
    const row = element('li', 'reveal-entry');
    row.dataset.rating = entry.rating;
    const title = element('div');
    title.append(
      element('span', 'reveal-name', player.name),
      element('strong', 'reveal-answer', entry.answer ?? 'No answer'),
    );
    const meta = element('div', 'reveal-meta');
    if (entry.power !== null) meta.append(element('strong', 'reveal-power', `${entry.power} PP`));
    const match = entry.valid
      ? (entry.matchCount === 1 ? 'Only one' : `${entry.matchCount} players`)
      : (entry.answer === null ? 'Not submitted' : 'Not accepted');
    meta.append(
      element('strong', 'reveal-rating', ANSWER_RATINGS[entry.rating]),
      element('span', 'reveal-match', match),
    );
    row.append(avatarImage(player.avatar, 32), title, meta);
    list.prepend(row);
  }
}

function renderHud(move) {
  const list = $('#arena-hud');
  const players = [...state.players].sort(bySeat);
  list.style.setProperty('--mobile-cols', String(Math.min(3, players.length)));
  const activeIds = new Set(players.map((player) => player.id));
  for (const [id, member] of hudNodes) {
    if (activeIds.has(id)) continue;
    member.button.remove();
    hudNodes.delete(id);
  }
  const targetable = canChoose() && selection.kind === 'shoot';
  const reveal = state.moveReveal;
  const played = reveal?.entries.slice(0, shownMoveAt === reveal.revealedAt ? undefined : -1) ?? [];
  const healthByPlayer = new Map(played.filter(entry => Number.isFinite(entry.healthAfter))
    .map(entry => [entry.targetId ?? entry.id, entry.healthAfter]));
  players.forEach((player, index) => {
    let member = hudNodes.get(player.id);
    if (!member) {
      const button = element('button', 'combatant');
      button.type = 'button';
      const name = element('span', 'combatant-name');
      const hp = element('span', 'health-stat');
      const track = element('span', 'health-track');
      const fill = element('span', 'health-fill');
      const health = element('span');
      track.append(fill);
      hp.append(track, health);
      const extra = element('span', 'combatant-extra');
      const answer = element('span', 'answer-text');
      const power = element('span', 'power');
      extra.append(answer, power);
      button.append(name, hp, extra);
      button.addEventListener('click', () => selectTarget(player.id));
      member = { button, name, hp, health, answer, power, extra };
      hudNodes.set(player.id, member);
      list.append(button);
    }
    const { button, name, hp, extra, answer, power } = member;
    const isSelf = player.id === state.selfId;
    const allowed = Boolean(targetable && player.alive && !isSelf);
    button.style.setProperty('--slot-center', `${100 * (index + 1) / (players.length + 1)}%`);
    button.style.setProperty('--slot-width', `${100 / (players.length + 1) - 1}%`);
    button.disabled = !allowed;
    button.classList.toggle('local', isSelf);
    button.classList.toggle('eliminated', !player.alive);
    button.classList.toggle('targetable', allowed);
    button.classList.toggle('move-actor', player.id === move?.id);
    button.classList.toggle('move-target', player.id === move?.targetId);
    if (allowed) {
      button.setAttribute('aria-pressed', String(selection.targetId === player.id));
      button.setAttribute('aria-label', `Target ${player.name}, ${player.health} HP`);
    } else {
      button.removeAttribute('aria-pressed');
      button.removeAttribute('aria-label');
    }
    button.title = `${player.name}${isSelf ? ' (you)' : ''}${player.alive ? ` · ${player.health} HP` : ' · Eliminated'}`;
    setText(name, isSelf ? `${player.name} (you)` : player.name);
    hp.hidden = !player.alive;
    updateHealth(member, healthByPlayer.get(player.id) ?? player.health);
    const hasRevealed = Object.hasOwn(player, 'answer');
    const roundStatus = !player.alive ? '' : !player.connected && !player.bot ? 'Offline' : state.phase === 'question' ? player.answered ? 'Submitted' : 'Answering' : state.phase === 'decision' && !hasRevealed ? player.decided ? 'Locked' : 'Choosing' : '';
    const answerText = typeof player.answer === 'string' && player.answer ? player.answer : hasRevealed ? 'No answer' : roundStatus;
    extra.hidden = !answerText;
    setText(answer, answerText);
    answer.title = answerText;
    setText(power, typeof player.power === 'number' ? `${player.power} PP` : '');
  });
}

function updateHealth(member, health) {
  if (!member) return;
  member.button.style.setProperty('--health', `${health}%`);
  setText(member.health, `${health} HP`);
}

function applyMoveHealth(move) {
  shownMoveAt = move.revealedAt;
  updateHealth(hudNodes.get(move.targetId ?? move.id), move.healthAfter);
}

function renderDecision(self) {
  const blind = typeof self.power !== 'number';
  const damage = self.power * (state.event?.id === 'high-noon' ? 2 : 1);
  const healing = Math.floor(self.power * .75);
  const protection = Math.floor(self.power * 1.5);
  const previews = {
    shoot: blind ? 'Damage hidden' : `${damage} damage`,
    drink: blind ? 'Healing hidden' : `+${healing} HP`,
    cover: blind ? 'Protection hidden' : `${protection} protection`
  };
  for (const button of actionButtons) {
    const kind = button.dataset.action;
    const open = state.availableActions.includes(kind);
    button.disabled = !open || !canChoose();
    button.setAttribute('aria-pressed', String(selection.kind === kind));
    setText(button.querySelector('small'), open ? previews[kind] : 'Unavailable');
  }
  const target = state.players.find((player) => player.id === selection.targetId);
  $('#confirm-action').disabled = !canChoose() || !selection.kind || (selection.kind === 'shoot' && !target);
  const message = selection.kind === 'shoot'
    ? target ? `Targeting ${target.name}` : 'Select a cowboy to target.'
    : blind ? 'Blind Draw keeps your points hidden until the standoff.' : `You earned ${self.power} Power Points.`;
  setText($('#decision-hint'), message);
}

function renderPhaseMessage(self, move) {
  let message;
  let icon = 'badge';
  if (move) {
    const actor = state.players.find(player => player.id === move.id).name;
    const target = state.players.find(player => player.id === move.targetId)?.name;
    const actions = {
      shoot: ['revolver', `${actor} shoots at ${target}.${move.reactWithCover ? ` ${target} takes cover.` : ''}`],
      drink: ['tonic', `${actor} drinks tonic.`],
      cover: ['barrel', `${actor} takes cover.`],
    };
    [icon, message] = actions[move.kind];
  } else if (state.phase === 'move-reveal') message = 'Moves are locked.';
  else if (state.phase === 'resolution') message = 'Actions are resolving.';
  else if (state.phase === 'summary') message = 'Round complete.';
  else if (self && !self.alive) {
    icon = 'skull';
    message = 'You’re spectating the standoff.';
  } else if (state.phase === 'question') message = 'Answer locked. Waiting for the other cowboys…';
  else message = 'Action locked. Waiting for the other cowboys…';
  const image = $('#phase-icon');
  if (!image.src.endsWith(`/${icon}.png`)) image.src = `/assets/items/${icon}.png`;
  setText($('#phase-message'), message);
}

function renderRecap() {
  const list = $('#round-recap');
  list.hidden = state.phase !== 'summary' || !state.resolution;
  if (list.hidden) return;
  const fragments = state.resolution.players.map((result) => {
    const player = state.players.find((candidate) => candidate.id === result.id);
    const details = [];
    if (result.healed) details.push(`+${result.healed} HP`);
    if (result.blocked) details.push(`${result.blocked} blocked`);
    if (result.damage) details.push(`${result.damage} damage taken`);
    if (result.storm) details.push(`${result.storm} standoff damage`);
    if (result.eliminated) details.push('eliminated');
    return details.length ? element('li', '', `${player?.name ?? 'Cowboy'} · ${details.join(' · ')}`) : null;
  }).filter(Boolean);
  if (!fragments.length) fragments.push(element('li', '', 'No HP changed this round.'));
  list.replaceChildren(...fragments);
}

function renderEnd() {
  const winner = state.players.find((player) => player.id === state.winnerId);
  if (canvas.parentElement !== $('#end-stage')) $('#end-stage').prepend(canvas);
  renderer.setView({ mode: 'end', players: state.players, selfId: state.selfId, phase: state.phase, resolution: state.resolution, winnerId: state.winnerId, round: state.round });
  setText($('#end-title'), winner ? `${winner.name} wins!` : 'It’s a Draw');
  setText($('#end-detail'), winner ? 'Last cowboy standing' : 'No cowboy survived the final standoff.');
  const rankings = state.rankings.map((ranking) => {
    const row = element('tr');
    const cowboy = element('td');
    const identity = element('span', 'rank-cowboy');
    identity.append(avatarImage(ranking.avatar, 30), element('span', '', ranking.name));
    cowboy.append(identity);
    const stats = ['damage', 'blocked', 'healed', 'uniqueAnswers'].map((key) => element('td', '', String(ranking.stats[key])));
    row.append(element('td', '', String(ranking.place)), cowboy, ...stats);
    return row;
  });
  $('#results-body').replaceChildren(...rankings);
  const highest = Math.max(0, ...state.rankings.map((ranking) => ranking.stats.uniqueAnswers));
  const names = state.rankings.filter((ranking) => ranking.stats.uniqueAnswers === highest).map((ranking) => ranking.name);
  setText($('#unique-award'), highest ? `Most unique answers · ${new Intl.ListFormat('en').format(names)} (${highest})` : '');
  const voted = state.rematchVotes.includes(state.selfId);
  const rematch = $('#rematch-button');
  rematch.disabled = voted || !state.canRematch || !socket.connected || busy.has('rematch');
  setText(rematch, voted ? 'Vote Locked' : 'Play Again');
  $('#return-lobby').disabled = !socket.connected || busy.has('lobby');
  const humanCount = state.players.filter((player) => player.connected && !player.bot).length;
  setText($('#rematch-status'), !state.canRematch ? 'At least two connected participants are needed for a rematch.' : `${state.rematchVotes.length} of ${humanCount} players voted for a rematch.`);
}

function renderClock() {
  if (!state || !phaseClock.at) return;
  const now = performance.now();
  const countingDown = state.phase === 'countdown';
  if (!countingDown && $('#clock').hidden) return;
  const seconds = Math.max(0, Math.ceil((phaseClock.at - now) / 1000));
  if (seconds === phaseClock.seconds) return;
  phaseClock.seconds = seconds;
  if (seconds > 0 && seconds <= 5) audio.play('tick');
  if (countingDown) {
    const digit = $('#stage-countdown');
    digit.hidden = seconds === 0;
    setText(digit, String(seconds));
    return;
  }
  setText($('#clock-value'), String(seconds));
  $('#clock').classList.toggle('urgent', seconds <= 5);
  if (seconds === 0) {
    if (state.phase === 'question') $('#answer-button').disabled = true;
    if (state.phase === 'decision') renderGame();
  }
}

function canChoose() {
  const self = selfPlayer();
  return state?.phase === 'decision' && self?.alive && !self.decided && socket.connected && !busy.has('action') && phaseClock.seconds !== 0;
}

function selectTarget(id) {
  if (!canChoose() || selection.kind !== 'shoot' || id === state.selfId || !state.players.some((player) => player.id === id && player.alive)) return;
  selection.targetId = id;
  renderGame();
}

function selfPlayer() { return state?.players.find((player) => player.id === state.selfId); }
function bySeat(a, b) { return a.seat - b.seat; }

function requestLeave() {
  if (!state) return;
  if (state.phase !== 'lobby' && state.phase !== 'ended') $('#leave-dialog').showModal();
  else leaveRoom();
}

async function leaveRoom(dialog) {
  if (busy.has('leave')) return;
  if (!socket.connected) {
    if (dialog?.open) dialog.close();
    clearRoom();
    return;
  }
  const reply = await perform('leave', 'room:leave', {});
  if (!reply.ok) return notify(reply.error);
  if (dialog?.open) dialog.close();
  clearRoom();
}

function clearRoom() {
  saveStorage('sessionStorage', SESSION_KEY, null);
  state = null;
  render();
}

async function roomOperation(key, event, payload = {}) {
  if (busy.has(key)) return;
  const reply = await perform(key, event, payload);
  if (!reply.ok) notify(reply.error);
}

async function perform(key, event, payload) {
  if (!socket.connected) return { ok: false, error: 'The server is disconnected. Try again when it reconnects.', retryable: true };
  busy.add(key);
  render();
  try {
    return await new Promise((resolve) => {
      socket.timeout(6500).emit(event, payload, (error, reply) => {
        if (error || !reply) resolve({ ok: false, error: 'The server took too long to respond. Please try again.', retryable: true });
        else resolve(reply);
      });
    });
  } finally {
    busy.delete(key);
    render();
  }
}

async function copyCode() {
  if (!state) return;
  if (typeof navigator.clipboard?.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(state.code);
      notify('Room code copied.');
      return;
    } catch { /* LAN connections can use a selected text field instead. */ }
  }
  const input = element('textarea');
  input.value = state.code;
  input.setAttribute('readonly', '');
  input.className = 'visually-hidden';
  document.body.append(input);
  input.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { /* Manual copy remains available. */ }
  input.remove();
  $('#copy-code').focus();
  if (copied) notify('Room code copied.');
  else {
    const range = document.createRange();
    range.selectNodeContents($('#room-code'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    notify('Room code selected. Use your device’s copy command.');
  }
}

function notify(message) {
  const toast = $('#toast');
  setText(toast, message);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4800);
}

function element(tag, className = '', text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function avatarImage(id, size) {
  const image = element('img');
  image.src = avatarPath(id);
  image.alt = '';
  image.width = size;
  image.height = size;
  image.decoding = 'async';
  return image;
}

function readStorage(storage, key) {
  try { return JSON.parse(globalThis[storage].getItem(key)); } catch { return null; }
}

function saveStorage(storage, key, value) {
  try {
    if (value === null) globalThis[storage].removeItem(key);
    else globalThis[storage].setItem(key, JSON.stringify(value));
  } catch { /* The game remains usable if the browser disables storage. */ }
}

function paintWordmark() {
  const mark = $('#wordmark');
  const context = mark.getContext('2d');
  if (!context) return;
  const glyphs = {
    L: ['#####....', '.###.....', '.###.....', '.###.....', '.###.....', '.###...##', '.###...##', '#########', '#########'],
    A: ['..#####..', '.#######.', '###...###', '###...###', '#########', '#########', '###...###', '###...###', '###...###'],
    S: ['.########', '###...###', '###......', '####.....', '.#######.', '.....####', '......###', '###...###', '########.'],
    T: ['#########', '#########', '##.###.##', '...###...', '...###...', '...###...', '...###...', '..#####..', '..#####..'],
    H: ['###...###', '###...###', '###...###', '###...###', '#########', '#########', '###...###', '###...###', '###...###'],
    O: ['.#######.', '#########', '###...###', '###...###', '###...###', '###...###', '###...###', '#########', '.#######.']
  };
  const paintWord = (word, top) => {
    const pixels = [];
    [...word].forEach((letter, index) => glyphs[letter].forEach((row, y) => {
      [...row].forEach((pixel, x) => { if (pixel === '#') pixels.push([3 + index * 10 + x, top + y, y]); });
    }));
    context.fillStyle = '#1d110e';
    for (const [x, y] of pixels) context.fillRect(x - 1, y, 4, 5);
    context.fillStyle = '#a85431';
    for (const [x, y] of pixels) context.fillRect(x, y + 2, 2, 2);
    context.fillStyle = '#2a1915';
    for (const [x, y] of pixels) context.fillRect(x - 1, y - 1, 3, 3);
    for (const [x, y, row] of pixels) {
      context.fillStyle = row < 2 ? '#fff0b9' : row < 6 ? '#fbd280' : '#eeb062';
      context.fillRect(x, y, 1, 1);
    }
  };
  paintWord('LAST', 1);
  paintWord('SHOT', 13);
}
