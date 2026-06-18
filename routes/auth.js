const router = require('express').Router();
const jwt    = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const User   = require('../models/User');
const Leaderboard = require('../models/Leaderboard');
const { auth } = require('../middleware/auth');

const sign = (id) => jwt.sign({ userId: id }, process.env.JWT_SECRET, { expiresIn: '30d' });

const BAD_WORDS = ['порно','porn','sex','секс','hitler','гитлер','nazi','наци','fuck','хуй','пизда','blyad','блядь','nigger','cock','bitch','whore','shit','шлюха','pidoras','пидор','faggot','сука'];
const LEET = {'0':'o','1':'i','3':'e','4':'a','5':'s','@':'a','$':'s','!':'i'};
function normLeet(s){ return s.toLowerCase().split('').map(c=>LEET[c]||c).join(''); }
function isCleanName(name){
  const n = normLeet(name).replace(/[^a-zа-яё0-9]/g,'');
  return !BAD_WORDS.some(w=>n.includes(normLeet(w).replace(/[^a-zа-яё0-9]/g,'')));
}

const userPayload = (u) => ({
  id: u._id, name: u.name, email: u.email, avatar: u.avatar,
  coins: u.coins, xp: u.xp, level: u.level, streak: u.streak,
  role: u.role, isPro: u.isPro, proExpiresAt: u.proExpiresAt,
  inventory: u.inventory, stats: u.stats, lang: u.lang,
  dailyClaimedAt: u.dailyClaimedAt
});

// POST /api/auth/register
router.post('/register', [
  body('name').trim().notEmpty().isLength({ min:2, max:30 }).withMessage('Имя 2-30 символов'),
  body('email').isEmail().normalizeEmail().withMessage('Некорректный email'),
  body('password').isLength({ min:6, max:100 }).withMessage('Пароль 6-100 символов'),
  body('role').optional().isIn(['student','teacher'])
], async (req, res) => {
  const errs = validationResult(req);
  if (!errs.isEmpty()) return res.status(400).json({ errors: errs.array() });

  try {
    const { name, email, password, role = 'student', lang = 'ru' } = req.body;

    // Antinik check
    if (!isCleanName(name)) return res.status(400).json({ error: 'Недопустимое имя пользователя' });

    if (await User.findOne({ email })) return res.status(400).json({ error: 'Email уже занят' });

    const user = await new User({ name, email, password, role, lang }).save();
    await Leaderboard.findOneAndUpdate(
      { user: user._id },
      { user: user._id, name: user.name, avatar: user.avatar, level: 1 },
      { upsert: true, new: true }
    );

    res.status(201).json({ token: sign(user._id), user: userPayload(user) });
  } catch(e) {
    console.error(e);
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// POST /api/auth/login
router.post('/login', [
  body('email').isEmail().normalizeEmail(),
  body('password').notEmpty()
], async (req, res) => {
  const errs = validationResult(req);
  if (!errs.isEmpty()) return res.status(400).json({ errors: errs.array() });

  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email });
    // Same message for both cases — no user enumeration
    if (!user || !await user.comparePassword(password))
      return res.status(400).json({ error: 'Неверный email или пароль' });

    const now = new Date();
    if (user.lastLogin) {
      const diff = Math.floor((now - user.lastLogin) / 86400000);
      user.streak = diff === 1 ? user.streak + 1 : diff > 1 ? 1 : user.streak;
    }
    user.lastLogin = now;
    await user.save();

    res.json({ token: sign(user._id), user: userPayload(user) });
  } catch {
    res.status(500).json({ error: 'Ошибка сервера' });
  }
});

// GET /api/auth/me
router.get('/me', auth, (req, res) => res.json({ user: userPayload(req.user) }));

// POST /api/auth/daily-claim
router.post('/daily-claim', auth, async (req, res) => {
  try {
    const user = req.user;
    const now  = new Date();
    if (user.dailyClaimedAt && (now - user.dailyClaimedAt) < 20*60*60*1000)
      return res.status(400).json({ error: 'Награда уже получена' });
    const rewards = [10,20,30,30,50,50,100];
    const earned  = rewards[Math.min(user.streak, 6)];
    user.coins       += earned;
    user.dailyClaimedAt = now;
    await user.save();
    res.json({ coins: user.coins, earned, streak: user.streak });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

// PUT /api/auth/profile — with sanitization
router.put('/profile', auth, [
  body('name').optional().trim().isLength({ min:2, max:30 }),
  body('avatar').optional().trim().isLength({ max:10 }),
  body('lang').optional().isIn(['ru','kz','en'])
], async (req, res) => {
  const errs = validationResult(req);
  if (!errs.isEmpty()) return res.status(400).json({ errors: errs.array() });
  try {
    const { name, avatar, lang } = req.body;
    const user = req.user;
    // Antinik check on name change
    if (name && !isCleanName(name)) return res.status(400).json({ error: 'Недопустимое имя' });
    if (name)   user.name   = name;
    if (avatar) user.avatar = avatar;
    if (lang)   user.lang   = lang;
    await user.save();
    res.json({ user: userPayload(user) });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

module.exports = router;
