const router = require('express').Router();
const Order  = require('../models/Order');
const User   = require('../models/User');
const rateLimit = require('express-rate-limit');

const adminLimit = rateLimit({ windowMs:15*60*1000, max:50 });

function checkAdmin(req, res) {
  const secret = req.headers['x-admin-secret'] || req.body?.adminSecret;
  if (!secret || secret !== process.env.ADMIN_SECRET) {
    res.status(403).json({ error:'Нет доступа' });
    return false;
  }
  return true;
}

const PRODUCTS = {
  coins_100:  { type:'coins', amount:100  },
  coins_300:  { type:'coins', amount:300  },
  coins_1000: { type:'coins', amount:1000 },
  coins_3000: { type:'coins', amount:3000 },
  pro_1:      { type:'pro', months:1  },
  pro_6:      { type:'pro', months:6  },
  pro_12:     { type:'pro', months:12 },
  bonus_fifty50:   { type:'bonus', bonus:'fifty50'   },
  bonus_freeze:    { type:'bonus', bonus:'freeze'    },
  bonus_skip:      { type:'bonus', bonus:'skip'      },
  bonus_x2:        { type:'bonus', bonus:'x2'        },
  bonus_shield:    { type:'bonus', bonus:'shield'    },
  bonus_lightning: { type:'bonus', bonus:'lightning' },
};

// GET /api/admin/orders
router.get('/orders', adminLimit, async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    const orders = await Order.find()
      .sort({ createdAt:-1 }).limit(100)
      .populate('user','name email');
    const totalRevenue = orders
      .filter(o=>o.status==='paid')
      .reduce((s,o)=>s+o.price, 0);
    res.json({ orders, totalRevenue });
  } catch { res.status(500).json({ error:'Ошибка' }); }
});

// GET /api/admin/stats
router.get('/stats', adminLimit, async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    const [totalUsers, totalOrders, paidOrders] = await Promise.all([
      User.countDocuments(),
      Order.countDocuments(),
      Order.find({ status:'paid' })
    ]);
    const revenue = paidOrders.reduce((s,o)=>s+o.price,0);
    const today   = new Date(); today.setHours(0,0,0,0);
    const todayRev= paidOrders.filter(o=>new Date(o.paidAt)>=today).reduce((s,o)=>s+o.price,0);
    res.json({
      totalUsers, totalOrders,
      paidCount: paidOrders.length,
      pendingCount: totalOrders - paidOrders.length,
      totalRevenue: revenue,
      todayRevenue: todayRev
    });
  } catch { res.status(500).json({ error:'Ошибка' }); }
});

// POST /api/admin/confirm/:orderId
router.post('/confirm/:orderId', adminLimit, async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    const id = req.params.orderId;
    if (!/^[A-F0-9]{8}$/.test(id)) return res.status(400).json({ error:'Неверный ID' });

    const order = await Order.findOne({ orderId: id });
    if (!order) return res.status(404).json({ error:'Заказ не найден' });
    if (order.status === 'paid') return res.json({ message:'Уже оплачен', alreadyPaid:true });

    order.status = 'paid';
    order.paidAt = new Date();
    await order.save();

    const user = await User.findById(order.user);
    if (!user) return res.status(404).json({ error:'Пользователь не найден' });

    const product = PRODUCTS[order.productId];
    if (product) {
      if (product.type === 'coins') {
        user.coins += product.amount;
      } else if (product.type === 'pro') {
        user.isPro = true;
        const exp = (user.proExpiresAt && user.proExpiresAt > new Date())
          ? new Date(user.proExpiresAt) : new Date();
        exp.setMonth(exp.getMonth() + product.months);
        user.proExpiresAt = exp;
      } else if (product.type === 'bonus') {
        user.inventory[product.bonus] = (user.inventory[product.bonus]||0) + 1;
      }
      await user.save();
    }
    res.json({ success:true, userName: user.name, productLabel: order.productLabel });
  } catch(e) { res.status(500).json({ error:'Ошибка: '+e.message }); }
});

// POST /api/admin/cancel/:orderId
router.post('/cancel/:orderId', adminLimit, async (req, res) => {
  if (!checkAdmin(req, res)) return;
  try {
    const id = req.params.orderId;
    if (!/^[A-F0-9]{8}$/.test(id)) return res.status(400).json({ error:'Неверный ID' });
    const order = await Order.findOne({ orderId: id });
    if (!order) return res.status(404).json({ error:'Не найден' });
    order.status = 'cancelled';
    await order.save();
    res.json({ success:true });
  } catch { res.status(500).json({ error:'Ошибка' }); }
});

module.exports = router;
