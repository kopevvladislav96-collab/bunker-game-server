import cors from 'cors';
import express from 'express';
import http from 'node:http';
import os from 'node:os';
import { Server } from 'socket.io';
import {
  advancePhase,
  castVote,
  createRoom,
  ensureRoomLoaded,
  forceFinalizeVoting,
  getRoom,
  handleDisconnect,
  joinRoom,
  persistRoom,
  revealTrait,
  serializeRoomForPlayer,
  startGame,
  updateSettings,
  useSpecialCard,
} from './gameEngine.js';
import { Room, TraitKey } from './types.js';
import { getLeaderboard, getPlayerStats } from './store.js';

const PORT = Number(process.env.PORT || 3001);

const app = express();
app.use(cors());
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'bunker-server' });
});

app.get('/stats/:name', async (req, res) => {
  const stats = await getPlayerStats(req.params.name || '');
  const winRate = stats.games > 0 ? Math.round((stats.wins / stats.games) * 100) : 0;
  res.json({ ...stats, winRate });
});

app.get('/leaderboard', async (_req, res) => {
  const list = await getLeaderboard(20);
  res.json(
    list.map((s) => ({
      ...s,
      winRate: s.games > 0 ? Math.round((s.wins / s.games) * 100) : 0,
    }))
  );
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
});

function broadcastRoom(room: Room) {
  persistRoom(room);
  for (const p of room.players) {
    if (p.connected && p.socketId) {
      io.to(p.socketId).emit('room:state', serializeRoomForPlayer(room, p.id));
    }
  }
}

io.on('connection', (socket) => {
  socket.on(
    'room:create',
    (payload: { playerName: string }, cb?: (res: { ok: boolean; playerId?: string; roomCode?: string; error?: string }) => void) => {
      const { room, player } = createRoom(socket.id, payload?.playerName || 'Хост');
      socket.join(room.code);
      cb?.({ ok: true, playerId: player.id, roomCode: room.code });
      broadcastRoom(room);
    }
  );

  socket.on(
    'room:join',
    async (
      payload: { code: string; playerName: string; playerId?: string },
      cb?: (res: { ok: boolean; playerId?: string; roomCode?: string; error?: string }) => void
    ) => {
      await ensureRoomLoaded(payload.code);
      const result = joinRoom(payload.code, socket.id, payload.playerName, payload.playerId);
      if (result.error || !result.room || !result.player) {
        cb?.({ ok: false, error: result.error || 'Не удалось войти' });
        return;
      }
      socket.join(result.room.code);
      cb?.({ ok: true, playerId: result.player.id, roomCode: result.room.code });
      broadcastRoom(result.room);
    }
  );

  socket.on(
    'room:settings',
    (
      payload: { code: string; playerId: string; bunkerCapacity?: number; discussionSeconds?: number },
      cb?: (res: { ok: boolean; error?: string }) => void
    ) => {
      const res = updateSettings(payload.code, payload.playerId, payload);
      if (res.error || !res.room) {
        cb?.({ ok: false, error: res.error });
        return;
      }
      cb?.({ ok: true });
      broadcastRoom(res.room);
    }
  );

  socket.on(
    'game:start',
    (payload: { code: string; playerId: string }, cb?: (res: { ok: boolean; error?: string }) => void) => {
      const res = startGame(payload.code, payload.playerId);
      if (res.error || !res.room) {
        cb?.({ ok: false, error: res.error });
        return;
      }
      cb?.({ ok: true });
      broadcastRoom(res.room);
    }
  );

  socket.on(
    'game:reveal',
    (payload: { code: string; playerId: string; trait: TraitKey }, cb?: (res: { ok: boolean; error?: string }) => void) => {
      const res = revealTrait(payload.code, payload.playerId, payload.trait);
      if (res.error || !res.room) {
        cb?.({ ok: false, error: res.error });
        return;
      }
      cb?.({ ok: true });
      broadcastRoom(res.room);
    }
  );

  socket.on(
    'game:special',
    (
      payload: { code: string; playerId: string; targetPlayerId?: string },
      cb?: (res: { ok: boolean; error?: string }) => void
    ) => {
      const res = useSpecialCard(payload.code, payload.playerId, payload.targetPlayerId);
      if (res.error || !res.room) {
        cb?.({ ok: false, error: res.error });
        return;
      }
      cb?.({ ok: true });
      broadcastRoom(res.room);
    }
  );

  socket.on(
    'game:nextPhase',
    (payload: { code: string; playerId: string }, cb?: (res: { ok: boolean; error?: string }) => void) => {
      const res = advancePhase(payload.code, payload.playerId);
      if (res.error || !res.room) {
        cb?.({ ok: false, error: res.error });
        return;
      }
      cb?.({ ok: true });
      broadcastRoom(res.room);
    }
  );

  socket.on(
    'game:vote',
    (payload: { code: string; playerId: string; targetId: string }, cb?: (res: { ok: boolean; error?: string }) => void) => {
      const res = castVote(payload.code, payload.playerId, payload.targetId);
      if (res.error || !res.room) {
        cb?.({ ok: false, error: res.error });
        return;
      }
      cb?.({ ok: true });
      broadcastRoom(res.room);
    }
  );

  socket.on(
    'game:forceFinalizeVote',
    (payload: { code: string; playerId: string }, cb?: (res: { ok: boolean; error?: string }) => void) => {
      const res = forceFinalizeVoting(payload.code, payload.playerId);
      if (res.error || !res.room) {
        cb?.({ ok: false, error: res.error });
        return;
      }
      cb?.({ ok: true });
      broadcastRoom(res.room);
    }
  );

  socket.on('room:sync', (payload: { code: string; playerId: string }) => {
    const room = getRoom(payload.code);
    if (room) {
      socket.emit('room:state', serializeRoomForPlayer(room, payload.playerId));
    }
  });

  socket.on('disconnect', () => {
    const room = handleDisconnect(socket.id);
    if (room) {
      broadcastRoom(room);
    }
  });
});

function getLocalIp(): string {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return 'localhost';
}

server.listen(PORT, '0.0.0.0', () => {
  const lanIp = getLocalIp();
  console.log(`\n☢️  Bunker Server running!`);
  console.log(`   Local: http://localhost:${PORT}`);
  console.log(`   Wi-Fi: http://${lanIp}:${PORT}\n`);
});
