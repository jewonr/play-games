require('dotenv').config();
const express = require('express');
const http = require('http');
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

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: ALLOWED_ORIGIN,
    methods: ['GET', 'POST']
  }
});

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

async function initDB() {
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
  console.log('Neon DB tables ready.');
}

const onlineUsers = new Map();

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
