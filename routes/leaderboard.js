const router = require('express').Router();
const Leaderboard = require('../models/Leaderboard');
const User = require('../models/User');
const { auth } = require('../middleware/auth');

// GET /api/leaderboard/global?limit=50
// Global all-time leaderboard — real players only, 24/7 updated
router.get('/global', async (req, res) => {
  try {
    const limit = Math.min(+req.query.limit || 50, 100);
    const entries = await Leaderboard.find()
      .sort({ totalScore: -1 })
      .limit(limit)
      .populate('user', 'name avatar level xp');

    const leaderboard = entries.map((e, i) => ({
      rank:        i + 1,
      userId:      e.user?._id,
      name:        e.user?.name || e.name,
      avatar:      e.user?.avatar || e.avatar,
      level:       e.user?.level || e.level,
      totalScore:  e.totalScore,
      gamesPlayed: e.gamesPlayed,
      gamesWon:    e.gamesWon
    }));

    res.json({ leaderboard, updatedAt: new Date() });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

// GET /api/leaderboard/weekly
router.get('/weekly', async (req, res) => {
  try {
    const since = new Date(Date.now() - 7*24*60*60*1000);
    // Weekly uses game sessions in last 7 days aggregation
    const GameSession = require('../models/GameSession');
    const result = await GameSession.aggregate([
      { $match: { status: 'finished', finishedAt: { $gte: since } } },
      { $unwind: '$players' },
      { $group: {
          _id: '$players.userId',
          weekScore: { $sum: '$players.score' },
          games: { $sum: 1 },
          nickname: { $first: '$players.nickname' }
        }
      },
      { $sort: { weekScore: -1 } },
      { $limit: 50 }
    ]);

    const ids = result.map(r => r._id).filter(Boolean);
    const users = await User.find({ _id: { $in: ids } }).select('name avatar level');
    const userMap = {};
    users.forEach(u => userMap[u._id.toString()] = u);

    const leaderboard = result.map((r, i) => ({
      rank: i + 1,
      userId: r._id,
      name: userMap[r._id?.toString()]?.name || r.nickname || 'Гость',
      avatar: userMap[r._id?.toString()]?.avatar || '🎮',
      level: userMap[r._id?.toString()]?.level || 1,
      weekScore: r.weekScore,
      games: r.games
    }));

    res.json({ leaderboard, period: '7d' });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

// GET /api/leaderboard/me — my rank
router.get('/me', auth, async (req, res) => {
  try {
    const myEntry = await Leaderboard.findOne({ user: req.user._id });
    if (!myEntry) return res.json({ rank: null, entry: null });

    const rank = await Leaderboard.countDocuments({ totalScore: { $gt: myEntry.totalScore } }) + 1;
    res.json({ rank, entry: myEntry });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

module.exports = router;
