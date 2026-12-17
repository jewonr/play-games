require('dotenv').config();
const express = require('express');
const http = require('http');
const { randomUUID } = require('node:crypto');
const cors = require('cors');
const { Server } = require('socket.io');
const { Pool } = require('pg');

const app = express();
const ALLOWED_ORIGIN = process.env.CLIENT_URL || '*';

app.use(cors({ origin: ALLOWED_ORIGIN }));
app.use(express.json());

app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'play games realtime server' });
});

// ---------- 털실 난투: 온라인 랭킹 (Neon) ----------
const YARN_MODES = ['ffa', 'teams', 'practice', 'boss'];

app.post('/yarn/score', async (req, res) => {
  const { mode, name, score, kos, damage, won, online } = req.body || {};
  const cleanName = String(name || '').trim().slice(0, 12);
  const s = Number(score), k = Number(kos), d = Number(damage);
  if (!YARN_MODES.includes(mode) || !cleanName ||
      !Number.isInteger(s) || s < 0 || s > (mode === 'boss' ? 24800 : 20000) ||
      !Number.isInteger(k) || k < 0 || k > 30 ||
      !Number.isFinite(d) || d < 0 || d > (mode === 'boss' ? 240 : 200)) {
    return res.status(400).json({ ok: false });
  }
  if (!HAS_DB) return res.status(503).json({ ok: false });
  try {
    await pool.query(
      `INSERT INTO yarn_scores (mode, name, score, kos, damage, won, online)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [mode, cleanName, s, k, d, Boolean(won), Boolean(online)]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('yarn score error:', err);
    res.status(500).json({ ok: false });
  }
});

app.get('/yarn/ranking', async (req, res) => {
  const mode = String(req.query.mode || 'ffa');
  if (!YARN_MODES.includes(mode)) return res.status(400).json({ ok: false });
  if (!HAS_DB) return res.status(503).json({ ok: false });
  try {
    const result = await pool.query(
      `SELECT name, score, kos, damage FROM (
         SELECT DISTINCT ON (name) name, score, kos, damage
         FROM yarn_scores WHERE mode = $1
         ORDER BY name, score DESC, kos DESC
       ) best
       ORDER BY score DESC, kos DESC, name
       LIMIT 50`,
      [mode]
    );
    res.json({ ok: true, rows: result.rows });
  } catch (err) {
    console.error('yarn ranking error:', err);
    res.status(500).json({ ok: false });
  }
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: ALLOWED_ORIGIN,
    methods: ['GET', 'POST']
  }
});

const HAS_DB = Boolean(process.env.DATABASE_URL);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

async function initDB() {
  if (!HAS_DB) {
    console.warn('DATABASE_URL not set: running without database (local test mode).');
    return;
  }
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      nickname VARCHAR(30) PRIMARY KEY,
      coins INTEGER NOT NULL DEFAULT 100,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id SERIAL PRIMARY KEY,
      nickname VARCHAR(30) NOT NULL,
      message TEXT NOT NULL,
      is_system BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS yarn_scores (
      id SERIAL PRIMARY KEY,
      mode VARCHAR(10) NOT NULL,
      name VARCHAR(24) NOT NULL,
      score INTEGER NOT NULL,
      kos INTEGER NOT NULL DEFAULT 0,
      damage REAL NOT NULL DEFAULT 0,
      won BOOLEAN NOT NULL DEFAULT FALSE,
      online BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS yarn_scores_mode_score ON yarn_scores (mode, score DESC);`);
  console.log('Neon DB tables ready.');
}

const onlineUsers = new Map();

// ---------- 털실 난투 방 관리 ----------
const yarnRooms = new Map();
const YARN_WEAPONS = ['hammer', 'sword', 'whip', 'boomerang', 'nunchaku'];
const yarnName = (n) => Array.from(String(n || '').trim()).slice(0, 12).join('') || '보풀';
const yarnWeapon = (w) => (YARN_WEAPONS.includes(w) ? w : 'sword');
const yarnMode = (mode) => ['teams', 'boss'].includes(mode) ? mode : 'ffa';
function yarnVehicle(vehicle, room, player) {
  if (vehicle === 'bear' && player.bossPlayer &&
      ![...room.players.values()].some(other => other.id !== player.id && other.vehicle === 'bear')) return 'bear';
  return vehicle === 'plane' ? 'plane' : 'tank';
}
const yarnArena = (a) => { const n = parseInt(a, 10); return Number.isInteger(n) && n >= 0 && n < 10 ? n : 0; };

function yarnRoomOf(socket) {
  return socket.data.yarnRoom ? yarnRooms.get(socket.data.yarnRoom) : null;
}

function yarnSnapshot(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    bossCoop: 1,
    bossPlayer: 1,
    bearSeat: room.bearSeat ?? null,
    matchId: room.matchId ?? null,
    playing: room.playing,
    settings: room.settings,
    players: [...room.players.values()].sort((a, b) => a.seat - b.seat)
  };
}

function yarnBroadcast(room) {
  io.to('yarn:' + room.code).emit('yarn:room', yarnSnapshot(room));
}

function yarnLeave(socket) {
  const room = yarnRoomOf(socket);
  socket.data.yarnRoom = null;
  if (!room) return;
  const player = room.players.get(socket.id);
  socket.leave('yarn:' + room.code);
  if (player) {
    room.players.delete(socket.id);
    room.seats[player.seat] = null;
  }
  if (!room.players.size) {
    yarnRooms.delete(room.code);
    return;
  }
  if (room.hostId === socket.id) {
    room.hostId = [...room.players.values()].sort((a, b) => a.seat - b.seat)[0].id;
    if (room.playing && room.settings.mode === 'boss') {
      room.playing = false;
      io.to('yarn:' + room.code).emit('yarn:boss:abort', { matchId: room.matchId });
      room.matchId = null;
    }
  }
  yarnBroadcast(room);
}

function isLiveBossRoom(room, data) {
  return Boolean(room?.playing && room.settings.mode === 'boss' && data?.matchId === room.matchId);
}

function yarnBossStateBelongsTo(room, data) {
  return Boolean(data?.matchId === room.matchId && Array.isArray(data.vehicles) &&
    data.vehicles.length === (room.bearSeat == null ? 4 : 3) && Array.isArray(data.boss) &&
    Array.isArray(data.shots) && data.shots.length <= 48 &&
    Array.isArray(data.hazards) && data.hazards.length <= 24 &&
    JSON.stringify(data).length <= 8192);
}

io.on('connection', (socket) => {
  socket.on('user:join', async (rawNickname) => {
    const nickname = String(rawNickname || '').trim().slice(0, 20);
    if (!nickname) return;

    socket.data.nickname = nickname;
    onlineUsers.set(socket.id, nickname);

    try {
      const userRes = await pool.query(
        `INSERT INTO users (nickname, coins)
         VALUES ($1, 100)
         ON CONFLICT (nickname) DO UPDATE SET updated_at = CURRENT_TIMESTAMP
         RETURNING nickname, coins`,
        [nickname]
      );

      const msgRes = await pool.query(
        `SELECT id, nickname, message, is_system, created_at
         FROM messages
         ORDER BY id DESC
         LIMIT 50`
      );

      socket.emit('user:init', {
        nickname: userRes.rows[0].nickname,
        coins: userRes.rows[0].coins,
        history: msgRes.rows.reverse()
      });

      io.emit('online:count', onlineUsers.size);
    } catch (err) {
      console.error('user:join error:', err);
      socket.emit('error:msg', '데이터베이스 연결 중 오류가 발생했습니다.');
    }
  });

  socket.on('chat:send', async (rawText) => {
    const nickname = socket.data.nickname;
    const message = String(rawText || '').trim().slice(0, 300);
    if (!nickname || !message) return;

    try {
      const res = await pool.query(
        `INSERT INTO messages (nickname, message, is_system)
         VALUES ($1, $2, FALSE)
         RETURNING id, nickname, message, is_system, created_at`,
        [nickname, message]
      );
      io.emit('chat:new', res.rows[0]);
    } catch (err) {
      console.error('chat:send error:', err);
    }
  });

  socket.on('coin:update', async ({ delta, reason }) => {
    const nickname = socket.data.nickname;
    const amount = parseInt(delta, 10);
    if (!nickname || Number.isNaN(amount) || amount === 0) return;

    try {
      const res = await pool.query(
        `UPDATE users
         SET coins = coins + $1, updated_at = CURRENT_TIMESTAMP
         WHERE nickname = $2 AND coins + $1 >= 0
         RETURNING coins`,
        [amount, nickname]
      );

      if (res.rowCount === 0) {
        socket.emit('coin:result', { ok: false, reason: 'playing coin이 부족합니다.' });
        return;
      }

      const newBalance = res.rows[0].coins;
      socket.emit('coin:result', { ok: true, coins: newBalance, delta: amount, reason });

      if (amount >= 50 && reason) {
        const sysText = `🎉 ${nickname}님이 [${reason}]에서 +${amount} playing coin을 획득했습니다!`;
        const sysRes = await pool.query(
          `INSERT INTO messages (nickname, message, is_system)
           VALUES ('SYSTEM', $1, TRUE)
           RETURNING id, nickname, message, is_system, created_at`,
          [sysText]
        );
        io.emit('chat:new', sysRes.rows[0]);
      }
    } catch (err) {
      console.error('coin:update error:', err);
    }
  });

  socket.on('disconnect', () => {
    onlineUsers.delete(socket.id);
    io.emit('online:count', onlineUsers.size);
    yarnLeave(socket);
  });

  // ---------- 털실 난투: 실시간 멀티플레이 방 ----------
  socket.on('yarn:join', ({ code, name, weapon, vehicle, arena, mode, bossCoop, bossPlayer } = {}) => {
    yarnLeave(socket);
    const roomCode = String(code || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 6).toUpperCase();
    if (!roomCode) return socket.emit('yarn:error', '방 코드를 입력해 주세요.');
    let room = yarnRooms.get(roomCode);
    if (!room) {
      room = {
        code: roomCode,
        hostId: socket.id,
        seats: [null, null, null, null],
        players: new Map(),
        settings: { arena: mode === 'boss' ? 0 : yarnArena(arena), mode: yarnMode(mode) },
        playing: false
      };
      yarnRooms.set(roomCode, room);
    }
    if (room.playing) return socket.emit('yarn:error', '이 방은 경기 중이에요. 끝난 뒤에 다시 들어와 주세요.');
    const seat = room.seats.indexOf(null);
    if (seat < 0) return socket.emit('yarn:error', '방이 꽉 찼어요. (최대 4명)');
    room.seats[seat] = socket.id;
    const player = {
      id: socket.id, seat, name: yarnName(name), weapon: yarnWeapon(weapon),
      bossCoop: bossCoop === 1, bossPlayer: bossPlayer === 1
    };
    player.vehicle = yarnVehicle(vehicle, room, player);
    room.players.set(socket.id, player);
    socket.data.yarnRoom = roomCode;
    socket.join('yarn:' + roomCode);
    yarnBroadcast(room);
  });

  socket.on('yarn:leave', () => yarnLeave(socket));

  socket.on('yarn:update', ({ name, weapon, vehicle } = {}) => {
    const room = yarnRoomOf(socket);
    const player = room && room.players.get(socket.id);
    if (!player || room.playing) return;
    player.name = yarnName(name);
    player.weapon = yarnWeapon(weapon);
    if (vehicle !== undefined) {
      const selected = yarnVehicle(vehicle, room, player);
      if (vehicle === 'bear' && selected !== 'bear') socket.emit('yarn:boss:notice', '곰인형은 한 명만 고를 수 있어요.');
      player.vehicle = selected;
    }
    yarnBroadcast(room);
  });

  socket.on('yarn:settings', ({ arena, mode } = {}) => {
    const room = yarnRoomOf(socket);
    if (!room || room.hostId !== socket.id || room.playing) return;
    room.settings = { arena: mode === 'boss' ? 0 : yarnArena(arena), mode: yarnMode(mode) };
    yarnBroadcast(room);
  });

  socket.on('yarn:start', ({ botWeapons } = {}) => {
    const room = yarnRoomOf(socket);
    if (!room || room.hostId !== socket.id || room.playing) return;
    if (room.settings.mode === 'boss' && [...room.players.values()].some(player => !player.bossCoop)) {
      socket.emit('yarn:boss:notice', '모두 게임 페이지를 새로고침한 뒤 방에 다시 들어와 주세요.');
      return;
    }
    const bear = room.settings.mode === 'boss'
      ? [...room.players.values()].find(player => player.vehicle === 'bear')
      : null;
    if (bear && [...room.players.values()].some(player => !player.bossPlayer)) {
      socket.emit('yarn:boss:notice', '곰인형 조종 기능을 쓰려면 모두 새 게임 화면으로 접속해 주세요.');
      return;
    }
    room.bearSeat = bear?.seat ?? null;
    room.matchId = randomUUID();
    room.playing = true;
    const weapons = [0, 1, 2, 3].map((i) => yarnWeapon(Array.isArray(botWeapons) ? botWeapons[i] : null));
    io.to('yarn:' + room.code).emit('yarn:start', {
      ...yarnSnapshot(room),
      botWeapons: weapons
    });
  });

  socket.on('yarn:end', (finalState) => {
    const room = yarnRoomOf(socket);
    if (!room || room.hostId !== socket.id || !room.playing) return;
    const boss = room.settings.mode === 'boss';
    if (boss && !yarnBossStateBelongsTo(room, finalState)) return;
    room.playing = false;
    socket.to('yarn:' + room.code).emit('yarn:end', boss ? finalState : undefined);
    yarnBroadcast(room);
  });

  socket.on('yarn:boss:input', (data) => {
    const room = yarnRoomOf(socket);
    if (!isLiveBossRoom(room, data) || socket.id === room.hostId) return;
    const player = room.players.get(socket.id);
    if (!player || ![-1, 0, 1].includes(data.turn) || ![-1, 0, 1].includes(data.drive)) return;
    io.to(room.hostId).emit('yarn:boss:input', {
      matchId: room.matchId, seat: player.seat, turn: data.turn, drive: data.drive,
      up: data.up === true, fire: data.fire === true,
      special: data.special === true, swap: data.swap === true
    });
  });

  socket.on('yarn:boss:state', (data) => {
    const room = yarnRoomOf(socket);
    if (!isLiveBossRoom(room, data) || socket.id !== room.hostId || !yarnBossStateBelongsTo(room, data)) return;
    socket.to('yarn:' + room.code).volatile.emit('yarn:boss:state', data);
  });

  // 위치·동작 상태는 같은 방 사람들에게 그대로 전달 (끊겨도 되는 volatile 전송)
  socket.on('yarn:state', (data) => {
    const room = yarnRoomOf(socket);
    if (!room || !data || room.settings.mode === 'boss') return;
    socket.to('yarn:' + room.code).volatile.emit('yarn:state', data);
  });

  // 맞은 캐릭터를 조종하는 사람(봇이면 방장)에게 피격을 전달
  socket.on('yarn:hit', ({ seat, from, amount, push } = {}) => {
    const room = yarnRoomOf(socket);
    if (!room || room.settings.mode === 'boss' || !Number.isInteger(seat) || seat < 0 || seat > 3) return;
    const a = Number(amount), p = Number(push);
    if (!Number.isFinite(a) || a <= 0 || a > 5 || !Number.isFinite(p) || p < 0 || p > 30) return;
    const target = room.seats[seat] || room.hostId;
    if (target === socket.id) return;
    io.to(target).emit('yarn:hit', { seat, from: Number(from), amount: a, push: p });
  });

  socket.on('yarn:heal', ({ seat } = {}) => {
    const room = yarnRoomOf(socket);
    if (!room || room.settings.mode === 'boss' || room.hostId !== socket.id || !Number.isInteger(seat)) return;
    const target = room.seats[seat];
    if (target && target !== socket.id) io.to(target).emit('yarn:heal', { seat });
  });
});

const PORT = process.env.PORT || 3000;
initDB()
  .then(() => {
    server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
  })
  .catch((err) => {
    console.error('Failed to initialize DB:', err);
    process.exit(1);
  });
