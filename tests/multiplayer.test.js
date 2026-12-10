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
  assert.equal(lobby.mode, 'classic');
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

test('a close misspelling is autocorrected, acknowledged, and shown as the accepted answer', async context => {
  const { connect } = await serve(context);
  const [host, guest] = await Promise.all([connect(), connect()]);
  const { code, playerId } = await host.send('room:create', profile('Rider 1'));
  const joined = await guest.send('room:join', { code, ...profile('Rider 2') });
  await host.send('lobby:ready', { ready: true });
  assert.equal((await host.send('lobby:start')).ok, true);
  await host.wait(atPhase('question', 1));
  assert.deepEqual(await host.send('match:answer', { answer: 'Rambuton', round: 1 }),
    { ok: true, answer: 'Rambutan', corrected: true });
  assert.deepEqual(await guest.send('match:answer', { answer: 'Apples', round: 1 }),
    { ok: true, answer: 'Apples', corrected: false });
  const decision = await host.wait(atPhase('decision', 1));
  assert.equal(decision.players.find(player => player.id === playerId).answer, 'Rambutan');
  assert.equal(decision.players.find(player => player.id === joined.playerId).answer, 'Apples');
});

test('the answer board reveals rows by ascending power and labels a lower-scoring rare answer Rarest Solo', async context => {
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
    { id: ids[5], answer: answers[5], valid: true, matchCount: 1, power: 1, rating: 'rarest' },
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
  assert.deepEqual(board.answerReveal.entries.map(entry => entry.rating), ['solo', 'legendary']);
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
  assert.ok(board.answerReveal.entries.every(entry => entry.rating === 'rarest'));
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

test('Blitz keeps answers private, divides jinx points, and reveals only the top three answers in ranked order', async context => {
  const { connect } = await serve(context, { times: { ...times, reveal: 320, summary: 250 } });
  const [host, guest, third] = await Promise.all([connect(), connect(), connect()]);
  assert.equal((await host.send('room:create', { ...profile('Ada'), mode: 'unknown' })).ok, false);
  const seat = await host.send('room:create', { ...profile('Ada'), mode: 'blitz', settings: { roundLimit: 2 } });
  const rival = await guest.send('room:join', { ...profile('Bea'), code: seat.code });
  const other = await third.send('room:join', { ...profile('Cleo'), code: seat.code });
  assert.equal((await guest.wait(atPhase('lobby'))).mode, 'blitz');
  await host.send('lobby:ready', { ready: true });
  await host.send('lobby:start');
  const open = await host.wait(atPhase('question', 1));
  assert.equal(open.blitz.maxRounds, 2);
  assert.deepEqual(open.availableActions, []);
  const reveals = [];
  guest.socket.on('state', state => {
    if (state.round === 1 && state.answerReveal) reveals.push(state);
  });
  assert.equal((await host.send('match:answer', { answer: 'bicycle', round: 1 })).errorCode, 'invalid-answer');
  assert.equal((await host.send('match:answer', { answer: 'Purple mangosteen', round: 1 })).ok, true);
  assert.equal((await host.send('match:answer', { answer: 'Mangosteen', round: 1 })).ok, false);
  assert.equal((await host.send('match:answer', { answer: 'Apples', round: 1 })).ok, true);
  assert.deepEqual((await host.wait(state => state.blitz.ownAnswers.length === 2)).blitz.ownAnswers, ['Mangosteen', 'Apple']);
  assert.deepEqual(guest.current().blitz.ownAnswers, []);
  assert.equal(guest.current().blitz.roundResults, null);
  assert.ok(guest.current().players.every(player => !('answer' in player) && player.blitzPoints === 0));

  host.socket.disconnect();
  const rejoined = await connect();
  assert.equal((await rejoined.send('room:resume', { code: seat.code, token: seat.token })).ok, true);
  assert.deepEqual((await rejoined.wait(atPhase('question', 1))).blitz.ownAnswers, ['Mangosteen', 'Apple']);
  assert.equal((await guest.send('match:answer', { answer: 'Pear', round: 2 })).ok, false);
  assert.equal((await guest.send('match:answer', { answer: 'Apple', round: 1 })).ok, true);
  assert.equal((await guest.send('match:answer', { answer: 'Pear', round: 1 })).ok, true);
  assert.equal((await third.send('match:answer', { answer: 'apple', round: 1 })).ok, true);
  assert.equal((await third.send('match:answer', { answer: 'Rambutan', round: 1 })).ok, true);

  const recap = await guest.wait(atPhase('summary', 1));
  assert.ok(reveals[0].phaseStartedAt >= open.endsAt - 2);
  assert.deepEqual(reveals.map(({ answerReveal }) => [answerReveal.entries.length, answerReveal.windingUp]), [
    [0, false], [1, false], [2, false], [2, true], [3, false],
  ]);
  assert.ok(reveals[3].serverNow - reveals[2].serverNow >= 40);
  assert.ok(reveals[4].serverNow - reveals[3].serverNow >= 40);
  assert.ok(reveals.every(state => state.blitz.roundResults === null && state.players.every(player => player.blitzPoints === 0)));
  assert.deepEqual(reveals.at(-1).answerReveal, { total: 3, windingUp: false, entries: [
    { rank: 3, answer: 'Pear', points: 15, matchCount: 1, playerIds: [rival.playerId] },
    { rank: 2, answer: 'Rambutan', points: 30, matchCount: 1, playerIds: [other.playerId] },
    { rank: 1, answer: 'Mangosteen', points: 30, matchCount: 1, playerIds: [seat.playerId] },
  ] });
  assert.equal(recap.blitz.roundResults, null);
  assert.deepEqual(recap.rankings, []);
  assert.ok(recap.players.every(player => player.health === 100));
  assert.deepEqual(recap.players.map(player => player.blitzPoints), [31, 16, 31]);
  const next = await guest.wait(atPhase('question', 2));
  assert.deepEqual(next.blitz.ownAnswers, []);
  assert.equal(next.blitz.roundResults, null);
  assert.deepEqual(next.players.map(player => player.blitzPoints), [31, 16, 31]);
  const secondReveals = [];
  guest.socket.on('state', state => {
    if (state.round === 2 && state.answerReveal) secondReveals.push(state.answerReveal);
  });
  assert.equal((await guest.send('match:answer', { answer: 'Pear', round: 2 })).ok, true);
  const ended = await guest.wait(atPhase('ended', 2));
  assert.deepEqual(secondReveals.map(reveal => [reveal.entries.length, reveal.windingUp]), [[0, false], [0, true], [1, false]]);
  assert.deepEqual(ended.blitz.roundResults.map(result => result.round), [1, 2]);
  const results = new Map(ended.blitz.roundResults[0].players.map(result => [result.id, result]));
  assert.deepEqual(results.get(seat.playerId), { id: seat.playerId, points: 31, answers: [
    { text: 'Mangosteen', points: 30, jinxed: false }, { text: 'Apple', points: 1, jinxed: true },
  ] });
  assert.equal(results.get(rival.playerId).points, 16);
  assert.equal(results.get(other.playerId).points, 31);
  assert.equal(ended.blitz.roundResults[1].players.find(result => result.id === rival.playerId).points, 15);
});

test('Blitz draws on an exact points tie after five rounds and preserves the mode in a rematch', async context => {
  const { connect } = await serve(context, { times: { ...times, question: 400, reveal: 160 } });
  const [a, b, c] = await Promise.all([connect(), connect(), connect()]);
  const { code, playerId: aId } = await a.send('room:create', { ...profile('Ada'), mode: 'blitz' });
  const { playerId: bId } = await b.send('room:join', { code, ...profile('Bea') });
  await c.send('room:join', { code, ...profile('Cleo') });
  await a.send('lobby:ready', { ready: true });
  await a.send('lobby:start');

  for (let round = 1; round <= 5; round++) {
    await a.wait(atPhase('question', round));
    if (round === 1) {
      await a.send('match:answer', { answer: 'Mangosteen', round });
      await a.send('match:answer', { answer: 'Apple', round });
      await b.send('match:answer', { answer: 'Rambutan', round });
      await b.send('match:answer', { answer: 'Apple', round });
      await c.send('match:answer', { answer: 'Apples', round });
    }
  }

  const ended = await b.wait(atPhase('ended', 5));
  assert.equal(ended.winnerId, null);
  assert.deepEqual(ended.rankings.map(rider => rider.place), [1, 1, 3]);
  assert.ok(ended.rankings.slice(0, 2).some(rider => rider.id === bId));
  const ada = ended.rankings.find(rider => rider.id === aId);
  assert.equal(ada.stats.blitzPoints, 31);
  assert.equal(ada.stats.jinxes, 1);
  assert.equal(ada.stats.uniqueAnswers, 1);
  for (const cowboy of [a, b, c]) assert.equal((await cowboy.send('match:rematch')).ok, true);
  const next = await b.wait(atPhase('countdown', 1));
  assert.equal(next.mode, 'blitz');
  assert.ok(next.players.every(player => player.health === 100 && player.blitzPoints === 0));
});

test('Blitz practice bots submit several distinct words while the question is open', async context => {
  const { connect } = await serve(context, { random: () => 0.1, times: { ...times, question: 900, summary: 350 } });
  const host = await connect();
  await host.send('room:create', { ...profile('Ada'), mode: 'blitz', settings: { roundLimit: 1 } });
  await host.send('lobby:addBot');
  const bot = (await host.wait(state => state.players.some(player => player.bot))).players.find(player => player.bot);
  await host.send('lobby:ready', { ready: true });
  assert.equal((await host.send('lobby:start')).ok, true);
  await host.wait(atPhase('question', 1));
  const ended = await host.wait(atPhase('ended', 1));
  const result = ended.blitz.roundResults[0].players.find(entry => entry.id === bot.id);
  assert.ok(result.answers.length > 1);
  assert.equal(new Set(result.answers.map(answer => answer.text)).size, result.answers.length);
  assert.ok(result.points > 0);
});

test('room chat stays within one room and persists across reconnects and phases', async context => {
  const { connect } = await serve(context);
  const [host, guest, outsider] = await Promise.all([connect(), connect(), connect()]);
  assert.equal((await outsider.send('chat:send', { text: 'Hi' })).ok, false);
  const seat = await host.send('room:create', profile('Ada'));
  await guest.send('room:join', { ...profile('Bea'), code: seat.code });
  await outsider.send('room:create', profile('Cleo'));
  assert.deepEqual((await outsider.wait(atPhase('lobby'))).chat, []);
  assert.equal((await host.send('chat:send', { text: '   ' })).ok, false);
  assert.equal((await host.send('chat:send', { text: 'a'.repeat(201) })).ok, false);
  assert.equal((await host.send('chat:send', { text: 'First\nsecond' })).ok, false);
  assert.equal((await host.send('chat:send', { text: '  Howdy <cowboy>!  ', name: 'Bea' })).ok, true);
  const { chat } = await guest.wait(state => state.chat.length === 1);
  assert.equal(chat[0].playerId, seat.playerId);
  assert.equal(chat[0].name, 'Ada');
  assert.equal(chat[0].text, 'Howdy <cowboy>!');
  assert.equal((await host.send('chat:send', { text: 'Too soon' })).ok, false);
  assert.deepEqual(outsider.current().chat, []);

  await host.send('lobby:ready', { ready: true });
  await host.send('lobby:start');
  assert.deepEqual((await guest.wait(atPhase('question', 1))).chat, chat);
  host.socket.disconnect();
  const resumed = await connect();
  assert.equal((await resumed.send('room:resume', { code: seat.code, token: seat.token })).ok, true);
  assert.deepEqual((await resumed.wait(atPhase('question', 1))).chat, chat);
});

test('hosts can list a public room, limit seats, and set a timed Classic round limit', async context => {
  const { connect } = await serve(context);
  const [host, guest, outsider] = await Promise.all([connect(), connect(), connect()]);
  assert.equal((await host.send('room:create', { ...profile('Ada'), settings: { answerSeconds: 3 } })).ok, false);
  assert.equal((await outsider.send('room:create', profile('Cleo'))).ok, true);
  assert.deepEqual((await guest.send('lobbies:list')).lobbies, []);
  const settings = { visibility: 'public', maxPlayers: 2, answerSeconds: 10, roundLimit: 1, damageMultiplier: 2, zoneDamage: 0 };
  const { code, playerId } = await host.send('room:create', { ...profile('Ada'), settings });
  assert.deepEqual((await host.wait(atPhase('lobby'))).settings, settings);
  assert.deepEqual((await guest.send('lobbies:list')).lobbies, [{ code, host: 'Ada', mode: 'classic', players: 1, maxPlayers: 2 }]);
  const { playerId: guestId } = await guest.send('room:join', { code, ...profile('Bea') });
  assert.deepEqual((await guest.send('lobbies:list')).lobbies, []);
  assert.match((await host.send('lobby:addBot')).error, /full/);
  await host.send('lobby:ready', { ready: true });
  await host.send('lobby:start');
  const question = await host.wait(atPhase('question', 1));
  assert.equal(question.endsAt - question.phaseStartedAt, 10_000);
  await host.send('match:answer', { round: 1, answer: 'Mangosteen' });
  await guest.send('match:answer', { round: 1, answer: 'Apple' });
  await host.wait(atPhase('decision', 1));
  await host.send('match:action', { round: 1, kind: 'shoot', targetId: guestId });
  await guest.send('match:action', { round: 1, kind: 'drink' });
  const ended = await host.wait(atPhase('ended', 1));
  const shooter = ended.resolution.players.find(report => report.id === playerId);
  assert.ok(shooter.shot > 0 && shooter.shot % 2 === 0, 'a 2× room doubles the shot');
  assert.equal(ended.winnerId, playerId);
  assert.deepEqual(ended.rankings.map(({ place }) => place), [1, 2]);
  assert.ok(ended.players.every(({ alive }) => alive));
});

test('only the lobby host can change the mode and rules after creating a room', async context => {
  const { connect } = await serve(context);
  const [host, guest, third, visitor] = await Promise.all([connect(), connect(), connect(), connect()]);
  assert.match((await host.send('lobby:settings', { mode: 'blitz' })).error, /Join a room first/);
  const { code } = await host.send('room:create', profile('Ada'));
  await guest.send('room:join', { ...profile('Bea'), code });
  await third.send('room:join', { ...profile('Cleo'), code });
  const original = await host.wait(state => state.phase === 'lobby' && state.players.length === 3);
  assert.equal(original.mode, 'classic');
  assert.deepEqual(original.settings, { answerSeconds: 20, roundLimit: null, maxPlayers: 6, visibility: 'private', damageMultiplier: 1, zoneDamage: 0 });
  assert.match((await guest.send('lobby:settings', { mode: 'blitz' })).error, /Only the host/);
  assert.match((await host.send('lobby:settings', { mode: 'blitz', settings: { maxPlayers: 2 } })).error, /occupied seats/);
  assert.match((await host.send('lobby:settings', { mode: 'blitz', settings: { answerSeconds: 91 } })).error, /10 to 90/);
  assert.match((await host.send('lobby:settings', { settings: { damageMultiplier: 3 } })).error, /damage modifier/);
  assert.match((await host.send('lobby:settings', { settings: { zoneDamage: 51 } })).error, /zone damage/);
  assert.match((await host.send('lobby:settings', { settings: { zoneDamage: 2.5 } })).error, /zone damage/);
  assert.equal(host.current().mode, 'classic');

  assert.equal((await host.send('lobby:settings', { mode: 'blitz' })).ok, true);
  const blitz = await guest.wait(state => state.mode === 'blitz');
  assert.equal(blitz.settings.answerSeconds, 35);
  assert.equal(blitz.blitz.maxRounds, 5);
  assert.equal((await host.send('lobby:settings', { mode: 'classic' })).ok, true);
  const classic = await guest.wait(state => state.mode === 'classic');
  assert.equal(classic.settings.answerSeconds, 20);
  assert.equal(classic.settings.roundLimit, null);

  const settings = { answerSeconds: 17, roundLimit: 2, maxPlayers: 4, visibility: 'locked', damageMultiplier: 1.5, zoneDamage: 25 };
  assert.equal((await host.send('lobby:settings', { mode: 'blitz', settings })).ok, true);
  const locked = await third.wait(state => state.settings.visibility === 'locked');
  assert.deepEqual(locked.settings, settings);
  assert.equal(locked.players.length, 3);
  assert.deepEqual((await visitor.send('lobbies:list')).lobbies, []);
  assert.match((await visitor.send('room:join', { ...profile('Dora'), code })).error, /locked/);
  assert.equal((await host.send('lobby:settings', { settings: { visibility: 'public' } })).ok, true);
  assert.deepEqual((await visitor.send('lobbies:list')).lobbies, [{ code, host: 'Ada', mode: 'blitz', players: 3, maxPlayers: 4 }]);
  assert.equal((await visitor.send('room:join', { ...profile('Dora'), code })).ok, true);

  assert.equal((await host.send('lobby:ready', { ready: true })).ok, true);
  assert.equal((await host.send('lobby:start')).ok, true);
  const open = await visitor.wait(atPhase('question', 1));
  assert.equal(open.mode, 'blitz');
  assert.equal(open.blitz.maxRounds, 2);
  assert.equal(open.endsAt - open.phaseStartedAt, 17_000);
  assert.match((await host.send('lobby:settings', { mode: 'classic' })).error, /only change in the lobby/);
});

test('players can change their own lobby profile', async context => {
  const { connect } = await serve(context);
  const [host, guest] = await Promise.all([connect(), connect()]);
  const settings = { visibility: 'public', answerSeconds: 15, roundLimit: 2, maxPlayers: 3, damageMultiplier: 1, zoneDamage: 0 };
  const { code, playerId: hostId } = await host.send('room:create', {
    ...profile('Ada'),
    mode: 'blitz',
    settings,
  });
  const seat = await guest.send('room:join', { ...profile('Bea'), code });
  const lobby = await guest.wait(atPhase('lobby'));
  assert.equal(lobby.mode, 'blitz');
  assert.deepEqual(lobby.settings, settings);
  assert.equal(lobby.blitz.maxRounds, 2);

  assert.match((await guest.send('lobby:profile', profile('  aDA '))).error, /already in use/);
  assert.match((await guest.send('lobby:profile', profile('Bea', 'unknown'))).error, /six cowboys/);
  const hostEdit = await host.send('lobby:profile', profile('Ada', 'sheriff'));
  assert.deepEqual(hostEdit.profile, profile('Ada', 'sheriff'));
  const updated = await guest.wait(state => state.players.find(player => player.id === hostId)?.avatar === 'sheriff');
  assert.equal(updated.players.find(player => player.id === hostId).name, 'Ada');
  const guestEdit = await guest.send('lobby:profile', { ...profile('  Bea   West ', 'gambler'), playerId: hostId });
  assert.deepEqual(guestEdit.profile, profile('Bea West', 'gambler'));
  const edited = await host.wait(state => state.players.find(player => player.id === seat.playerId)?.name === 'Bea West');
  assert.deepEqual(edited.players.map(({ id, name, avatar }) => ({ id, name, avatar })), [
    { id: hostId, ...profile('Ada', 'sheriff') },
    { id: seat.playerId, ...profile('Bea West', 'gambler') },
  ]);

  guest.socket.disconnect();
  const resumed = await connect();
  assert.equal((await resumed.send('room:resume', { code, token: seat.token })).ok, true);
  const resumedLobby = await resumed.wait(atPhase('lobby'));
  assert.equal(resumedLobby.players.find(player => player.id === resumedLobby.selfId).name, 'Bea West');
  assert.deepEqual(resumedLobby.settings, settings);
  await host.send('lobby:ready', { ready: true });
  await host.send('lobby:start');
  const open = await host.wait(atPhase('question', 1));
  assert.equal(open.endsAt - open.phaseStartedAt, 15_000);
  assert.equal((await resumed.wait(atPhase('question', 1))).endsAt, open.endsAt);
  assert.match((await resumed.send('lobby:profile', profile('Beatrice'))).error, /before the match starts/);
});

test('a room locked during creation permits practice bots and stays out of public listings', async context => {
  const { connect } = await serve(context);
  const [host, visitor] = await Promise.all([connect(), connect()]);
  const { code } = await host.send('room:create', { ...profile('Ada'), settings: { visibility: 'locked' } });
  assert.deepEqual((await visitor.send('lobbies:list')).lobbies, []);
  assert.match((await visitor.send('room:join', { ...profile('Bea'), code })).error, /locked/);
  assert.equal((await host.send('lobby:addBot')).ok, true);
  const lobby = await host.wait(state => state.players.some(player => player.bot));
  assert.equal(lobby.players.length, 2);
});
