const jwt  = require('jsonwebtoken');
const User = require('../models/User');

const auth = async (req, res, next) => {
  try {
    const header = req.header('Authorization');
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Требуется авторизация' });
    }
    const token = header.replace('Bearer ', '').trim();
    if (!token || token.length > 500) {
      return res.status(401).json({ error: 'Недействительный токен' });
    }
    const { userId } = jwt.verify(token, process.env.JWT_SECRET);
    if (!/^[0-9a-fA-F]{24}$/.test(userId)) {
      return res.status(401).json({ error: 'Недействительный токен' });
    }
    const user = await User.findById(userId).select('-password');
    if (!user) return res.status(401).json({ error: 'Пользователь не найден' });
    req.user = user;
    next();
  } catch(e) {
    if (e.name === 'JsonWebTokenError') return res.status(401).json({ error: 'Недействительный токен' });
    if (e.name === 'TokenExpiredError') return res.status(401).json({ error: 'Токен истёк' });
    res.status(401).json({ error: 'Ошибка авторизации' });
  }
};

const optionalAuth = async (req, res, next) => {
  try {
    const header = req.header('Authorization');
    if (header && header.startsWith('Bearer ')) {
      const token = header.replace('Bearer ', '').trim();
      if (token && token.length <= 500) {
        const { userId } = jwt.verify(token, process.env.JWT_SECRET);
        if (/^[0-9a-fA-F]{24}$/.test(userId)) {
          req.user = await User.findById(userId).select('-password');
        }
      }
    }
  } catch { /* guest */ }
  next();
};

module.exports = { auth, optionalAuth };
