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
  rarest: 'Rarest Solo',
  solo: 'Lone Rider',
  shared: 'Posse Pick',
  invalid: 'Misfire',
  missing: 'No Draw',
};
const PROFILE_KEY = 'last-shot.profile';
const SESSION_KEY = 'last-shot.room';
const ROOM_CODE = /^[A-Z2-9]{6}$/;
const DEFAULT_ZONE_DAMAGE = 10;
const MODE_DEFAULTS = {
  classic: { answerSeconds: 20, roundLimit: null },
  blitz: { answerSeconds: 35, roundLimit: 5 },
};
const VISIBILITY_LABELS = { public: 'Public', private: 'Code only', locked: 'Locked' };
const VISIBILITY_HELP = {
  public: 'Players can find your room in the public lobby list.',
  private: 'Share an invite link or room code with your friends.',
  locked: 'Current players can reconnect. New seats are reserved for practice bots.',
};
const $ = (selector) => document.querySelector(selector);
const avatarPath = (id) => `/assets/characters/${AVATARS.some((avatar) => avatar.id === id) ? id : 'bandit'}.png`;
const savedProfile = readStorage('localStorage', PROFILE_KEY);
const profile = {
  name: typeof savedProfile?.name === 'string' ? savedProfile.name : '',
  avatar: AVATARS.some((avatar) => avatar.id === savedProfile?.avatar) ? savedProfile.avatar : 'bandit'
};
const screens = Object.fromEntries(['menu', 'lobby', 'game', 'end'].map((name) => [name, $(`#${name}-screen`)]));
const hudNodes = new Map();
const renderedBlitzResults = new WeakMap();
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
let state = null;
let visibleScreen;
let toastTimer;
let selection = { kind: null, targetId: null };
let phaseClock = { at: 0, seconds: null };
let questionTransfer;
let chatRoomCode = null;
let chatCollapsed = readStorage('localStorage', 'last-shot-chat-hidden') ?? matchMedia('(max-width: 880px)').matches;
let renderedChatId = 0;
let lobbyEditor;
let draftAvatar;
const avatarButtons = addAvatarChoices($('#avatar-picker'), avatar => {
  profile.avatar = avatar;
  saveStorage('localStorage', PROFILE_KEY, profile);
  renderMenu();
});
const lobbyAvatarButtons = addAvatarChoices($('#lobby-avatar-picker'), avatar => {
  draftAvatar = avatar;
  selectAvatar(lobbyAvatarButtons, draftAvatar);
});

initialize();

function initialize() {
  paintWordmark();
  $('#player-name').value = profile.name;
  bindDialogs();
  bindAudio();
  bindRoomControls();
  bindLobbySettings();
  bindLobbyProfile();
  bindChat();
  bindGameControls();
  bindSocket();
  render();
  const inviteCode = new URLSearchParams(location.search).get('room')?.toUpperCase();
  if (ROOM_CODE.test(inviteCode ?? '') && !readStorage('sessionStorage', SESSION_KEY)) $('#join-code').value = inviteCode;
  setInterval(renderClock, 100);
}

function addAvatarChoices(picker, onSelect) {
  const buttons = new Map();
  for (const avatar of AVATARS) {
    const button = element('button', 'avatar-choice');
    button.type = 'button';
    button.setAttribute('aria-label', avatar.name);
    button.title = avatar.name;
    button.append(avatarImage(avatar.id, 44), element('span', '', avatar.title));
    button.addEventListener('click', () => onSelect(avatar.id));
    buttons.set(avatar.id, button);
    picker.append(button);
  }
  return buttons;
}

function selectAvatar(buttons, selected) {
  for (const [avatar, button] of buttons) {
    button.setAttribute('aria-pressed', String(avatar === selected));
  }
}

function bindDialogs() {
  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-dialog]');
    const close = event.target.closest('[data-close]');
    if (trigger) document.getElementById(trigger.dataset.dialog).showModal();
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
  $('#create-room').addEventListener('click', () => enterRoom('create'));
  $('#room-entry-form').addEventListener('submit', event => {
    event.preventDefault();
    enterRoom('join');
  });
  $('#room-entry-form').addEventListener('input', event => {
    event.target.removeAttribute('aria-invalid');
    setText($('#entry-error'), '');
  });
  $('#browse-rooms').addEventListener('click', () => {
    const open = $('#public-rooms').hidden;
    setRoomFinder(open);
    if (open) refreshPublicRooms();
  });
  $('#copy-code').addEventListener('click', copyInvite);
  $('#ready-button').addEventListener('click', () => roomOperation('ready', 'lobby:ready', { ready: !selfPlayer()?.ready }));
  $('#start-button').addEventListener('click', startLobbyMatch);
  $('#bot-button').addEventListener('click', () => roomOperation('bot', 'lobby:addBot'));
  $('#rematch-button').addEventListener('click', () => roomOperation('rematch', 'match:rematch'));
  $('#return-lobby').addEventListener('click', () => roomOperation('lobby', 'match:lobby'));
}

async function enterRoom(operation) {
  if (state || busy.has('enter') || busy.has('resume')) return;
  const nameInput = $('#player-name');
  const codeInput = $('#join-code');
  const error = $('#entry-error');
  const name = nameInput.value.trim();
  const code = codeInput.value.trim().toUpperCase();
  nameInput.removeAttribute('aria-invalid');
  codeInput.removeAttribute('aria-invalid');
  if (!name || (operation === 'join' && !ROOM_CODE.test(code))) {
    const invalid = name ? codeInput : nameInput;
    setText(error, name ? 'Enter a six-character room code.' : 'Enter your nickname.');
    invalid.setAttribute('aria-invalid', 'true');
    invalid.focus();
    return;
  }

  setText(error, '');
  const payload = { name, avatar: profile.avatar, ...(operation === 'join' && { code }) };
  const reply = await perform('enter', `room:${operation}`, payload);
  if (!reply.ok) {
    setText(error, reply.error);
    return;
  }
  Object.assign(profile, { name, avatar: payload.avatar });
  saveStorage('localStorage', PROFILE_KEY, profile);
  if (reply.code && reply.token) saveStorage('sessionStorage', SESSION_KEY, { code: reply.code, token: reply.token });
  setRoomFinder(false);
  codeInput.value = '';
}

function setRoomFinder(open) {
  $('#public-rooms').hidden = !open;
  $('#browse-rooms').setAttribute('aria-expanded', String(open));
}

async function refreshPublicRooms() {
  if (!socket.connected || busy.has('browse')) return;
  const count = $('#public-room-count');
  const list = $('#public-room-list');
  const status = $('#public-room-status');
  list.replaceChildren();
  setText(status, 'Looking for rooms…');
  const reply = await perform('browse', 'lobbies:list', {});
  count.hidden = !reply.ok;
  if (!reply.ok) {
    setText(status, reply.error);
    return;
  }
  setText(count, `${reply.lobbies.length === 32 ? '32+' : reply.lobbies.length} open`);
  setText(status, reply.lobbies.length ? '' : 'No public rooms have open seats.');
  for (const lobby of reply.lobbies) {
    const row = element('li');
    const label = element('div');
    const mode = lobby.mode === 'blitz' ? 'Blitz' : 'Classic';
    label.append(element('strong', '', lobby.host), element('small', '', `${mode} · ${lobby.players}/${lobby.maxPlayers}`));
    const join = element('button', 'pixel-button compact', 'Join');
    join.type = 'button';
    join.setAttribute('aria-label', `Join ${lobby.host}’s ${mode} room`);
    join.addEventListener('click', () => {
      $('#join-code').value = lobby.code;
      enterRoom('join');
    });
    row.append(label, join);
    list.append(row);
  }
}

function bindLobbySettings() {
  const fields = $('#room-settings-editor');
  fields.addEventListener('input', ({ target }) => {
    const editor = lobbyEditor;
    if (!editor) return;
    editor.revision++;
    clearTimeout(editor.timer);
    if (!editor.pending) setText($('#room-settings-status'), '');
    renderLobby();
    if (target.type === 'number') editor.timer = setTimeout(saveLobbySettings, 300);
    else saveLobbySettings();
  });
  fields.addEventListener('change', ({ target }) => {
    if (target.type === 'number') saveLobbySettings();
  });
}

async function saveLobbySettings() {
  const editor = lobbyEditor;
  if (!editor) return false;
  clearTimeout(editor.timer);
  if (editor.pending) return editor.pending;
  editor.pending = persistLobbySettings(editor);
  try {
    return await editor.pending;
  } finally {
    editor.pending = undefined;
  }
}

async function persistLobbySettings(editor) {
  const status = $('#room-settings-status');
  while (lobbyEditor === editor && socket.connected && !busy.has('resume')) {
    const error = lobbySettingsError();
    if (error) {
      setText(status, error);
      return false;
    }

    const draft = roomSettingsDraft();
    if (draft.mode === state.mode && Object.keys(draft.settings).every(key => draft.settings[key] === state.settings[key])) {
      if (editor.revision !== editor.savedRevision) setText(status, 'Room settings saved.');
      editor.savedRevision = editor.revision;
      return true;
    }

    const { revision } = editor;
    const socketId = socket.id;
    setText(status, 'Saving room settings…');
    const reply = await perform('settings', 'lobby:settings', draft);
    if (lobbyEditor !== editor) return false;
    if (!reply.ok && revision === editor.revision && !(reply.retryable && socket.id && socket.id !== socketId)) {
      setText(status, reply.error);
      return false;
    }
  }
  return false;
}

async function startLobbyMatch() {
  const editor = lobbyEditor;
  if (state?.canStart && await saveLobbySettings() && lobbyEditor === editor) {
    await roomOperation('start', 'lobby:start');
  }
}

function lobbySettingsError() {
  if (!$('#room-time').validity.valid) return 'Choose an answer time from 10 to 90 seconds.';
  if (!$('#room-rounds').validity.valid) return 'Choose 1 to 15 rounds.';
  if (!$('#room-zone-damage').validity.valid) return 'Choose final zone damage from 1 to 50 HP.';
  if (Number($('#room-max').value) < state.players.length) return 'Allow at least as many players as there are occupied seats.';
  return '';
}

function roomSettingsDraft() {
  const mode = $('#room-settings-editor input[name="gameMode"]:checked').value;
  const time = $('#room-time');
  const rounds = $('#room-rounds');
  return { mode, settings: {
    answerSeconds: time.value ? time.valueAsNumber : MODE_DEFAULTS[mode].answerSeconds,
    roundLimit: rounds.value ? rounds.valueAsNumber : MODE_DEFAULTS[mode].roundLimit,
    maxPlayers: Number($('#room-max').value), visibility: $('#room-visibility').value,
    damageMultiplier: Number($('#room-damage').value),
    zoneDamage: $('#room-zone').checked ? ($('#room-zone-damage').value ? $('#room-zone-damage').valueAsNumber : DEFAULT_ZONE_DAMAGE) : 0,
  } };
}

function clearLobbyEditor() {
  clearTimeout(lobbyEditor?.timer);
  lobbyEditor = undefined;
}

function renderLobbySettings(host) {
  $('#lobby-setup').hidden = !host;
  if (!host) {
    clearLobbyEditor();
    return '';
  }

  const { code, selfId, mode, settings, players } = state;
  const editorKey = `${code}:${selfId}`;
  if (lobbyEditor?.key !== editorKey) {
    clearLobbyEditor();
    lobbyEditor = { key: editorKey, revision: 0, savedRevision: 0 };
  }
  const { answerSeconds, roundLimit, maxPlayers, visibility, damageMultiplier, zoneDamage = 0 } = settings;
  const snapshotKey = [mode, answerSeconds, roundLimit, maxPlayers, visibility, damageMultiplier, zoneDamage].join(':');
  if (lobbyEditor.revision === lobbyEditor.savedRevision && lobbyEditor.snapshotKey !== snapshotKey) {
    const defaults = MODE_DEFAULTS[mode];
    $(`#room-settings-editor input[name="gameMode"][value="${mode}"]`).checked = true;
    $('#room-time').value = answerSeconds === defaults.answerSeconds ? '' : answerSeconds;
    $('#room-rounds').value = roundLimit === defaults.roundLimit ? '' : roundLimit ?? '';
    $('#room-max').value = maxPlayers;
    $('#room-visibility').value = visibility;
    $('#room-damage').value = String(damageMultiplier ?? 1);
    $('#room-zone').checked = zoneDamage > 0;
    $('#room-zone-damage').value = zoneDamage > 0 && zoneDamage !== DEFAULT_ZONE_DAMAGE ? zoneDamage : '';
    setText($('#room-settings-status'), 'Changes save automatically.');
  }
  lobbyEditor.snapshotKey = snapshotKey;

  const draft = roomSettingsDraft();
  const defaults = MODE_DEFAULTS[draft.mode];
  $('#room-time').placeholder = defaults.answerSeconds;
  $('#room-rounds').placeholder = defaults.roundLimit ?? 'No limit';
  for (const field of document.querySelectorAll('[data-classic-only]')) field.hidden = draft.mode !== 'classic';
  $('#room-zone-damage').disabled = !$('#room-zone').checked;
  setText($('#room-visibility-help'), VISIBILITY_HELP[draft.settings.visibility]);
  for (const option of $('#room-max').options) option.disabled = Number(option.value) < players.length;
  $('#room-settings-fields').disabled = !socket.connected || busy.has('resume') || busy.has('start');
  return lobbySettingsError();
}

function bindLobbyProfile() {
  const form = $('#lobby-profile-form');
  const nameInput = $('#lobby-player-name');
  const error = $('#lobby-profile-error');
  $('#customize-cowboy').addEventListener('click', () => {
    if (!form.hidden) return closeCowboyEditor(true);
    const self = selfPlayer();
    if (!self) return;
    nameInput.value = self.name;
    draftAvatar = self.avatar;
    selectAvatar(lobbyAvatarButtons, draftAvatar);
    setText(error, '');
    form.hidden = false;
    $('#customize-cowboy').setAttribute('aria-expanded', 'true');
    nameInput.focus();
  });
  $('#cancel-cowboy').addEventListener('click', () => closeCowboyEditor(true));
  nameInput.addEventListener('input', () => setText(error, ''));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (state?.phase !== 'lobby' || busy.has('profile') || busy.has('resume')) return;
    const name = nameInput.value.trim();
    if (!name) {
      setText(error, 'Enter a username.');
      nameInput.focus();
      return;
    }
    const { code } = state;
    const reply = await perform('profile', 'lobby:profile', { name, avatar: draftAvatar });
    if (reply.ok) {
      Object.assign(profile, reply.profile);
      saveStorage('localStorage', PROFILE_KEY, profile);
      $('#player-name').value = profile.name;
    }
    if (state?.code !== code || state.phase !== 'lobby') return;
    const restoreFocus = form.contains(document.activeElement) || document.activeElement === document.body;
    if (reply.ok) closeCowboyEditor(restoreFocus);
    else {
      setText(error, reply.error);
      if (restoreFocus) nameInput.focus();
    }
  });
}

function closeCowboyEditor(focus = false) {
  $('#lobby-profile-form').hidden = true;
  const button = $('#customize-cowboy');
  button.setAttribute('aria-expanded', 'false');
  if (focus) button.focus();
}

function bindGameControls() {
  const answerInput = $('#answer-input');
  answerInput.addEventListener('input', clearAnswerError);
  $('#answer-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!canAnswer()) return;
    const answer = answerInput.value.trim();
    const blitz = state.mode === 'blitz';
    if (!answer) {
      showAnswerError(blitz ? 'Enter an answer to submit it.' : 'Enter an answer to lock it.');
      return;
    }
    const { code, round } = state;
    const reply = await perform('answer', 'match:answer', { answer, round });
    const sameQuestion = state?.phase === 'question' && state.code === code && state.round === round;
    const sameAnswer = answerInput.value.trim() === answer;
    if (reply.ok) {
      if (reply.corrected) notify(`Autocorrected “${answer}” to ${reply.answer}.`);
      if (blitz && sameQuestion && sameAnswer) {
        answerInput.value = '';
        clearAnswerError();
        if (!document.querySelector('dialog[open]')
          && [document.body, answerInput, $('#answer-button')].includes(document.activeElement)) {
          answerInput.focus({ preventScroll: true });
        }
      }
      return;
    }
    if (!blitz && reply.errorCode !== 'invalid-answer') {
      notify(reply.error);
      return;
    }
    if (sameQuestion && sameAnswer) showAnswerError(reply.error);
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

function bindChat() {
  const input = $('#chat-input');
  const error = $('#chat-error');
  const form = $('#chat-form');
  $('#chat-toggle').addEventListener('click', () => {
    chatCollapsed = !chatCollapsed;
    saveStorage('localStorage', 'last-shot-chat-hidden', chatCollapsed);
    renderChat();
    if (!chatCollapsed) $('#chat-log').scrollTop = $('#chat-log').scrollHeight;
  });
  input.addEventListener('input', () => {
    input.removeAttribute('aria-invalid');
    setText(error, '');
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!state || !socket.connected || busy.has('chat') || busy.has('resume')) return;
    const { code } = state;
    const text = input.value.trim();
    if (!text || [...text].length > 200) {
      input.setAttribute('aria-invalid', 'true');
      setText(error, text ? 'Keep your message to 200 characters.' : 'Enter a message to send.');
      input.focus();
      return;
    }
    const reply = await perform('chat', 'chat:send', { text });
    if (state?.code !== code || input.value.trim() !== text) return;
    if (reply.ok) input.value = '';
    else {
      input.setAttribute('aria-invalid', 'true');
      setText(error, reply.error);
    }
    if (!document.querySelector('dialog[open]') && (form.contains(document.activeElement) || document.activeElement === document.body)) {
      input.focus({ preventScroll: true });
    }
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
  socket.on('connect', async () => {
    render();
    const saved = readStorage('sessionStorage', SESSION_KEY);
    if (!saved?.code || !saved?.token) {
      refreshPublicRooms();
      return;
    }
    const reply = await perform('resume', 'room:resume', { code: saved.code, token: saved.token });
    if (reply.ok && lobbyEditor && lobbyEditor.revision !== lobbyEditor.savedRevision) {
      saveLobbySettings();
    } else if (!reply.ok && !reply.retryable) {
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
    const phaseChanged = previous?.phase !== snapshot.phase || previous?.round !== snapshot.round || previous?.code !== snapshot.code;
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
    const previousReveal = previous?.answerReveal;
    const currentReveal = snapshot.answerReveal;
    if (!phaseChanged && previousReveal && currentReveal) {
      if (currentReveal.windingUp && !previousReveal.windingUp) {
        audio.play('answer-windup');
        setText($('#phase-announcement'), 'First place up next.');
      } else if (currentReveal.entries.length === previousReveal.entries.length + 1) {
        audio.play('answer-reveal');
      }
    }
    renderClock();
    if (phaseChanged) {
      const self = selfPlayer();
      let announcement = '';
      if (snapshot.phase === 'countdown') {
        announcement = snapshot.round === 1 ? 'Get ready. The match is starting.' : `Get ready for round ${snapshot.round}.`;
      } else if (snapshot.phase === 'question-intro') {
        announcement = snapshot.question.prompt;
      } else if (snapshot.mode === 'blitz' && snapshot.phase === 'question' && self?.alive) {
        announcement = 'Blitz is open. Submit as many answers as you can.';
        if (matchMedia('(pointer: fine)').matches && !document.querySelector('dialog[open]')
          && !busy.has('chat') && !$('#room-chat').contains(document.activeElement)) {
          $('#answer-input').focus({ preventScroll: true });
        }
      } else if (snapshot.mode === 'blitz' && snapshot.phase === 'summary') {
        announcement = 'Round complete. Check the standings.';
      } else if (snapshot.phase === 'reveal') {
        announcement = snapshot.answerReveal?.total === 0 ? 'No accepted answers this round.' : 'Revealing answers one at a time.';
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
    if (nextScreen !== 'lobby') {
      clearLobbyEditor();
      closeCowboyEditor();
    }
  }
  const entryDisabled = !socket.connected || busy.has('enter') || busy.has('resume');
  $('#create-room').disabled = entryDisabled;
  $('#join-room').disabled = entryDisabled;
  $('#browse-rooms').disabled = entryDisabled;
  if (nextScreen === 'menu') renderMenu();
  if (nextScreen === 'lobby') renderLobby();
  if (nextScreen === 'game') renderGame();
  if (nextScreen === 'end') renderEnd();
  $('#rarity-board').hidden = nextScreen !== 'game';
  if (nextScreen === 'game') {
    setText($('#bounty-note'), state.mode === 'blitz'
      ? 'Base points. Matching answers split them.' : 'Base points before matches and round rules.');
    renderStandings();
  }
  renderChat();
  if (screenChanged && !$('#room-chat').contains(document.activeElement)) {
    if (nextScreen === 'end') $('#end-title').focus({ preventScroll: true });
    if (nextScreen === 'lobby') $('#lobby-title').focus({ preventScroll: true });
  }
}

function renderChat() {
  const panel = $('#room-chat');
  const code = state?.code ?? null;
  const changedRooms = chatRoomCode !== code;
  panel.hidden = !code;
  panel.closest('.shell').classList.toggle('in-room', Boolean(code));
  panel.closest('.shell').classList.toggle('chat-closed', chatCollapsed);
  $('#chat-content').hidden = chatCollapsed;
  const toggle = $('#chat-toggle');
  toggle.setAttribute('aria-expanded', String(!chatCollapsed));
  toggle.setAttribute('aria-label', chatCollapsed ? 'Show chat' : 'Hide chat');
  setText(toggle, chatCollapsed ? 'Show' : 'Hide');
  const list = $('#chat-messages');
  if (changedRooms) {
    chatRoomCode = code;
    renderedChatId = 0;
    list.replaceChildren();
    $('#chat-input').value = '';
    $('#chat-input').removeAttribute('aria-invalid');
    setText($('#chat-error'), '');
  }
  if (!code) return;
  $('#chat-send').disabled = !socket.connected || busy.has('chat') || busy.has('resume');
  const messages = state.chat ?? [];
  $('#chat-empty').hidden = messages.length > 0;
  const latestId = messages.at(-1)?.id ?? 0;
  if (latestId === renderedChatId) return;

  const feed = $('#chat-log');
  const nearBottom = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 24;
  const oldestRetainedId = messages[0]?.id ?? Infinity;
  while (list.firstElementChild && Number(list.firstElementChild.dataset.messageId) < oldestRetainedId) {
    list.firstElementChild.remove();
  }
  for (const message of messages.filter(({ id }) => id > renderedChatId)) {
    const own = message.playerId === state.selfId;
    const row = element('li', own ? 'chat-message own-message' : 'chat-message');
    row.dataset.messageId = message.id;
    row.append(element('strong', 'chat-name', own ? 'You' : message.name), element('span', '', message.text));
    list.append(row);
  }
  renderedChatId = latestId;
  if (changedRooms || nearBottom) feed.scrollTop = feed.scrollHeight;
}

function renderMenu() {
  if (canvas.parentElement !== $('#menu-stage')) $('#menu-stage').prepend(canvas);
  renderer.setView({ mode: 'menu', avatar: profile.avatar });
  selectAvatar(avatarButtons, profile.avatar);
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
  const { maxPlayers, visibility, answerSeconds, roundLimit, damageMultiplier = 1, zoneDamage = 0 } = state.settings;
  setText($('#room-count'), `${roster.length}/${maxPlayers}`);
  $('#copy-code').disabled = visibility === 'locked';
  const mode = state.mode === 'blitz' ? 'Blitz' : 'Classic';
  const rounds = roundLimit ? `${roundLimit} ${roundLimit === 1 ? 'round' : 'rounds'}` : 'Last cowboy standing';
  const classic = state.mode !== 'blitz';
  const damage = (classic && damageMultiplier !== 1 ? ` · ${damageMultiplier}× damage` : '')
    + (classic && zoneDamage ? ` · ${zoneDamage} HP zone` : '');
  setText($('#lobby-rules'), `${mode} · ${rounds} · ${answerSeconds}s to answer${damage} · ${VISIBILITY_LABELS[visibility]}`);
  const settingsError = renderLobbySettings(host);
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
  start.disabled = !socket.connected || !state.canStart || busy.has('start') || busy.has('profile') || Boolean(settingsError);
  const bot = $('#bot-button');
  bot.hidden = !host;
  bot.disabled = !socket.connected || roster.length >= maxPlayers || busy.has('bot');
  const profileDisabled = !socket.connected || !self || busy.has('profile') || busy.has('resume');
  $('#customize-cowboy').disabled = profileDisabled;
  $('#lobby-profile-fields').disabled = profileDisabled;
  let hint = 'The host starts the game.';
  if (host) {
    hint = 'Ready up to start the game.';
    if (present < 2) hint = visibility === 'locked' ? 'Add a practice bot to play.' : 'Invite a friend or add a practice bot.';
    else if (state.canStart) hint = 'Your room is ready to start.';
    if (settingsError) hint = settingsError;
  }
  setText($('#lobby-status'), hint);
}

function renderGame() {
  const self = selfPlayer();
  const blitz = state.mode === 'blitz';
  const gameStage = $('#game-stage');
  const gameConsole = $('#game-console');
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
  const roundLimit = state.settings?.roundLimit;
  setText($('#round-label'), blitz ? `Blitz · ${state.round}/${state.blitz.maxRounds}`
    : `Round ${state.round}${roundLimit ? `/${roundLimit}` : ''}`);
  setText($('#phase-label'), PHASE_NAMES[state.phase] ?? '');
  const heading = $('#question-text');
  setText(heading, state.question?.prompt ?? 'The standoff');
  heading.classList.toggle('question-in-arena', state.phase === 'question-intro');
  heading.classList.toggle('question-in-transfer', state.phase === 'question-transfer');
  $('#event-strip').hidden = blitz || !state.event;
  if (!$('#event-strip').hidden) {
    setText($('#event-name'), state.event.name);
    setText($('#event-detail'), state.event.description);
  }
  $('#clock').hidden = !phaseClock.at || (state.phase !== 'question' && state.phase !== 'decision');
  gameStage.classList.toggle('is-revealing', revealing);
  gameStage.classList.toggle('showing-results', Boolean(state.resolution));
  $('#arena-hud').hidden = revealing;
  if (!revealing) renderHud(move);
  renderAnswerReveal(state.answerReveal);
  const questionOpen = state.phase === 'question' && self?.alive && (blitz || !self.answered);
  const decisionOpen = state.phase === 'decision' && self?.alive && !self.decided;
  renderStageCue(cueMode);
  renderQuestionTransfer(heading);
  gameConsole.hidden = Boolean(cueMode) || revealing;
  $('#answer-form').hidden = !questionOpen;
  setText($('#answer-button'), blitz ? 'Submit' : 'Lock Answer');
  const input = $('#answer-input');
  input.placeholder = blitz ? 'Type a word or phrase…' : 'Type your answer…';
  input.enterKeyHint = blitz ? 'send' : '';
  input.setAttribute('aria-describedby', blitz ? 'blitz-jinx-hint answer-error' : 'answer-error');
  $('#answer-button').disabled = !canAnswer();
  renderBlitzEntry(blitz && questionOpen);
  $('#decision-panel').hidden = !decisionOpen;
  if (decisionOpen) renderDecision(self);
  $('#phase-wait').hidden = questionOpen || decisionOpen;
  if (!cueMode && !revealing && !$('#phase-wait').hidden) renderPhaseMessage(self, move);
}

function renderBlitzEntry(visible) {
  const panel = $('#blitz-entry');
  panel.hidden = !visible;
  if (!visible) return;
  const answers = state.blitz.ownAnswers;
  const list = $('#blitz-words');
  setText($('#blitz-word-count'), `${answers.length} ${answers.length === 1 ? 'answer' : 'answers'} submitted`);
  list.hidden = !answers.length;
  if (list.children.length === answers.length && Array.from(list.children).every((word, index) => word.textContent === answers[index])) return;
  list.replaceChildren(...answers.map((answer) => element('li', '', answer)));
  list.scrollTop = list.scrollHeight;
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
  const blitz = state.mode === 'blitz';
  const revealId = `${state.code}:${state.round}:${state.phaseStartedAt}`;
  if (list.dataset.revealId !== revealId) {
    list.dataset.revealId = revealId;
    list.replaceChildren();
  }
  panel.hidden = false;
  panel.classList.toggle('winding-up', Boolean(reveal.windingUp));
  list.hidden = total === 0;
  $('#answer-reveal-empty').hidden = total !== 0;
  list.style.setProperty('--reveal-rows', total);
  const order = {
    'blind-draw': 'Most unique first',
    'follow-the-herd': 'Highest points first · Common and matching answers get a boost',
  };
  setText($('#answer-reveal-title'), blitz ? 'Top 3 Answers' : 'Answer leaderboard');
  const orderText = order[state.event?.id] ?? 'Highest points first';
  setText($('#answer-reveal-order'), reveal.windingUp ? 'First place up next' : blitz ? 'Ranked by points per player' : orderText);
  const progress = $('#answer-reveal-progress');
  progress.hidden = total === 0;
  setText(progress, `${entries.length} / ${total}`);
  for (const entry of entries.slice(list.childElementCount)) {
    if (blitz) {
      list.prepend(blitzRevealRow(entry));
      continue;
    }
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

function blitzRevealRow(entry) {
  const row = element('li', 'reveal-entry blitz-reveal-entry');
  const rank = element('strong', 'reveal-rank', `#${entry.rank}`);
  const players = entry.playerIds.map((id) => state.players.find((player) => player.id === id)?.name).filter(Boolean);
  const names = element('span', 'reveal-name', players.join(', '));
  names.title = names.textContent;
  const match = entry.matchCount === 1 ? 'Unique' : `Jinx · ${entry.matchCount} players`;
  const title = element('div');
  title.append(names, element('strong', 'reveal-answer', entry.answer));
  const meta = element('div', 'reveal-meta');
  meta.append(
    element('strong', 'reveal-power', `${entry.points} pts`),
    element('span', 'reveal-match', match),
  );
  row.append(rank, title, meta);
  return row;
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
  const blitz = state.mode === 'blitz';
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
    const label = isSelf ? `${player.name} (you)` : player.name;
    button.title = `${label}${blitz ? '' : player.alive ? ` · ${player.health} HP` : ' · Eliminated'}`;
    setText(name, label);
    hp.hidden = blitz || !player.alive;
    if (!blitz) updateHealth(member, healthByPlayer.get(player.id) ?? player.health);
    const hasRevealed = Object.hasOwn(player, 'answer');
    let roundStatus = '';
    if (player.alive) {
      if (!player.connected && !player.bot) roundStatus = 'Offline';
      else if (state.phase === 'question') roundStatus = !blitz && player.answered ? 'Submitted' : 'Answering';
      else if (state.phase === 'decision' && !hasRevealed) roundStatus = player.decided ? 'Locked' : 'Choosing';
    }
    const answerText = typeof player.answer === 'string' && player.answer ? player.answer : hasRevealed ? 'No answer' : roundStatus;
    extra.hidden = !answerText && !blitz;
    setText(answer, answerText);
    answer.title = answerText;
    const score = blitz ? `${player.blitzPoints} pts` : typeof player.power === 'number' ? `${player.power} PP` : '';
    setText(power, score);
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
  const damage = Math.round(self.power * (state.event?.id === 'high-noon' ? 2 : 1) * (state.settings?.damageMultiplier ?? 1));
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
    message = state.mode === 'blitz' ? 'You’re spectating Blitz.' : 'You’re spectating the standoff.';
  } else if (state.phase === 'question') message = 'Answer locked. Waiting for the other cowboys…';
  else message = 'Action locked. Waiting for the other cowboys…';
  const image = $('#phase-icon');
  if (!image.src.endsWith(`/${icon}.png`)) image.src = `/assets/items/${icon}.png`;
  setText($('#phase-message'), message);
}

function renderStandings() {
  const blitz = state.mode === 'blitz';
  const score = player => blitz ? player.blitzPoints : player.health;
  const compare = (a, b) => Number(b.alive) - Number(a.alive) || score(b) - score(a);
  const players = [...state.players].sort((a, b) => compare(a, b) || bySeat(a, b));
  let place = 1;
  const rows = players.map((player, index) => {
    if (index && compare(players[index - 1], player)) place = index + 1;
    const row = element('li', player.alive && place === 1 ? 'standing-leader' : '');
    row.append(
      element('span', 'standing-place', player.alive ? `#${place}` : 'Out'),
      element('span', 'standing-name', player.name),
      element('strong', 'standing-score', `${score(player)} ${blitz ? 'pts' : 'HP'}`),
    );
    return row;
  });
  $('#standings-list').replaceChildren(...rows);
}

function renderBlitzResults(results) {
  const panel = $('#blitz-final-recap');
  const rounds = $('#blitz-rounds');
  panel.hidden = !results?.length;
  if (panel.hidden) {
    renderedBlitzResults.delete(panel);
    if (rounds.childElementCount) rounds.replaceChildren();
    return;
  }
  const resultsId = `${state.code}:${state.round}:${state.phaseStartedAt}`;
  if (renderedBlitzResults.get(panel) === resultsId) return;

  rounds.replaceChildren(...results.map(({ round, players }) => {
    const details = element('details', 'blitz-round');
    details.open = results.length === 1;
    const list = element('ul', 'blitz-scores');
    list.setAttribute('role', 'list');
    list.append(...[...players].sort((a, b) => b.points - a.points).map(blitzScoreRow));
    details.append(element('summary', '', `Round ${round}`), list);
    return details;
  }));
  renderedBlitzResults.set(panel, resultsId);
}

function blitzScoreRow(result) {
  const player = state.players.find(candidate => candidate.id === result.id);
  const own = result.id === state.selfId;
  const row = element('li');
  const details = element('details');
  details.open = own;
  const summary = element('summary');
  const heading = element('span', 'blitz-score-heading');
  heading.append(
    avatarImage(player?.avatar, 28),
    element('strong', 'blitz-scorer', `${player?.name ?? 'Cowboy'}${own ? ' (you)' : ''}`),
    element('strong', 'blitz-points', `+${result.points} pts`),
  );
  summary.append(heading);
  details.append(summary);
  if (result.answers.length) {
    const words = element('ul', 'blitz-scored-words');
    words.setAttribute('role', 'list');
    for (const answer of result.answers) {
      const item = element('li');
      item.append(
        element('span', '', answer.text),
        element('strong', answer.jinxed ? 'blitz-split' : 'blitz-points', answer.jinxed ? `Jinx · +${answer.points} pts` : `+${answer.points} pts`),
      );
      words.append(item);
    }
    details.append(words);
  } else {
    details.append(element('p', 'blitz-no-words', 'No answers entered.'));
  }
  row.append(details);
  return row;
}

function renderEnd() {
  const winner = state.players.find((player) => player.id === state.winnerId);
  const blitz = state.mode === 'blitz';
  if (canvas.parentElement !== $('#end-stage')) $('#end-stage').prepend(canvas);
  renderer.setView({ mode: 'end', players: state.players, selfId: state.selfId, phase: state.phase, resolution: state.resolution, winnerId: state.winnerId, round: state.round });
  setText($('#end-title'), winner ? `${winner.name} wins!` : 'It’s a Draw');
  let detail = winner ? 'Last cowboy standing' : 'No cowboy survived the final standoff.';
  const survivors = state.players.filter(player => player.alive).length;
  if (!blitz && survivors > 1) detail = winner ? `${winner.health} HP at the round limit` : 'Tied on HP at the round limit.';
  if (blitz) {
    detail = winner ? `${winner.blitzPoints} Blitz points` : 'Tied on Blitz points.';
  }
  setText($('#end-detail'), detail);
  const headings = $('#results-head');
  const mode = blitz ? 'blitz' : 'classic';
  if (headings.dataset.mode !== mode) {
    const names = blitz
      ? ['Rank', 'Cowboy', 'Points', 'Jinxes', 'Unique answers']
      : ['Rank', 'Cowboy', 'Damage dealt', 'Damage blocked', 'HP restored', 'Unique answers'];
    headings.replaceChildren(...names.map((name) => {
      const header = element('th', '', name);
      header.scope = 'col';
      return header;
    }));
    headings.dataset.mode = mode;
  }
  const rankings = state.rankings.map((ranking) => {
    const row = element('tr');
    const cowboy = element('td');
    const identity = element('span', 'rank-cowboy');
    identity.append(avatarImage(ranking.avatar, 30), element('span', '', ranking.name));
    cowboy.append(identity);
    const { blitzPoints, jinxes, uniqueAnswers, damage, blocked, healed } = ranking.stats;
    const values = blitz ? [blitzPoints, jinxes, uniqueAnswers] : [damage, blocked, healed, uniqueAnswers];
    const stats = values.map((value) => element('td', '', String(value)));
    row.append(element('td', '', String(ranking.place)), cowboy, ...stats);
    return row;
  });
  $('#results-body').replaceChildren(...rankings);
  const highest = Math.max(0, ...state.rankings.map((ranking) => ranking.stats.uniqueAnswers));
  const names = state.rankings.filter((ranking) => ranking.stats.uniqueAnswers === highest).map((ranking) => ranking.name);
  setText($('#unique-award'), highest ? `Most unique answers · ${new Intl.ListFormat('en').format(names)} (${highest})` : '');
  renderBlitzResults(blitz ? state.blitz.roundResults : null);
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

function canAnswer() {
  const self = selfPlayer();
  return state?.phase === 'question' && self?.alive && (state.mode === 'blitz' || !self.answered)
    && socket.connected && !busy.has('answer') && phaseClock.seconds !== 0;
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
  const wasInRoom = Boolean(state);
  saveStorage('sessionStorage', SESSION_KEY, null);
  state = null;
  render();
  if (wasInRoom) $('#main-title').focus();
  refreshPublicRooms();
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

async function copyInvite() {
  if (!state) return;
  const invite = new URL(location.pathname, location.origin);
  invite.searchParams.set('room', state.code);
  if (typeof navigator.clipboard?.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(invite.href);
      notify('Invite link copied.');
      return;
    } catch { /* LAN connections can use a selected text field instead. */ }
  }
  const input = element('textarea');
  input.value = invite.href;
  input.setAttribute('readonly', '');
  input.className = 'visually-hidden';
  document.body.append(input);
  input.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { /* Manual copy remains available. */ }
  input.remove();
  $('#copy-code').focus();
  if (copied) notify('Invite link copied.');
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
