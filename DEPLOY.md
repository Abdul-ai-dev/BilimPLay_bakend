# 🚀 BilimPlay v2 — Деплой

## Структура
```
bilimplay-v2/
├── server.js          ← Express + Socket.IO (реальный мультиплеер)
├── bot.js             ← Telegram бот (отдельный процесс)
├── package.json
├── .env.example       → скопируй в .env
├── .gitignore
├── render.yaml        ← деплой на Render
├── models/
│   ├── User.js
│   ├── Quiz.js
│   ├── GameSession.js
│   ├── Order.js
│   └── Leaderboard.js ← глобальный рейтинг (обновляется после каждой игры)
├── routes/
│   ├── auth.js        ← регистрация/вход/daily reward
│   ├── quiz.js        ← AI генерация квизов
│   ├── game.js        ← создание/вход в игру
│   ├── store.js       ← Kaspi оплата + Telegram уведомления
│   └── leaderboard.js ← глобальный + недельный рейтинг
├── middleware/
│   └── auth.js
└── public/
    └── index.html     ← bilimplay_v5.html
```

## Запуск

```bash
cd bilimplay-v2
cp .env.example .env
# Заполни .env
npm install

# Терминал 1 — сервер
npm start

# Терминал 2 — Telegram бот
npm run bot
```

## .env

```env
PORT=3000
MONGODB_URI=mongodb+srv://user:pass@cluster.mongodb.net/bilimplay
JWT_SECRET=минимум_32_символа_любая_строка
ANTHROPIC_API_KEY=sk-ant-...
KASPI_PHONE=+77716817128
KASPI_NAME=Ayan
TELEGRAM_BOT_TOKEN=токен_от_BotFather
TELEGRAM_ADMIN_CHAT_ID=твой_chat_id (узнай написав /start своему боту)
ADMIN_SECRET=любой_секрет
SERVER_URL=https://твой-сайт.onrender.com
CLIENT_URL=https://твой-сайт.onrender.com
```

## Деплой Render.com

1. Загрузи код на GitHub (без .env!)
2. render.com → New → Web Service → подключи repo
3. Build: `npm install` | Start: `node server.js`
4. Добавь все переменные из .env
5. Создай второй сервис Background Worker: `node bot.js`

## Как работает мультиплеер (как Quizizz)

```
Учитель создаёт игру (POST /api/game/create) →
Получает 6-значный код (напр. AB3X7F) →
Ученики вводят код на сайте →
Все в одной комнате через WebSocket →
Учитель нажимает СТАРТ →
Вопросы идут синхронно для всех →
Каждый ответ = обновление живого лидерборда →
После игры — глобальный рейтинг обновляется →
Лидерборд шлётся ВСЕМ каждые 30 секунд 24/7
```

## WebSocket события

| Событие | Кто | Что |
|---------|-----|-----|
| host:room | Учитель→Сервер | Открыть комнату |
| player:join | Ученик→Сервер | Войти по коду |
| host:start | Учитель→Сервер | Запустить игру |
| player:answer | Ученик→Сервер | Отправить ответ |
| player:bonus | Ученик→Сервер | Использовать бонус |
| game:question | Сервер→Все | Новый вопрос |
| answer:result | Сервер→Игрок | Результат ответа |
| leaderboard:live | Сервер→Все | Живой рейтинг |
| global:leaderboard | Сервер→Все | Глобальный рейтинг (каждые 30с) |
| game:over | Сервер→Все | Игра окончена |
