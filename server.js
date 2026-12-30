const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');

const app = express();
app.use(cors({ origin: '*' }));
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  transports: ['websocket', 'polling']
});

const rooms = new Map();

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  } while (rooms.has(code));
  return code;
}

function serializeRoom(room) {
  return {
    code: room.code,
    game: room.game,
    trackId: room.trackId || null,
    hostId: room.hostId,
    status: room.status,
    maxPlayers: room.maxPlayers,
    playerCount: room.players.size,
    players: Array.from(room.players.values())
  };
}

function cleanupPlayer(socket) {
  const code = socket.data.roomCode;
  if (!code) return;
  const room = rooms.get(code);
  socket.data.roomCode = null;
  if (!room) return;
  room.players.delete(socket.id);
  socket.leave(code);
  if (room.players.size === 0) {
    rooms.delete(code);
    return;
  }
  if (room.hostId === socket.id) {
    room.hostId = room.players.keys().next().value;
  }
  io.to(code).emit('room_update', serializeRoom(room));
  io.to(code).emit('player_left', { id: socket.id });
}

app.get('/', (req, res) => {
  res.json({
    ok: true,
    service: 'Batata Games Online Server',
    rooms: rooms.size,
    uptimeSec: Math.floor(process.uptime())
  });
});

app.get('/rooms', (req, res) => {
  const game = req.query.game || null;
  const list = [];
  for (const room of rooms.values()) {
    if (game && room.game !== game) continue;
    if (room.status === 'waiting' && room.players.size < room.maxPlayers) {
      list.push(serializeRoom(room));
    }
  }
  res.json({ rooms: list });
});

io.on('connection', (socket) => {
  socket.on('create_room', (payload = {}, cb) => {
    cleanupPlayer(socket);
    const code = payload.code && /^[A-Z0-9]{4,8}$/.test(String(payload.code).toUpperCase())
      ? String(payload.code).toUpperCase()
      : makeCode();
    if (rooms.has(code)) {
      if (typeof cb === 'function') cb({ ok: false, error: 'room_exists' });
      return;
    }
    const game = payload.game === 'car-park' ? 'car-park' : 'drift-race-tracks';
    const maxPlayers = Math.max(2, Math.min(8, Number(payload.maxPlayers) || 4));
    const player = {
      id: socket.id,
      uid: payload.uid || null,
      name: String(payload.name || 'لاعب بطاطا').slice(0, 24),
      car: String(payload.car || 'default').slice(0, 24),
      color: String(payload.color || '#facc15').slice(0, 16),
      ready: true, hp: 100, alive: true,
      x: 0, y: 0, z: 0, yaw: 0, speed: 0, lap: 1
    };
    const room = {
      code, game, trackId: payload.trackId || 'drift-gp',
      hostId: socket.id, status: 'waiting', maxPlayers,
      createdAt: Date.now(),
      players: new Map([[socket.id, player]]),
      finished: []
    };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    const info = serializeRoom(room);
    if (typeof cb === 'function') cb({ ok: true, room: info, myId: socket.id });
    socket.emit('room_update', info);
  });

  socket.on('join_room', (payload = {}, cb) => {
    const code = String(payload.code || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      if (typeof cb === 'function') cb({ ok: false, error: 'room_not_found' });
      return;
    }
    if (room.players.size >= room.maxPlayers && !room.players.has(socket.id)) {
      if (typeof cb === 'function') cb({ ok: false, error: 'room_full' });
      return;
    }
    cleanupPlayer(socket);
    const player = {
      id: socket.id,
      uid: payload.uid || null,
      name: String(payload.name || 'لاعب بطاطا').slice(0, 24),
      car: String(payload.car || 'default').slice(0, 24),
      color: String(payload.color || '#38bdf8').slice(0, 16),
      ready: true, hp: 100, alive: true,
      x: 0, y: 0, z: 0, yaw: 0, speed: 0, lap: 1
    };
    room.players.set(socket.id, player);
    socket.join(code);
    socket.data.roomCode = code;
    const info = serializeRoom(room);
    if (typeof cb === 'function') cb({ ok: true, room: info, myId: socket.id });
    io.to(code).emit('room_update', info);
    socket.to(code).emit('player_joined', player);
  });

  socket.on('start_match', (payload = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.hostId !== socket.id) return;
    room.status = 'playing';
    room.finished = [];
    if (payload.trackId) room.trackId = payload.trackId;
    for (const p of room.players.values()) {
      p.hp = 100; p.alive = true; p.lap = 1;
    }
    io.to(room.code).emit('match_started', {
      room: serializeRoom(room),
      startAt: Date.now() + 2000
    });
  });

  socket.on('player_state', (s = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const p = room.players.get(socket.id);
    if (!p) return;
    if (Number.isFinite(s.x)) p.x = s.x;
    if (Number.isFinite(s.y)) p.y = s.y;
    if (Number.isFinite(s.z)) p.z = s.z;
    if (Number.isFinite(s.yaw)) p.yaw = s.yaw;
    if (Number.isFinite(s.speed)) p.speed = s.speed;
    if (Number.isFinite(s.lap)) p.lap = s.lap;
    if (Number.isFinite(s.hp)) p.hp = Math.max(0, Math.min(100, s.hp));
    if (typeof s.alive === 'boolean') p.alive = s.alive;
    socket.to(room.code).emit('player_moved', {
      id: socket.id, x: p.x, y: p.y, z: p.z, yaw: p.yaw,
      speed: p.speed, lap: p.lap, hp: p.hp, alive: p.alive, drift: !!s.drift
    });
  });

  socket.on('car_fire', (data = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    socket.to(room.code).emit('car_fired', {
      id: socket.id,
      x: Number(data.x) || 0, y: Number(data.y) || 0, z: Number(data.z) || 0,
      yaw: Number(data.yaw) || 0,
      weapon: String(data.weapon || 'bullet').slice(0, 16)
    });
  });

  socket.on('car_hit', (data = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const target = room.players.get(data.targetId);
    if (!target || !target.alive) return;
    const dmg = Math.max(1, Math.min(100, Number(data.dmg) || 15));
    target.hp = Math.max(0, target.hp - dmg);
    io.to(room.code).emit('player_damaged', {
      targetId: target.id, attackerId: socket.id, hp: target.hp, dmg
    });
    if (target.hp <= 0) {
      target.alive = false;
      io.to(room.code).emit('player_eliminated', { targetId: target.id, attackerId: socket.id });
      const alivePlayers = Array.from(room.players.values()).filter((p) => p.alive);
      if (alivePlayers.length <= 1 && room.players.size >= 2) {
        room.status = 'waiting';
        io.to(room.code).emit('match_ended', {
          winnerId: alivePlayers[0]?.id || socket.id,
          winnerName: alivePlayers[0]?.name || ''
        });
      }
    }
  });

  socket.on('race_finish', (data = {}) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    if (room.finished.find((f) => f.id === socket.id)) return;
    const p = room.players.get(socket.id);
    const entry = {
      id: socket.id, name: p?.name || 'لاعب',
      place: room.finished.length + 1, timeMs: Number(data.timeMs) || 0
    };
    room.finished.push(entry);
    io.to(room.code).emit('player_finished', entry);
    if (room.finished.length >= room.players.size) {
      room.status = 'waiting';
      io.to(room.code).emit('race_ended', { standings: room.finished });
    }
  });

  socket.on('leave_room', () => cleanupPlayer(socket));
  socket.on('disconnect', () => cleanupPlayer(socket));
});

setInterval(() => {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    if (room.players.size === 0 || room.createdAt < cutoff) rooms.delete(code);
  }
}, 10 * 60 * 1000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Batata Games Server running on port ${PORT}`));
