import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { io } from 'socket.io-client';
import { createServer } from '../server.js';
import { SPECIAL_EVENTS } from '../src/events/RoundEvent.js';

const questions = [{
  id: 'fruit', prompt: 'Name a fruit.', answers: [
    { answer: 'Mangosteen', rarity: 30, aliases: ['purple mangosteen'] },
    { answer: 'Rambutan', rarity: 30 },
    { answer: 'Apple', rarity: 5 },
    { answer: 'Pear', rarity: 15 },
  ],
}];
const times = {
  countdown: 65, 'question-intro': 40, 'question-transfer': 30, question: 1_500,
  reveal: 35, 'move-intro': 40, decision: 1_500, 'move-reveal': 35, resolution: 50, summary: 30,
};
const profile = (name, avatar = 'bandit') => ({ name, avatar });

async function serve(context, options = {}) {
  const gameServer = createServer({ questions, times, specialRounds: false, ...options });
  const sockets = [];
  context.after(async () => {
    sockets.forEach(socket => socket.disconnect());
    await gameServer.close();
  });
  gameServer.httpServer.listen(0, '127.0.0.1');
  await once(gameServer.httpServer, 'listening');
  const url = `http://127.0.0.1:${gameServer.httpServer.address().port}`;
  return {
    url,
    async connect() {
      const socket = io(url, { transports: ['websocket'], autoConnect: false, reconnection: false, timeout: 1_500 });
      sockets.push(socket);
      let latest;
      socket.on('state', state => { latest = state; });
      const configReady = once(socket, 'config');
      await new Promise((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
        socket.connect();
      });
      const [config] = await configReady;
      return {
        config, socket,
        current: () => latest,
        send(event, payload = {}) { return socket.timeout(1_500).emitWithAck(event, payload); },
        wait(predicate, timeout = 3_500) {
          if (latest && predicate(latest)) return Promise.resolve(latest);
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              socket.off('state', receive);
              reject(new Error(`Timed out waiting for state. Last phase: ${latest?.phase ?? 'none'}.`));
            }, timeout);
            function receive(state) {
              if (!predicate(state)) return;
              clearTimeout(timer);
              socket.off('state', receive);
              resolve(state);
            }
            socket.on('state', receive);
          });
        },
      };
    },
  };
}

const atPhase = (phase, round) => state => state.phase === phase && (round === undefined || state.round === round);

test('real Socket.IO clients can create/join a private room with a six-player limit and host validation', async context => {
  const { connect, url } = await serve(context);
  const host = await connect();
  assert.equal(host.config.devMode, false);
  assert.equal((await fetch(`${url}/socket.io/socket.io.js`)).status, 200);
  const created = await host.send('room:create', profile('  Ada   West '));
  assert.match(created.code, /^[A-Z2-9]{6}$/);
  assert.match(created.token, /^[A-Za-z0-9_-]{32}$/);
  const lobby = await host.wait(atPhase('lobby'));
  assert.equal(lobby.answerReveal, null);
  assert.equal(lobby.players[0].name, 'Ada West');
  assert.equal(lobby.selfId, created.playerId);
  assert.equal(lobby.canStart, false);
  assert.equal(lobby.phaseStartedAt, null);
  assert.equal((await host.send('lobby:ready', { ready: true })).ok, true);
  assert.equal((await host.send('lobby:start')).ok, false);
  const guests = await Promise.all(Array.from({ length: 6 }, () => connect()));
  assert.equal((await guests[0].send('room:join', { code: '%%%%%%', ...profile('Zulu') })).ok, false);
  assert.equal((await guests[0].send('room:join', { code: created.code, ...profile('ada west') })).ok, false);
  for (const [index, guest] of guests.slice(0, 5).entries()) {
    assert.equal((await guest.send('room:join', { code: created.code.toLowerCase(), ...profile(`Rider ${index}`) })).ok, true);
    if (index === 0) assert.match((await guest.send('lobby:addBot')).error, /Only the host/);
  }
  assert.equal((await guests[5].send('room:join', { code: created.code, ...profile('Too late') })).ok, false);
  assert.match((await host.send('lobby:addBot')).error, /already has six players/);
  assert.equal((await guests[0].send('lobby:start')).ok, false);
  const full = await host.wait(state => state.players.length === 6 && state.canStart);
  assert.equal(new Set(full.players.map(player => player.seat)).size, 6);
  assert.ok(full.players.every(player => !('token' in player)));
  assert.equal((await host.send('lobby:start')).ok, true);
  await host.wait(atPhase('question', 1));
});

test('full live match protects secrets, validates actions, allows spectating, ties a draw and rematches', async context => {
  const { connect } = await serve(context, { times: { ...times, countdown: 250 } });
  const [a, b, c] = await Promise.all([connect(), connect(), connect()]);
  const { code, playerId: aId } = await a.send('room:create', profile('Ada'));
  const { playerId: bId } = await b.send('room:join', { code, ...profile('Bea', 'outlaw') });
  const { playerId: cId } = await c.send('room:join', { code, ...profile('Cleo', 'sheriff') });
  await a.send('lobby:ready', { ready: true });
  assert.equal((await a.send('lobby:start')).ok, true);

  for (let round = 1; round <= 6; round++) {
    const [countdown, guestCountdown] = await Promise.all([
      a.wait(atPhase('countdown', round)),
      b.wait(atPhase('countdown', round)),
    ]);
    assert.equal(countdown.phaseStartedAt, guestCountdown.phaseStartedAt);
    assert.equal(countdown.endsAt, guestCountdown.endsAt);
    assert.equal(countdown.endsAt - countdown.phaseStartedAt, 250);
    assert.ok(countdown.endsAt > countdown.serverNow);
    assert.equal(countdown.question, null);
    assert.equal(countdown.answerReveal, null);
    assert.equal(countdown.resolution, null);
    assert.deepEqual(countdown.availableActions, []);
    assert.ok(countdown.players.every(player => !player.answered && !player.decided && !('power' in player)));
    if (round <= 2) {
      assert.equal((await a.send('match:answer', { answer: 'Mangosteen', round })).ok, false);
      assert.equal((await b.send('match:action', { kind: 'cover', round })).ok, false);
    }
    const opened = await a.wait(atPhase('question', round));
    assert.equal(opened.question.id, 'fruit');
    assert.ok(opened.endsAt > countdown.endsAt);
    assert.equal(opened.endsAt - opened.phaseStartedAt, times.question);
    if (round === 1) {
      assert.equal((await a.send('match:answer', { answer: 'Mangosteen', round: 99 })).ok, false);
      assert.equal((await a.send('match:answer', { answer: {}, round })).ok, false);
      const rejected = await a.send('match:answer', { answer: 'Wrong', round });
      assert.deepEqual(rejected, {
        ok: false, error: 'That answer isn’t accepted. Try another.', errorCode: 'invalid-answer',
      });
    }
    const acceptedAnswer = round === 1 ? '  Purple Mangosteen  ' : 'Mangosteen';
    assert.equal((await a.send('match:answer', { answer: acceptedAnswer, round })).ok, true);
    const question = await b.wait(state => atPhase('question', round)(state)
      && state.players.find(player => player.id === aId).answered);
    assert.ok(question.players.every(player => !('answer' in player) && !('power' in player)));
    assert.equal(question.endsAt, opened.endsAt);
    if (round === 1) assert.equal((await a.send('match:answer', { answer: 'Apple', round })).ok, false);
    assert.equal((await b.send('match:answer', { answer: 'Rambutan', round })).ok, true);
    if (round >= 3) assert.equal((await c.send('match:answer', { answer: 'Apple', round })).ok, false);
    const decision = await a.wait(atPhase('decision', round));
    assert.equal(decision.players.find(player => player.id === aId).power, 30);
    if (round === 1) assert.equal(decision.players.find(player => player.id === aId).answer, 'Purple Mangosteen');
    assert.equal(decision.endsAt - decision.phaseStartedAt, times.decision);
    if (round >= 3) assert.ok(!('answer' in decision.players.find(player => player.id === cId)));
    if (round === 1) {
      assert.equal((await a.send('match:action', { kind: 'shoot', targetId: aId, round })).ok, false);
      assert.equal((await a.send('match:action', { kind: 'teleport', round })).ok, false);
      assert.equal((await a.send('match:action', { kind: 'shoot', targetId: 'unknown', round })).ok, false);
    }
    if (round === 3) assert.equal((await a.send('match:action', { kind: 'shoot', targetId: cId, round })).ok, false);
    assert.equal((await a.send('match:action', {
      kind: 'shoot', targetId: round < 3 ? cId : bId, round, damage: 9999, health: 9999,
    })).ok, true);
    const hidden = await b.wait(state => atPhase('decision', round)(state)
      && state.players.find(player => player.id === aId).decided);
    assert.equal(hidden.resolution, null);
    assert.ok(hidden.players.every(player => !('kind' in player) && !('targetId' in player)));
    if (round === 1) assert.equal((await a.send('match:action', { kind: 'cover', round })).ok, false);
    const cAction = await c.send('match:action', { kind: 'cover', round });
    assert.equal(cAction.ok, round < 3);
    assert.equal((await b.send('match:action', { kind: 'shoot', targetId: round < 3 ? cId : aId, round })).ok, true);
    const recap = await a.wait(atPhase('resolution', round));
    assert.equal(recap.resolution.players.find(player => player.id === aId).shot, 30);
    if (round === 1) assert.equal(recap.players.find(player => player.id === cId).health, 40);
    if (round === 2) {
      const eliminated = recap.players.find(player => player.id === cId);
      assert.equal(eliminated.alive, false);
      assert.equal(eliminated.answer, null);
    }
    if (round === 6) assert.ok(recap.resolution.players.every(player => player.eliminated));
  }
  const ended = await c.wait(atPhase('ended'));
  assert.equal(ended.winnerId, null);
  assert.deepEqual(ended.rankings.map(ranking => ranking.place), [1, 1, 3]);
  assert.deepEqual(ended.rankings.map(ranking => ranking.stats.damage), [150, 150, 0]);
  assert.equal((await a.send('match:rematch')).ok, true);
  assert.equal((await b.send('match:rematch')).ok, true);
  assert.equal((await c.send('match:rematch')).ok, true);
  await c.wait(atPhase('countdown', 1));
  const rematch = await c.wait(atPhase('question', 1));
  assert.ok(rematch.players.every(player => player.health === 100 && !player.answered));
});

test('disconnect transfers host, a token resumes the seat, and expiry determines a winner', async context => {
  const { connect } = await serve(context, { disconnectGraceMs: 400 });
  const [host, guest] = await Promise.all([connect(), connect()]);
  const seat = await host.send('room:create', profile('Ada'));
  const other = await guest.send('room:join', { code: seat.code, ...profile('Bea') });
  host.socket.disconnect();
  await guest.wait(state => state.hostId === other.playerId);
  const resumed = await connect();
  const restored = await resumed.send('room:resume', { code: seat.code, token: seat.token });
  assert.equal(restored.playerId, seat.playerId);
  await resumed.wait(state => state.selfId === seat.playerId);
  await guest.send('lobby:ready', { ready: true });
  assert.equal((await guest.send('lobby:start')).ok, true);
  await guest.wait(atPhase('question', 1));
  resumed.socket.disconnect();
  const ended = await guest.wait(atPhase('ended'));
  assert.equal(ended.winnerId, other.playerId);
  assert.equal(ended.players.find(player => player.id === seat.playerId).connected, false);
  assert.equal((await guest.send('match:lobby')).ok, true);
  assert.equal((await guest.wait(atPhase('lobby'))).players.length, 1);
  const retry = await connect();
  assert.equal((await retry.send('room:resume', { code: seat.code, token: seat.token })).ok, false);
});

test('the answer board releases one row at a time by ascending power, with separate uniqueness ratings', async context => {
  const { connect } = await serve(context, {
    times: { ...times, question: 450, reveal: 500 },
    chooseEvent: () => SPECIAL_EVENTS.find(event => event.id === 'follow-the-herd'),
  });
  const players = await Promise.all(Array.from({ length: 6 }, () => connect()));
  const [host, guest] = players;
  const { code, playerId } = await host.send('room:create', profile('Rider 1'));
  const ids = [playerId];
  for (const [index, player] of players.slice(1).entries()) {
    const joined = await player.send('room:join', { code, ...profile(`Rider ${index + 2}`) });
    ids.push(joined.playerId);
  }
  const received = [host, guest].map(player => {
    const reveals = [];
    player.socket.on('state', state => {
      if (state.answerReveal) reveals.push(state);
    });
    return reveals;
  });

  await host.send('lobby:ready', { ready: true });
  assert.equal((await host.send('lobby:start')).ok, true);
  const question = await host.wait(atPhase('question', 1));
  assert.equal(question.answerReveal, null);
  assert.equal((await host.send('match:answer', { answer: 'A bicycle', round: 1 })).errorCode, 'invalid-answer');
  const answers = [null, null, 'Apple', 'apples', 'Pear', 'Mangosteen'];
  for (const [index, answer] of answers.entries()) {
    if (answer !== null) {
      assert.equal((await players[index].send('match:answer', { answer, round: 1 })).ok, true);
    }
  }
  const awaitingAnswers = await guest.wait(state => atPhase('question', 1)(state)
    && state.players.find(player => player.id === ids[5]).answered);
  assert.equal(awaitingAnswers.players.find(player => player.id === ids[0]).answered, false);
  assert.equal(awaitingAnswers.endsAt, question.endsAt);
  await host.wait(state => state.answerReveal?.entries.length === 2);
  assert.equal((await host.send('match:action', { kind: 'cover', round: 1 })).ok, false);
  const decisions = await Promise.all([host, guest].map(player => player.wait(atPhase('decision', 1))));

  const expected = [
    { id: ids[0], answer: null, valid: false, matchCount: 0, power: 0, rating: 'missing' },
    { id: ids[1], answer: null, valid: false, matchCount: 0, power: 0, rating: 'missing' },
    { id: ids[5], answer: answers[5], valid: true, matchCount: 1, power: 1, rating: 'legendary' },
    { id: ids[4], answer: answers[4], valid: true, matchCount: 1, power: 16, rating: 'solo' },
    { id: ids[2], answer: answers[2], valid: true, matchCount: 2, power: 30, rating: 'shared' },
    { id: ids[3], answer: answers[3], valid: true, matchCount: 2, power: 30, rating: 'shared' },
  ];
  for (const [index, reveals] of received.entries()) {
    assert.deepEqual(reveals.map(state => state.answerReveal.entries.length), [0, 1, 2, 3, 4, 5, 6]);
    for (const [shown, state] of reveals.entries()) {
      assert.equal(state.phase, 'reveal');
      assert.deepEqual(state.answerReveal, { total: 6, entries: expected.slice(0, shown) });
      assert.ok(state.players.every(player => !('answer' in player) && !('power' in player)));
    }
    const decision = decisions[index];
    assert.equal(decision.answerReveal, null);
    assert.deepEqual(decision.players.map(player => player.power), [0, 0, 30, 30, 16, 1]);
    assert.ok(decision.phaseStartedAt > reveals.at(-1).serverNow);
  }
});

test('default round pacing reveals answers and locked moves individually before simultaneous combat', async context => {
  const { connect } = await serve(context, { times: { countdown: times.countdown } });
  const [host, guest] = await Promise.all([connect(), connect()]);
  const { code, playerId: hostId } = await host.send('room:create', profile('Ada'));
  const joined = await guest.send('room:join', { code, ...profile('Bea') });
  assert.equal(joined.ok, true);
  await host.send('lobby:ready', { ready: true });
  assert.equal((await host.send('lobby:start')).ok, true);

  const [intro, guestIntro] = await Promise.all([
    host.wait(atPhase('question-intro', 1)), guest.wait(atPhase('question-intro', 1)),
  ]);
  assert.deepEqual(intro.question, { id: 'fruit', prompt: 'Name a fruit.' });
  assert.equal(intro.endsAt - intro.phaseStartedAt, 2_400);
  assert.equal(guestIntro.phaseStartedAt, intro.phaseStartedAt);
  assert.deepEqual(intro.availableActions, []);
  assert.equal((await host.send('match:answer', { answer: 'Mangosteen', round: 1 })).ok, false);

  const transfer = await host.wait(atPhase('question-transfer', 1));
  assert.deepEqual(transfer.question, intro.question);
  assert.equal(transfer.endsAt - transfer.phaseStartedAt, 700);
  assert.deepEqual(transfer.availableActions, []);
  assert.equal((await host.send('match:answer', { answer: 'Mangosteen', round: 1 })).ok, false);

  const question = await host.wait(atPhase('question', 1));
  assert.equal(question.endsAt - question.phaseStartedAt, 20_000);
  assert.deepEqual(question.question, intro.question);
  assert.equal((await host.send('match:answer', { answer: 'Mangosteen', round: 1 })).ok, true);
  assert.equal((await guest.send('match:answer', { answer: 'Apple', round: 1 })).ok, true);

  const first = await host.wait(state => state.answerReveal?.entries.length === 1);
  assert.equal(first.answerReveal.entries[0].answer, 'Apple');
  const board = await host.wait(state => state.answerReveal?.entries.length === 2, 5_000);
  assert.deepEqual(board.answerReveal.entries.map(entry => entry.answer), ['Apple', 'Mangosteen']);
  assert.ok(board.serverNow - first.serverNow >= 1_990);
  assert.ok(board.serverNow - first.serverNow < 2_700);
  assert.ok(board.endsAt - board.serverNow >= 2_990);
  assert.ok(board.endsAt - board.serverNow <= 3_000);
  assert.equal((await host.send('match:action', { kind: 'cover', round: 1 })).ok, false);

  const moveIntro = await host.wait(atPhase('move-intro', 1), 5_000);
  assert.equal(moveIntro.answerReveal, null);
  assert.ok(moveIntro.phaseStartedAt - board.serverNow >= 2_990);
  assert.equal(moveIntro.endsAt - moveIntro.phaseStartedAt, 3_000);
  assert.deepEqual(moveIntro.availableActions, []);
  assert.equal((await host.send('match:action', { kind: 'cover', round: 1 })).ok, false);

  const decision = await host.wait(atPhase('decision', 1), 5_000);
  assert.equal(decision.endsAt - decision.phaseStartedAt, 15_000);
  assert.ok(decision.phaseStartedAt - moveIntro.phaseStartedAt >= 2_990);
  assert.equal((await host.send('match:action', { kind: 'shoot', targetId: joined.playerId, round: 1 })).ok, true);
  const locked = await guest.wait(state => state.players.find(player => player.id === hostId).decided);
  assert.equal(locked.moveReveal, null);
  assert.equal((await guest.send('match:action', { kind: 'cover', round: 1 })).ok, true);
  const shot = {
    id: hostId, kind: 'shoot', targetId: joined.playerId,
    damage: 23, blocked: 7, breaksCover: true, reactWithCover: true, healthAfter: 77,
  };
  const opening = await host.wait(state => state.moveReveal?.entries.length === 1);
  assert.equal(opening.moveReveal.total, 1);
  assert.deepEqual(opening.moveReveal.entries, [shot]);
  assert.ok(opening.moveReveal.revealedAt <= opening.serverNow);
  assert.ok(opening.moveReveal.revealedAt - opening.phaseStartedAt < 200);
  assert.deepEqual(opening.availableActions, []);
  assert.equal(opening.resolution, null);
  assert.ok(opening.players.every(player => player.health === 100));
  assert.equal((await host.send('match:action', { kind: 'drink', round: 1 })).ok, false);
  const guestReveal = await guest.wait(state => state.moveReveal?.entries.length === 1);
  assert.deepEqual(guestReveal.moveReveal, opening.moveReveal);
  const impact = await host.wait(atPhase('resolution', 1));
  assert.equal(impact.moveReveal, null);
  assert.ok(impact.phaseStartedAt - opening.moveReveal.revealedAt >= 1_490);
  assert.equal(impact.players.find(player => player.id === joined.playerId).health, 77);
});

test('Blind Draw shows answers but hides Power Points until resolution, and No Man’s Land selects a legal timeout action', async context => {
  const { connect } = await serve(context, {
    specialRounds: true, times: { ...times, reveal: 150, decision: 160, resolution: 90 },
    chooseEvent: round => SPECIAL_EVENTS.find(event => event.id === (round === 1 ? 'blind-draw' : 'no-mans-land')),
  });
  const [a, b] = await Promise.all([connect(), connect()]);
  const { code } = await a.send('room:create', profile('Ada'));
  await b.send('room:join', { code, ...profile('Bea') });
  await a.send('lobby:ready', { ready: true });
  await a.send('lobby:start');
  assert.equal((await a.wait(atPhase('countdown', 1))).event, null);
  await a.wait(atPhase('question', 1));
  await a.send('match:answer', { answer: 'Mangosteen', round: 1 });
  await b.send('match:answer', { answer: 'Rambutan', round: 1 });
  const board = await a.wait(state => state.answerReveal?.entries.length === 2);
  assert.deepEqual(board.answerReveal.entries.map(entry => entry.answer), ['Mangosteen', 'Rambutan']);
  assert.ok(board.answerReveal.entries.every(entry => entry.power === null));
  assert.ok(board.answerReveal.entries.every(entry => entry.rating === 'legendary'));
  const moveIntro = await a.wait(atPhase('move-intro', 1));
  assert.deepEqual(moveIntro.availableActions, []);
  assert.ok(moveIntro.players.every(player => player.answer && !('power' in player)));
  const blind = await a.wait(atPhase('decision', 1));
  assert.equal(blind.event.id, 'blind-draw');
  assert.ok(blind.players.every(player => player.answer && !('power' in player)));
  const reveal = await a.wait(atPhase('resolution', 1));
  assert.ok(reveal.players.every(player => player.power === 30 && player.answer));
  assert.ok(reveal.resolution.players.every(player => player.kind === 'cover'));
  await a.wait(atPhase('question', 2));
  await a.send('match:answer', { answer: 'Mangosteen', round: 2 });
  await b.send('match:answer', { answer: 'Rambutan', round: 2 });
  const coverDisabled = await a.wait(atPhase('decision', 2));
  assert.deepEqual(coverDisabled.availableActions, ['shoot', 'drink']);
  assert.equal((await a.send('match:action', { kind: 'cover', round: 2 })).ok, false);
  const recap = await a.wait(atPhase('resolution', 2));
  assert.ok(recap.resolution.players.every(player => player.kind === 'drink'));
});

test('practice bots fill seats and make real server-controlled decisions on the standard server', async context => {
  const { connect } = await serve(context, { random: () => 0.1 });
  const host = await connect();
  assert.equal(host.config.devMode, false);
  await host.send('room:create', profile('Ada'));
  assert.equal((await host.send('lobby:addBot')).ok, true);
  const lobby = await host.wait(state => state.players.some(player => player.bot));
  const bot = lobby.players.find(player => player.bot);
  await host.send('lobby:ready', { ready: true });
  await host.send('lobby:start');
  const countdown = await host.wait(atPhase('countdown', 1));
  assert.equal(countdown.players.find(player => player.id === bot.id).answered, false);
  await host.wait(atPhase('question', 1));
  await host.send('match:answer', { answer: 'Rambutan', round: 1 });
  await host.wait(atPhase('decision', 1));
  await host.send('match:action', { kind: 'shoot', targetId: bot.id, round: 1 });
  const recap = await host.wait(atPhase('resolution', 1));
  assert.equal(recap.resolution.players.find(player => player.id === bot.id).kind, 'shoot');
  assert.ok(recap.players.every(player => player.health < 100));
});
