import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { InvalidAnswerError } from './src/classes/Game.js';
import { AVATARS, Room } from './src/classes/Room.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PUBLIC_DIRECTORY = fileURLToPath(new URL('./public/', import.meta.url));

function makeCode(rooms) {
  let code;
  do {
    code = Array.from(randomBytes(6), byte => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
  } while (rooms.has(code));
  return code;
}

function readProfile({ name, avatar }) {
  if (typeof name !== 'string' || /\p{Cc}|\p{Cf}/u.test(name)) {
    throw new Error('Enter a name between 1 and 20 characters.');
  }
  const cleanName = name.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (!cleanName || [...cleanName].length > 20) throw new Error('Enter a name between 1 and 20 characters.');
  if (!AVATARS.includes(avatar)) throw new Error('Choose one of the six cowboys.');
  return { name: cleanName, avatar };
}

export function createServer({
  devMode = false,
  specialRounds = true,
  questions = JSON.parse(readFileSync(new URL('./src/data/questions.json', import.meta.url), 'utf8')),
  disconnectGraceMs,
  times,
  random = Math.random,
  chooseEvent,
} = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.static(PUBLIC_DIRECTORY));
  const httpServer = createHttpServer(app);
  const io = new Server(httpServer, { maxHttpBufferSize: 8_192 });
  const rooms = new Map();
  let closing = false;

  function publish(room, recipientId) {
    if (room.empty) {
      room.dispose();
      rooms.delete(room.code);
      return;
    }
    const snapshot = room.snapshot();
    for (const { socketId, playerId } of room.getConnections()) {
      if (recipientId !== undefined && playerId !== recipientId) continue;
      io.sockets.sockets.get(socketId)?.emit('state', {
        ...snapshot, selfId: playerId, canStart: snapshot.canStart && snapshot.hostId === playerId,
        ...(snapshot.blitz && { blitz: { ...snapshot.blitz, ownAnswers: room.answersFor(playerId) } }),
      });
    }
  }

  function findRoom(code) {
    const normalized = typeof code === 'string' ? code.trim().toUpperCase() : '';
    const room = rooms.get(normalized);
    if (!room) throw new Error('Room not found. Check the six-character code.');
    return room;
  }

  io.on('connection', socket => {
    socket.emit('config', { devMode });

    function handle(event, callback) {
      socket.on(event, (payload, acknowledge) => {
        if (typeof acknowledge !== 'function') return;
        try {
          const data = payload == null ? {} : payload;
          if (typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid request.');
          acknowledge({ ok: true, ...callback(data) });
        } catch (error) {
          acknowledge({
            ok: false, error: error.message,
            ...(error instanceof InvalidAnswerError ? { errorCode: 'invalid-answer' } : {}),
          });
        }
      });
    }

    function currentMembership() {
      const membership = socket.data.membership;
      if (!membership) return null;
      const room = rooms.get(membership.code);
      const player = room?.playerForSocket(membership.playerId, socket.id);
      return player ? { room, player } : null;
    }

    function memberOnly(event, callback) {
      handle(event, data => {
        const membership = currentMembership();
        if (!membership) throw new Error('Join a room first.');
        return callback(membership.room, membership.player, data);
      });
    }

    function bindSeat(room, { player, token, previous }) {
      socket.data.membership = { code: room.code, playerId: player.id };
      if (previous && previous !== socket.id) io.sockets.sockets.get(previous)?.disconnect();
      // Send the seat token in the acknowledgment before broadcasting personalized state.
      queueMicrotask(() => {
        if (!closing && rooms.get(room.code) === room) publish(room);
      });
      return { code: room.code, playerId: player.id, token };
    }

    function requireFreeSeat() {
      if (currentMembership()) throw new Error('Leave your current room first.');
    }

    handle('room:create', data => {
      requireFreeSeat();
      const profile = readProfile(data);
      const code = makeCode(rooms);
      const room = new Room(code, {
        questions, disconnectGraceMs, mode: data.mode, settings: data.settings, onChange: publish,
        gameOptions: { specialRounds, times, random, chooseEvent },
      });
      rooms.set(code, room);
      return bindSeat(room, room.addPlayer(profile, socket.id));
    });

    handle('room:join', data => {
      requireFreeSeat();
      const room = findRoom(data.code);
      return bindSeat(room, room.addPlayer(readProfile(data), socket.id));
    });

    handle('lobbies:list', () => {
      const lobbies = [];
      for (const room of rooms.values()) {
        const lobby = room.publicLobby();
        if (lobby) lobbies.push(lobby);
        if (lobbies.length === 32) break;
      }
      return { lobbies };
    });

    handle('room:resume', ({ code, token }) => {
      requireFreeSeat();
      const room = findRoom(code);
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(token)) {
        throw new Error('Invalid seat token.');
      }
      return bindSeat(room, room.resume(token, socket.id));
    });

    memberOnly('room:leave', (room, player) => {
      socket.data.membership = null;
      room.removePlayer(player);
    });
    memberOnly('chat:send', (room, player, { text }) => room.postChat(player, text));
    memberOnly('lobby:ready', (room, player, { ready }) => room.setReady(player, ready));
    memberOnly('lobby:settings', (room, player, data) => room.updateSettings(player, data));
    memberOnly('lobby:profile', (room, player, data) => room.updateProfile(player, readProfile(data)));
    memberOnly('lobby:start', (room, player) => room.start(player));
    memberOnly('lobby:addBot', (room, player) => room.addBot(player));
    memberOnly('match:answer', (room, player, { answer, round }) => room.submitAnswer(player, answer, round));
    memberOnly('match:action', (room, player, { kind, targetId, round }) => {
      room.submitAction(player, { kind, targetId }, round);
    });
    memberOnly('match:rematch', (room, player) => room.voteRematch(player));
    memberOnly('match:lobby', room => room.returnToLobby());

    socket.on('disconnect', () => {
      const membership = currentMembership();
      if (!closing && membership) membership.room.disconnect(membership.player, socket.id);
    });
  });

  function close() {
    closing = true;
    for (const room of rooms.values()) room.dispose();
    rooms.clear();
    return new Promise(resolve => io.close(resolve));
  }

  return { app, httpServer, io, close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || '0.0.0.0';
  const port = Number(process.env.PORT || 3000);
  const devMode = process.argv.includes('--dev') || process.env.DEV_MODE === '1';
  const { httpServer } = createServer({ devMode, specialRounds: process.env.SPECIAL_ROUNDS !== '0' });
  httpServer.listen(port, host, () => {
    const listenPort = httpServer.address().port;
    const localHost = host === '0.0.0.0' ? 'localhost' : host.includes(':') ? `[${host}]` : host;
    console.log(`LAST SHOT is running${devMode ? ' in practice mode' : ''}.`);
    console.log(`Local  http://${localHost}:${listenPort}`);
    if (host === '0.0.0.0') {
      for (const address of Object.values(networkInterfaces()).flat()) {
        if (!address.internal && address.family === 'IPv4') console.log(`LAN    http://${address.address}:${listenPort}`);
      }
    }
  });
}
