require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const fetch = require('node-fetch');

const bot    = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling:true });
const ADMIN  = process.env.TELEGRAM_ADMIN_CHAT_ID;
const URL    = process.env.SERVER_URL || 'http://localhost:3000';
const SECRET = process.env.ADMIN_SECRET;

if (!ADMIN) { console.error('❌ TELEGRAM_ADMIN_CHAT_ID не установлен'); process.exit(1); }
if (!SECRET) { console.error('❌ ADMIN_SECRET не установлен'); process.exit(1); }

console.log('🤖 BilimPlay Bot запущен...');

const isAdmin = (id) => id.toString() === ADMIN.toString();

// ── SAFE API CALL — secret в body, не в URL ──
async function adminPost(path, extra={}) {
  const r = await fetch(`${URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type':'application/json' },
    body: JSON.stringify({ adminSecret: SECRET, ...extra })
  });
  return r.json();
}

// Validate orderId — only hex uppercase 8 chars
function validOrderId(id) { return /^[A-F0-9]{8}$/.test(id); }

bot.onText(/\/start/, (msg) => {
  const chatId = msg.chat.id;
  bot.sendMessage(chatId,
`🎓 <b>BilimPlay Admin Bot</b>\n\n` +
`Твой Chat ID: <code>${chatId}</code>\n` +
`Добавь в .env: TELEGRAM_ADMIN_CHAT_ID=${chatId}\n\n` +
`Команды:\n/orders — последние заказы\n/stats — статистика и доход\n/confirm_XXXXXXXX — подтвердить заказ\n/cancel_XXXXXXXX — отклонить заказ`,
  { parse_mode:'HTML' });
});

bot.onText(/\/orders/, async (msg) => {
  if (!isAdmin(msg.chat.id)) return;
  try {
    const d = await adminPost('/api/store/orders', { page:1, limit:10 });
    if (!d.orders?.length) { bot.sendMessage(msg.chat.id,'📭 Заказов нет'); return; }
    const text = d.orders.map(o =>
      `#${o.orderId} | ${o.productLabel} | ${o.price}₸ | <b>${o.status}</b>\n👤 ${o.user?.name||'?'}`
    ).join('\n\n');
    bot.sendMessage(msg.chat.id, `📋 <b>Последние заказы:</b>\n\n${text}\n\n💰 Доход: ${d.totalRevenue||0}₸`, { parse_mode:'HTML' });
  } catch(e) { bot.sendMessage(msg.chat.id,'❌ Ошибка: '+e.message); }
});

bot.onText(/\/stats/, async (msg) => {
  if (!isAdmin(msg.chat.id)) return;
  try {
    const d = await adminPost('/api/store/orders', { limit:1000 });
    const paid    = d.orders?.filter(o=>o.status==='paid') || [];
    const pending = d.orders?.filter(o=>o.status==='pending') || [];
    const total   = d.totalRevenue || 0;
    bot.sendMessage(msg.chat.id,
`📊 <b>Статистика BilimPlay</b>\n\n` +
`✅ Оплачено: ${paid.length} заказов\n` +
`⏳ Ожидают: ${pending.length}\n` +
`💰 Общий доход: ${total}₸\n` +
`📅 Сегодня: ${paid.filter(o=>new Date(o.paidAt)>new Date(Date.now()-86400000)).length} заказов`,
    { parse_mode:'HTML' });
  } catch(e) { bot.sendMessage(msg.chat.id,'❌ Ошибка: '+e.message); }
});

bot.onText(/\/confirm_([A-F0-9a-f]+)/, async (msg, match) => {
  if (!isAdmin(msg.chat.id)) return;
  const orderId = match[1].toUpperCase();
  if (!validOrderId(orderId)) { bot.sendMessage(msg.chat.id,'❌ Неверный ID заказа'); return; }
  try {
    const d = await adminPost(`/api/store/confirm/${orderId}`);
    if (d.success) {
      bot.sendMessage(msg.chat.id, `✅ Заказ <b>#${orderId}</b> подтверждён!\nТовар начислен пользователю.`, { parse_mode:'HTML' });
    } else {
      bot.sendMessage(msg.chat.id, `❌ Ошибка: ${d.error||d.message}`);
    }
  } catch(e) { bot.sendMessage(msg.chat.id,'❌ Ошибка соединения: '+e.message); }
});

bot.onText(/\/cancel_([A-F0-9a-f]+)/, async (msg, match) => {
  if (!isAdmin(msg.chat.id)) return;
  const orderId = match[1].toUpperCase();
  if (!validOrderId(orderId)) { bot.sendMessage(msg.chat.id,'❌ Неверный ID заказа'); return; }
  try {
    const d = await adminPost(`/api/store/cancel/${orderId}`);
    if (d.success) {
      bot.sendMessage(msg.chat.id, `❌ Заказ <b>#${orderId}</b> отклонён.`, { parse_mode:'HTML' });
    } else {
      bot.sendMessage(msg.chat.id, `Ошибка: ${d.error}`);
    }
  } catch(e) { bot.sendMessage(msg.chat.id,'❌ Ошибка: '+e.message); }
});

// Ignore unknown messages from non-admins silently
bot.on('message', (msg) => {
  if (!isAdmin(msg.chat.id)) return; // Don't reply to strangers
  if (msg.text && !msg.text.startsWith('/')) {
    bot.sendMessage(msg.chat.id,
      'Команды:\n/orders — заказы\n/stats — статистика\n/confirm_XXXXXXXX — подтвердить\n/cancel_XXXXXXXX — отклонить'
    );
  }
});

bot.on('polling_error', e => console.error('Bot polling error:', e.message));
