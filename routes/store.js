const router = require('express').Router();
const crypto = require('crypto');
const User = require('../models/User');
const Order = require('../models/Order');
const { auth } = require('../middleware/auth');
const rateLimit = require('express-rate-limit');

const PRODUCTS = {
  coins_100:   { type:'coins', amount:100,  price:99,   label:'100 монет' },
  coins_300:   { type:'coins', amount:300,  price:249,  label:'300 монет' },
  coins_1000:  { type:'coins', amount:1000, price:699,  label:'1000 монет 🔥' },
  coins_3000:  { type:'coins', amount:3000, price:1490, label:'3000 монет 💎' },
  pro_1:       { type:'pro',   months:1,   price:299,  label:'PRO 1 месяц' },
  pro_6:       { type:'pro',   months:6,   price:745,  label:'PRO 6 месяцев' },
  pro_12:      { type:'pro',   months:12,  price:1490, label:'PRO 12 месяцев 👑' },
  bonus_fifty50:  { type:'bonus', bonus:'fifty50',   price:30,  label:'50/50' },
  bonus_freeze:   { type:'bonus', bonus:'freeze',    price:25,  label:'Заморозка' },
  bonus_skip:     { type:'bonus', bonus:'skip',      price:40,  label:'Пропуск' },
  bonus_x2:       { type:'bonus', bonus:'x2',        price:60,  label:'x2 Очки' },
  bonus_shield:   { type:'bonus', bonus:'shield',    price:70,  label:'Защита' },
  bonus_lightning:{ type:'bonus', bonus:'lightning', price:35,  label:'Молния' }
};

// ── RATE LIMITS ──────────────────────
const orderLimit   = rateLimit({ windowMs:60*60*1000, max:10,  message:{ error:'Слишком много заказов' } });
const confirmLimit = rateLimit({ windowMs:15*60*1000, max:50,  message:{ error:'Слишком много запросов' } });
const ordersLimit  = rateLimit({ windowMs:15*60*1000, max:100, message:{ error:'Лимит превышен' } });

// ── SANITIZE INPUT ───────────────────
function sanitizeOrderId(id) {
  if (!id || typeof id !== 'string') return null;
  // orderId — только hex uppercase, 8 символов
  if (!/^[A-F0-9]{8}$/.test(id)) return null;
  return id;
}

async function notifyTelegram(text) {
  const token  = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_ADMIN_CHAT_ID;
  if (!token || !chatId) return;
  try {
    const fetch = require('node-fetch');
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
    });
  } catch(e) { console.error('TG error:', e.message); }
}

// ── VERIFY ADMIN SECRET (POST body only, never GET query) ──
function checkAdmin(req, res) {
  const secret = req.body?.adminSecret;
  if (!secret || secret !== process.env.ADMIN_SECRET) {
    res.status(403).json({ error: 'Нет доступа' });
    return false;
  }
  return true;
}

// POST /api/store/create-order
router.post('/create-order', auth, orderLimit, async (req, res) => {
  try {
    const { productId } = req.body;
    const product = PRODUCTS[productId];
    if (!product) return res.status(400).json({ error: 'Неверный продукт' });

    // Prevent duplicate pending orders for same product
    const existing = await Order.findOne({
      user: req.user._id,
      productId,
      status: 'pending',
      createdAt: { $gt: new Date(Date.now() - 30*60*1000) }
    });
    if (existing) {
      return res.json({
        orderId: existing.orderId,
        product,
        kaspi: {
          phone:   process.env.KASPI_PHONE,
          name:    process.env.KASPI_NAME,
          amount:  product.price,
          comment: existing.kaspiComment,
          deeplink:`kaspi://transfer?phone=${encodeURIComponent(process.env.KASPI_PHONE)}&amount=${product.price}&comment=${encodeURIComponent(existing.kaspiComment)}`
        }
      });
    }

    const orderId = crypto.randomBytes(4).toString('hex').toUpperCase();
    const comment = `BP-${orderId}`;

    await new Order({
      orderId,
      user:         req.user._id,
      userEmail:    req.user.email,
      userName:     req.user.name,
      productId,
      productLabel: product.label,
      price:        product.price,
      kaspiComment: comment
    }).save();

    await notifyTelegram(
`🛒 <b>Новый заказ #${orderId}</b>
👤 ${req.user.name} (${req.user.email})
📦 ${product.label}
💰 ${product.price}₸
📝 Код: <code>${comment}</code>

/confirm_${orderId}
/cancel_${orderId}`
    );

    res.json({
      orderId,
      product,
      kaspi: {
        phone:    process.env.KASPI_PHONE,
        name:     process.env.KASPI_NAME,
        amount:   product.price,
        comment,
        deeplink: `kaspi://transfer?phone=${encodeURIComponent(process.env.KASPI_PHONE)}&amount=${product.price}&comment=${encodeURIComponent(comment)}`
      }
    });
  } catch(e) {
    console.error(e);
    res.status(500).json({ error: 'Ошибка создания заказа' });
  }
});

// GET /api/store/order-status/:orderId
router.get('/order-status/:orderId', auth, async (req, res) => {
  try {
    const id = sanitizeOrderId(req.params.orderId);
    if (!id) return res.status(400).json({ error: 'Неверный ID' });
    const order = await Order.findOne({ orderId: id, user: req.user._id });
    if (!order) return res.status(404).json({ error: 'Заказ не найден' });
    res.json({ status: order.status, productLabel: order.productLabel, price: order.price });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

// POST /api/store/confirm/:orderId  ← adminSecret в BODY, не в URL
router.post('/confirm/:orderId', confirmLimit, async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    const id = sanitizeOrderId(req.params.orderId);
    if (!id) return res.status(400).json({ error: 'Неверный ID' });

    const order = await Order.findOne({ orderId: id });
    if (!order) return res.status(404).json({ error: 'Заказ не найден' });
    if (order.status === 'paid') return res.json({ message: 'Уже оплачен' });

    order.status = 'paid';
    order.paidAt = new Date();
    await order.save();

    const user = await User.findById(order.user);
    if (!user) return res.status(404).json({ error: 'Пользователь не найден' });

    const product = PRODUCTS[order.productId];
    if (!product) return res.status(400).json({ error: 'Неизвестный продукт' });

    if (product.type === 'coins') {
      user.coins += product.amount;
    } else if (product.type === 'pro') {
      user.isPro = true;
      const exp = (user.proExpiresAt && user.proExpiresAt > new Date())
        ? new Date(user.proExpiresAt) : new Date();
      exp.setMonth(exp.getMonth() + product.months);
      user.proExpiresAt = exp;
    } else if (product.type === 'bonus') {
      user.inventory[product.bonus] = (user.inventory[product.bonus] || 0) + 1;
    }
    await user.save();

    await notifyTelegram(`✅ Заказ <b>#${order.orderId}</b> подтверждён!\n👤 ${order.userName}\n📦 ${order.productLabel}\n💰 ${order.price}₸`);
    res.json({ success: true });
  } catch(e) {
    console.error(e);
    res.status(500).json({ error: 'Ошибка' });
  }
});

// POST /api/store/cancel/:orderId
router.post('/cancel/:orderId', confirmLimit, async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    const id = sanitizeOrderId(req.params.orderId);
    if (!id) return res.status(400).json({ error: 'Неверный ID' });
    const order = await Order.findOne({ orderId: id });
    if (!order) return res.status(404).json({ error: 'Не найден' });
    if (order.status === 'cancelled') return res.json({ message: 'Уже отменён' });
    order.status = 'cancelled';
    await order.save();
    await notifyTelegram(`❌ Заказ <b>#${order.orderId}</b> отклонён.`);
    res.json({ success: true });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

// POST /api/store/orders  ← POST вместо GET, secret в body
router.post('/orders', ordersLimit, async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    const { page = 1, limit = 50 } = req.body;
    const orders = await Order.find()
      .sort({ createdAt: -1 })
      .skip((page-1)*limit)
      .limit(Math.min(limit, 100))
      .populate('user','name email');
    const total = orders.filter(o=>o.status==='paid').reduce((s,o)=>s+o.price,0);
    res.json({ orders, totalRevenue: total });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

// POST /api/store/use-bonus
router.post('/use-bonus', auth, async (req, res) => {
  try {
    const { bonus } = req.body;
    const allowed = ['fifty50','freeze','skip','x2','shield','lightning'];
    if (!allowed.includes(bonus)) return res.status(400).json({ error: 'Неверный бонус' });
    const user = req.user;
    if (!user.inventory[bonus] || user.inventory[bonus] < 1)
      return res.status(400).json({ error: 'Нет бонуса в инвентаре' });
    user.inventory[bonus] -= 1;
    await user.save();
    res.json({ success: true, inventory: user.inventory });
  } catch { res.status(500).json({ error: 'Ошибка' }); }
});

module.exports = router;
