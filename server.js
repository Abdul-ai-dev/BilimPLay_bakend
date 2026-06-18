require('dotenv').config();
const express    = require('express');
const http       = require('http');
const { Server } = require('socket.io');
const mongoose   = require('mongoose');
const cors       = require('cors');
const helmet     = require('helmet');
const compression= require('compression');
const rateLimit  = require('express-rate-limit');
const path       = require('path');
const jwt        = require('jsonwebtoken');

const app    = express();
const server = http.createServer(app);

// ── CORS — only your domain ──────────
const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:3000').split(',').map(s=>s.trim());
const corsOptions = {
  origin: (origin, cb) => {
    // Allow same-origin, Netlify, Render
    if (!origin || allowedOrigins.some(o=>origin.startsWith(o))) return cb(null, true);
    cb(new Error('Not allowed by CORS'));
  },
  credentials: true
};

const io = new Server(server, {
  cors: { origin: allowedOrigins, methods:['GET','POST'], credentials: true },
  pingTimeout: 60000,
  pingInterval: 25000
});

// ── SECURITY HEADERS ─────────────────
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc:  ["'self'","'unsafe-inline'","https://fonts.googleapis.com"],
      styleSrc:   ["'self'","'unsafe-inline'","https://fonts.googleapis.com","https://fonts.gstatic.com"],
      fontSrc:    ["'self'","https://fonts.gstatic.com"],
      imgSrc:     ["'self'","data:","blob:"],
      connectSrc: ["'self'","https://api.anthropic.com","wss:","ws:"],
    }
  }
}));
app.use(compression());
app.use(cors(corsOptions));
app.use(express.json({ limit:'512kb' })); // limit body size
app.use(express.urlencoded({ extended:true, limit:'512kb' }));

// ── TRUST PROXY (for Render/Netlify) ─
app.set('trust proxy', 1);

// ── GLOBAL RATE LIMITS ───────────────
const globalLimit = rateLimit({ windowMs:15*60*1000, max:500, standardHeaders:true, legacyHeaders:false });
const authLimit   = rateLimit({ windowMs:15*60*1000, max:15,  message:{ error:'Слишком много попыток' } });
app.use('/api/', globalLimit);
app.use('/api/auth/login',    authLimit);
app.use('/api/auth/register', authLimit);

// ── STATIC (frontend) ────────────────
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: '1d',
  etag: true
}));

// ── DATABASE ─────────────────────────
mongoose.connect(process.env.MONGODB_URI, {
  maxPoolSize: 10,
  serverSelectionTimeoutMS: 5000,
  socketTimeoutMS: 45000
})
.then(()  => console.log('✅ MongoDB connected'))
.catch(e  => console.error('❌ MongoDB error:', e.message));

mongoose.connection.on('error', e => console.error('MongoDB error:', e.message));

// ── ROUTES ───────────────────────────
app.use('/api/auth',        require('./routes/auth'));
app.use('/api/quiz',        require('./routes/quiz'));
app.use('/api/game',        require('./routes/game'));
app.use('/api/store',       require('./routes/store'));
app.use('/api/leaderboard', require('./routes/leaderboard'));
app.use('/api/admin',       require('./routes/admin'));

// Admin panel
app.get('/admin', (_req,res)=>res.sendFile(require('path').join(__dirname,'public','admin.html')));

app.get('/api/health', (_req, res) => res.json({ status:'ok', ts:Date.now(), env: process.env.NODE_ENV }));

// ── ERROR HANDLER ────────────────────
app.use((err, req, res, _next) => {
  console.error(err.message);
  if (err.message === 'Not allowed by CORS') return res.status(403).json({ error:'CORS error' });
  res.status(500).json({ error:'Внутренняя ошибка сервера' });
});

// ══════════════════════════════════════
//   SOCKET.IO — Real-time Multiplayer
//   Only real players. No bots in stats.
// ══════════════════════════════════════
const GameSession = require('./models/GameSession');
const User        = require('./models/User');
const Leaderboard = require('./models/Leaderboard');

// Map: sessionId → Set(socketIds who answered current question)
const answeredMap = new Map();
const questionTimers = new Map();

// ── SOCKET AUTH MIDDLEWARE ───────────
io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (token) {
      const { userId } = jwt.verify(token, process.env.JWT_SECRET);
      socket.userId = userId;
    }
  } catch { /* guest — ok */ }
  next();
});

io.on('connection', (socket) => {

  // HOST opens room
  socket.on('host:room', async ({ sessionId }) => {
    try {
      // Verify host owns this session
      const session = await GameSession.findById(sessionId).populate('quiz');
      if (!session) return socket.emit('error', { msg:'Сессия не найдена' });
      if (socket.userId && session.host.toString() !== socket.userId.toString()) {
        return socket.emit('error', { msg:'Нет прав' });
      }
      socket.join(`room:${sessionId}`);
      socket.sessionId = sessionId;
      socket.role = 'host';
      socket.emit('host:ready', {
        code: session.code,
        quizTitle: session.quiz?.title,
        questionCount: session.quiz?.questions?.length || 0,
        players: session.players.map(p=>({ name:p.nickname, av:p.avatar, score:p.score }))
      });
    } catch { socket.emit('error', { msg:'Ошибка' }); }
  });

  // PLAYER joins by code
  socket.on('player:join', async ({ code, nickname, avatar='🎮' }) => {
    try {
      if (!code || typeof code !== 'string' || !/^[A-Z0-9]{4,8}$/.test(code.trim().toUpperCase())) {
        return socket.emit('join:error', { msg:'Неверный код' });
      }
      if (!nickname || typeof nickname !== 'string' || nickname.length > 30) {
        return socket.emit('join:error', { msg:'Неверный никнейм' });
      }

      const session = await GameSession.findOne({
        code: code.toUpperCase(),
        status: { $in:['waiting','active'] }
      }).populate('quiz','title');

      if (!session) return socket.emit('join:error', { msg:'Игра не найдена' });

      // Reconnect existing player
      const existing = session.players.find(p =>
        (socket.userId && p.userId?.toString() === socket.userId) ||
        p.socketId === socket.id
      );

      if (existing) {
        existing.socketId  = socket.id;
        existing.connected = true;
      } else {
        if (session.players.filter(p=>p.connected).length >= 100) {
          return socket.emit('join:error', { msg:'Комната заполнена' });
        }
        session.players.push({
          userId:   socket.userId || undefined,
          nickname: nickname.trim(),
          avatar:   typeof avatar === 'string' ? avatar.substring(0,10) : '🎮',
          socketId: socket.id,
          score:0, answers:[], bonuses:[], connected:true
        });
      }
      await session.save();

      socket.join(`room:${session._id}`);
      socket.sessionId = session._id.toString();
      socket.role      = 'player';
      socket.nickname  = nickname.trim();

      socket.emit('join:ok', {
        sessionId: session._id,
        quizTitle: session.quiz?.title,
        status:    session.status,
        currentQuestion: session.currentQuestion
      });

      const players = session.players.filter(p=>p.connected)
        .map(p=>({ name:p.nickname, av:p.avatar, score:p.score }));
      io.to(`room:${session._id}`).emit('players:update', { players, count:players.length });

    } catch(e) {
      console.error('join error:', e);
      socket.emit('join:error', { msg:'Ошибка подключения' });
    }
  });

  // HOST starts game
  socket.on('host:start', async ({ sessionId }) => {
    try {
      const session = await GameSession.findById(sessionId).populate('quiz');
      if (!session || session.status !== 'waiting') return;
      if (socket.userId && session.host.toString() !== socket.userId.toString()) return;

      session.status = 'active';
      session.startedAt = new Date();
      session.currentQuestion = 0;
      await session.save();

      answeredMap.set(sessionId, new Set());

      const q = session.quiz.questions[0];
      io.to(`room:${sessionId}`).emit('game:question', {
        questionIndex: 0,
        total: session.quiz.questions.length,
        text:  q.text,
        options: q.options,
        timeLimit: q.timeLimit || 20,
        points: q.points || 100
      });
      scheduleNext(sessionId, session.quiz, 0);
    } catch(e) { console.error('start error:', e); }
  });

  // PLAYER submits answer
  socket.on('player:answer', async ({ sessionId, questionIndex, selectedOption, timeMs }) => {
    try {
      // Validate inputs
      if (!sessionId || typeof questionIndex !== 'number' || typeof selectedOption !== 'number' || typeof timeMs !== 'number') return;
      if (selectedOption < 0 || selectedOption > 3) return;

      const session = await GameSession.findById(sessionId).populate('quiz');
      if (!session || session.status !== 'active') return;
      if (session.currentQuestion !== questionIndex) return;

      const q = session.quiz.questions[questionIndex];
      if (!q) return;

      const player = session.players.find(p => p.socketId === socket.id);
      if (!player || !player.connected) return;

      // Prevent duplicate answer
      if (player.answers.some(a => a.questionIndex === questionIndex)) return;

      const isCorrect = selectedOption === q.correctIndex;
      const tl = q.timeLimit || 20;
      const timeBonus = isCorrect ? Math.round(Math.max(0, tl*1000 - timeMs) / (tl*1000) * 50) : 0;
      const points = isCorrect ? (q.points || 100) + timeBonus : 0;

      player.score += points;
      player.answers.push({ questionIndex, selectedOption, isCorrect, timeMs, pointsEarned:points });
      await session.save();

      const answered = answeredMap.get(sessionId) || new Set();
      answered.add(socket.id);
      answeredMap.set(sessionId, answered);

      socket.emit('answer:result', {
        isCorrect,
        pointsEarned: points,
        correctIndex: q.correctIndex,
        explanation: q.explanation,
        yourScore: player.score
      });

      // Push live leaderboard
      const lb = buildLb(session.players);
      io.to(`room:${sessionId}`).emit('leaderboard:live', { leaderboard:lb });

      // All connected answered → advance early
      const connected = session.players.filter(p=>p.connected);
      if (answered.size >= connected.length) {
        io.to(`room:${sessionId}`).emit('question:allanswered', {});
      }
    } catch(e) { console.error('answer error:', e); }
  });

  // PLAYER uses bonus
  socket.on('player:bonus', async ({ sessionId, bonus }) => {
    try {
      const allowed = ['fifty50','freeze','skip','x2','shield','lightning'];
      if (!allowed.includes(bonus)) return;
      if (!socket.userId) return;
      const user = await User.findById(socket.userId);
      if (!user || !user.inventory[bonus] || user.inventory[bonus] < 1) {
        return socket.emit('bonus:error', { msg:'Нет бонуса' });
      }
      user.inventory[bonus] -= 1;
      await user.save();
      socket.emit('bonus:ok', { bonus, inventory:user.inventory });
    } catch { socket.emit('bonus:error', { msg:'Ошибка' }); }
  });

  // Disconnect
  socket.on('disconnect', async () => {
    if (!socket.sessionId) return;
    try {
      const session = await GameSession.findById(socket.sessionId);
      if (!session) return;
      const player = session.players.find(p=>p.socketId===socket.id);
      if (player) { player.connected = false; await session.save(); }
      const connected = session.players.filter(p=>p.connected);
      io.to(`room:${socket.sessionId}`).emit('players:update', {
        players: connected.map(p=>({ name:p.nickname, av:p.avatar, score:p.score })),
        count: connected.length
      });
    } catch {}
  });
});

// ── QUESTION SCHEDULER ────────────────
function scheduleNext(sessionId, quiz, currentIdx) {
  if (questionTimers.has(sessionId)) clearTimeout(questionTimers.get(sessionId));
  const q = quiz.questions[currentIdx];
  const delay = ((q?.timeLimit || 20) + 4) * 1000;
  const timer = setTimeout(() => advanceQuestion(sessionId, quiz, currentIdx), delay);
  questionTimers.set(sessionId, timer);
}

async function advanceQuestion(sessionId, quiz, currentIdx) {
  try {
    const session = await GameSession.findById(sessionId).populate('quiz');
    if (!session || session.status !== 'active') return;
    if (session.currentQuestion !== currentIdx) return;

    const nextIdx = currentIdx + 1;
    if (nextIdx >= session.quiz.questions.length) {
      // ── GAME OVER ──
      session.status = 'finished';
      session.finishedAt = new Date();
      await session.save();

      const finalLb = buildLb(session.players);
      io.to(`room:${sessionId}`).emit('game:over', { leaderboard:finalLb });

      // Update ONLY real players — no bots
      for (let i=0; i<session.players.length; i++) {
        const p = session.players[i];
        if (!p.userId) continue; // skip guests/bots
        try {
          await User.findByIdAndUpdate(p.userId, {
            $inc: {
              'stats.quizzesTaken': 1,
              'stats.totalScore': p.score,
              'stats.correctAnswers': p.answers.filter(a=>a.isCorrect).length,
              'stats.totalAnswers': p.answers.length,
              'stats.gamesWon': i===0 ? 1 : 0,
              xp: Math.round(p.score/10),
              coins: i===0 ? 50 : i<3 ? 20 : 5
            }
          });
          await Leaderboard.findOneAndUpdate(
            { user: p.userId },
            {
              $inc: { totalScore:p.score, gamesPlayed:1, gamesWon: i===0?1:0 },
              $set: { name:p.nickname, avatar:p.avatar, updatedAt:new Date() }
            },
            { upsert:true }
          );
        } catch(e) { console.error('lb update error:', e.message); }
      }

      await session.quiz.constructor.findByIdAndUpdate(session.quiz._id, { $inc:{ totalPlays:1 } });
      answeredMap.delete(sessionId);
      questionTimers.delete(sessionId);

    } else {
      session.currentQuestion = nextIdx;
      await session.save();
      answeredMap.set(sessionId, new Set());

      const q = session.quiz.questions[nextIdx];
      io.to(`room:${sessionId}`).emit('game:question', {
        questionIndex: nextIdx,
        total: session.quiz.questions.length,
        text: q.text,
        options: q.options,
        timeLimit: q.timeLimit || 20,
        points: q.points || 100
      });
      scheduleNext(sessionId, session.quiz, nextIdx);
    }
  } catch(e) { console.error('advance error:', e); }
}

function buildLb(players) {
  return [...players]
    .sort((a,b) => b.score - a.score)
    .map((p,i) => ({
      rank:    i+1,
      name:    p.nickname,
      avatar:  p.avatar,
      score:   p.score,
      correct: p.answers.filter(a=>a.isCorrect).length,
      total:   p.answers.length,
      connected: p.connected
    }));
}

// ── GLOBAL LB BROADCAST every 30s ────
setInterval(async () => {
  try {
    const top = await Leaderboard.find()
      .sort({ totalScore:-1 }).limit(10)
      .populate('user','name avatar level');
    const lb = top.map((e,i) => ({
      rank:        i+1,
      name:        e.user?.name || e.name,
      avatar:      e.user?.avatar || e.avatar,
      level:       e.user?.level || e.level,
      totalScore:  e.totalScore,
      gamesPlayed: e.gamesPlayed,
      gamesWon:    e.gamesWon
    }));
    io.emit('global:leaderboard', { leaderboard:lb, ts:Date.now() });
  } catch {}
}, 30000);

// ── SPA FALLBACK ─────────────────────
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// ── START ─────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`🚀 BilimPlay: http://localhost:${PORT}`));

// Graceful shutdown
process.on('SIGTERM', () => { server.close(() => { mongoose.connection.close(); process.exit(0); }); });
