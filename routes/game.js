const router = require('express').Router();
const crypto = require('crypto');
const GameSession = require('../models/GameSession');
const Quiz = require('../models/Quiz');
const { auth } = require('../middleware/auth');

const genCode = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i=0;i<6;i++) code += chars[Math.floor(Math.random()*chars.length)];
  return code;
};

// POST /api/game/create
router.post('/create', auth, async (req, res) => {
  try {
    const { quizId } = req.body;
    const quiz = await Quiz.findById(quizId);
    if (!quiz) return res.status(404).json({ error: 'Квиз не найден' });

    let code, exists = true;
    while (exists) {
      code = genCode();
      exists = await GameSession.findOne({ code, status: { $ne: 'finished' } });
    }

    const session = await new GameSession({ quiz: quizId, host: req.user._id, code }).save();
    await session.populate('quiz', 'title questions timeLimitPerQuestion');

    res.json({ session, code });
  } catch { res.status(500).json({ error: 'Ошибка создания' }); }
});

// GET /api/game/join/:code
router.get('/join/:code', async (req, res) => {
  try {
    const session = await GameSession.findOne({
      code: req.params.code.toUpperCase(),
      status: { $in: ['waiting','active'] }
    }).populate('quiz','title');

    if (!session) return res.status(404).json({ error: 'Игра не найдена. Проверь код.' });
    res.json({
      sessionId: session._id,
      code: session.code,
      status: session.status,
      quizTitle: session.quiz.title,
      playerCount: session.players.length
    });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

// GET /api/game/:id — session details
router.get('/:id', async (req, res) => {
  try {
    const session = await GameSession.findById(req.params.id)
      .populate('quiz','title questions timeLimitPerQuestion')
      .populate('players.userId','name avatar');
    if (!session) return res.status(404).json({ error: 'Сессия не найдена' });
    res.json({ session });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

// GET /api/game/:id/leaderboard
router.get('/:id/leaderboard', async (req, res) => {
  try {
    const session = await GameSession.findById(req.params.id);
    if (!session) return res.status(404).json({ error: 'Не найдено' });

    const lb = [...session.players]
      .sort((a,b) => b.score - a.score)
      .map((p,i) => ({
        rank:   i+1,
        name:   p.nickname,
        avatar: p.avatar,
        score:  p.score,
        correct: p.answers.filter(a=>a.isCorrect).length,
        total:   p.answers.length
      }));

    res.json({ leaderboard: lb });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

// GET /api/game/history/my — player's game history
router.get('/history/my', auth, async (req, res) => {
  try {
    const sessions = await GameSession.find({
      'players.userId': req.user._id,
      status: 'finished'
    }).populate('quiz','title').sort({ finishedAt: -1 }).limit(20);

    const history = sessions.map(s => {
      const me = s.players.find(p => p.userId?.toString() === req.user._id.toString());
      const rank = [...s.players].sort((a,b)=>b.score-a.score).findIndex(p => p.userId?.toString() === req.user._id.toString()) + 1;
      return {
        sessionId: s._id,
        quizTitle: s.quiz?.title,
        score: me?.score || 0,
        rank,
        totalPlayers: s.players.length,
        playedAt: s.finishedAt
      };
    });

    res.json({ history });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

module.exports = router;
