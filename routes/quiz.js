const router  = require('express').Router();
const Groq    = require('groq-sdk');
const Quiz    = require('../models/Quiz');
const { auth, optionalAuth } = require('../middleware/auth');
const { body, validationResult } = require('express-validator');
const rateLimit = require('express-rate-limit');
const multer  = require('multer');
const QRCode  = require('qrcode');
const path    = require('path');

// Multer — memory storage (files stay in RAM, not disk)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
  fileFilter: (_req, file, cb) => {
    const allowed = ['.pdf','.doc','.docx','.txt'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) cb(null, true);
    else cb(new Error('Только PDF, DOC, DOCX, TXT'));
  }
});

// Rate limit: 20 AI generations per hour per IP
const genLimit = rateLimit({ windowMs:60*60*1000, max:20, message:{ error:'Лимит AI генерации' } });

// ── EXTRACT TEXT FROM FILE ────────────
async function extractText(file) {
  const ext = path.extname(file.originalname).toLowerCase();
  try {
    if (ext === '.txt') {
      return file.buffer.toString('utf-8').substring(0, 4000);
    }
    if (ext === '.pdf') {
      const pdfParse = require('pdf-parse');
      const data = await pdfParse(file.buffer);
      return data.text.substring(0, 4000);
    }
    if (ext === '.doc' || ext === '.docx') {
      const mammoth = require('mammoth');
      const result = await mammoth.extractRawText({ buffer: file.buffer });
      return result.value.substring(0, 4000);
    }
  } catch(e) {
    console.error('File extract error:', e.message);
  }
  return null;
}

// ── AI GENERATE via Groq ─────────────
async function generateWithGroq(prompt) {
  const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
  const completion = await groq.chat.completions.create({
    model: 'llama3-70b-8192', // fast, free, powerful
    messages: [{ role:'user', content: prompt }],
    temperature: 0.7,
    max_tokens: 3000,
  });
  return completion.choices[0]?.message?.content?.trim() || '';
}

// POST /api/quiz/generate — from topic text
router.post('/generate', auth, genLimit, [
  body('topic').trim().notEmpty().isLength({ max:500 }),
  body('count').optional().isInt({ min:1, max:20 }),
  body('lang').optional().isIn(['ru','kz','en'])
], async (req, res) => {
  const errs = validationResult(req);
  if (!errs.isEmpty()) return res.status(400).json({ errors: errs.array() });

  try {
    const { topic, lang='ru', count=5, title } = req.body;
    const safeCount = Math.min(Math.max(+count||5, 1), 20);

    const prompts = {
      ru: `Ты — образовательный AI. Создай ${safeCount} вопросов для школьников по теме: "${topic}".
Верни ТОЛЬКО JSON массив, без лишнего текста:
[{"text":"вопрос","options":["A","B","C","D"],"correctIndex":0,"explanation":"краткое объяснение","points":100,"timeLimit":20}]
Правила: меняй correctIndex (0,1,2,3). Вопросы чёткие, подходящие для школы.`,
      kz: `Білімді AI ретінде ${safeCount} сұрақ жаса тақырып бойынша: "${topic}".
ТЕК JSON массив қайтар:
[{"text":"сұрақ","options":["A","B","C","D"],"correctIndex":0,"explanation":"түсіндірме","points":100,"timeLimit":20}]`,
      en: `As an educational AI, create ${safeCount} quiz questions for school students on: "${topic}".
Return ONLY a JSON array:
[{"text":"question","options":["A","B","C","D"],"correctIndex":0,"explanation":"brief explanation","points":100,"timeLimit":20}]
Rules: vary correctIndex (0-3). Questions should be clear and school-appropriate.`
    };

    const raw = await generateWithGroq(prompts[lang] || prompts.ru);
    const match = raw.match(/\[[\s\S]*\]/);
    if (!match) return res.status(500).json({ error:'AI вернул неверный формат. Попробуй ещё раз.' });

    let questions;
    try { questions = JSON.parse(match[0]); }
    catch { return res.status(500).json({ error:'Ошибка парсинга ответа AI' }); }

    // Validate + sanitize questions
    questions = questions
      .filter(q => q.text && Array.isArray(q.options) && q.options.length === 4
        && typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex <= 3)
      .slice(0, 20)
      .map(q => ({
        text: String(q.text).substring(0,500),
        options: q.options.map(o=>String(o).substring(0,200)),
        correctIndex: q.correctIndex,
        explanation: q.explanation ? String(q.explanation).substring(0,500) : '',
        points: 100,
        timeLimit: 20
      }));

    if (!questions.length) return res.status(500).json({ error:'AI не создал корректных вопросов' });

    const quiz = await new Quiz({
      title: (title || `Квиз: ${topic}`).substring(0,100),
      topic: topic.substring(0,200),
      creator: req.user._id,
      questions, lang,
      sourceType: 'text'
    }).save();

    req.user.xp += 20;
    req.user.stats.quizzesCreated += 1;
    req.user.recalcLevel();
    await req.user.save();

    res.json({ quiz, questions });
  } catch(e) {
    console.error('AI generate error:', e.message);
    if (e.message?.includes('API Key')) return res.status(503).json({ error:'Неверный Groq API ключ' });
    if (e.status === 429) return res.status(503).json({ error:'Groq лимит. Попробуй через минуту.' });
    res.status(500).json({ error:'Ошибка AI генерации: ' + e.message });
  }
});

// POST /api/quiz/generate-from-file — PDF/DOCX/TXT → quiz
router.post('/generate-from-file', auth, genLimit, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error:'Файл не загружен' });

    const lang  = req.body.lang  || 'ru';
    const count = Math.min(Math.max(+req.body.count || 5, 1), 20);
    const title = req.body.title || req.file.originalname.replace(/\.[^.]+$/, '');

    // Extract text from file
    const text = await extractText(req.file);
    if (!text || text.trim().length < 50) {
      return res.status(400).json({ error:'Не удалось прочитать файл или он слишком короткий' });
    }

    const prompts = {
      ru: `Ты — образовательный AI. Прочитай этот текст из учебника и создай ${count} вопросов по его содержанию.
ТЕКСТ:
${text}

Верни ТОЛЬКО JSON массив:
[{"text":"вопрос","options":["A","B","C","D"],"correctIndex":0,"explanation":"краткое объяснение","points":100,"timeLimit":20}]
Вопросы строго по содержанию текста. Меняй correctIndex.`,
      kz: `Осы оқулық мәтінін оқы және ${count} сұрақ жаса.
МӘТІН:
${text}
ТЕК JSON:
[{"text":"сұрақ","options":["A","B","C","D"],"correctIndex":0,"explanation":"түсіндірме","points":100,"timeLimit":20}]`,
      en: `Read this textbook text and create ${count} quiz questions based on it.
TEXT:
${text}

Return ONLY JSON array:
[{"text":"question","options":["A","B","C","D"],"correctIndex":0,"explanation":"explanation","points":100,"timeLimit":20}]
Questions must be based strictly on the text content.`
    };

    const raw = await generateWithGroq(prompts[lang] || prompts.ru);
    const match = raw.match(/\[[\s\S]*\]/);
    if (!match) return res.status(500).json({ error:'AI вернул неверный формат' });

    let questions;
    try { questions = JSON.parse(match[0]); }
    catch { return res.status(500).json({ error:'Ошибка парсинга' }); }

    questions = questions
      .filter(q => q.text && Array.isArray(q.options) && q.options.length === 4
        && typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex <= 3)
      .slice(0, 20)
      .map(q => ({
        text: String(q.text).substring(0,500),
        options: q.options.map(o=>String(o).substring(0,200)),
        correctIndex: q.correctIndex,
        explanation: q.explanation ? String(q.explanation).substring(0,500) : '',
        points: 100, timeLimit: 20
      }));

    if (!questions.length) return res.status(500).json({ error:'AI не создал вопросов по документу' });

    const quiz = await new Quiz({
      title: title.substring(0,100),
      topic: `Документ: ${req.file.originalname}`,
      creator: req.user._id,
      questions, lang,
      sourceType: req.file.originalname.endsWith('.pdf') ? 'pdf' : 'manual'
    }).save();

    req.user.xp += 30; // bonus XP for file upload
    req.user.stats.quizzesCreated += 1;
    req.user.recalcLevel();
    await req.user.save();

    res.json({ quiz, questions, source: 'file', fileName: req.file.originalname });
  } catch(e) {
    console.error('File generate error:', e.message);
    res.status(500).json({ error:'Ошибка обработки файла: ' + e.message });
  }
});

// GET /api/quiz/qr/:sessionCode — generate QR code for game room
router.get('/qr/:sessionCode', async (req, res) => {
  try {
    const code = req.params.sessionCode.toUpperCase();
    if (!/^[A-Z0-9]{4,8}$/.test(code)) {
      return res.status(400).json({ error:'Неверный код' });
    }
    const siteUrl = process.env.CLIENT_URL || 'http://localhost:3000';
    const joinUrl  = `${siteUrl}?join=${code}`;

    // Return QR as base64 PNG
    const qrDataUrl = await QRCode.toDataURL(joinUrl, {
      width: 300,
      margin: 2,
      color: { dark:'#7C4DFF', light:'#FFFFFF' }
    });

    res.json({ qr: qrDataUrl, url: joinUrl, code });
  } catch(e) {
    res.status(500).json({ error:'Ошибка QR: ' + e.message });
  }
});

// GET /api/quiz/list
router.get('/list', optionalAuth, async (req, res) => {
  try {
    const page  = Math.max(1, +req.query.page || 1);
    const limit = Math.min(50, +req.query.limit || 20);
    const filter = { isPublic:true };
    if (req.query.lang) filter.lang = req.query.lang;
    if (req.query.search && typeof req.query.search === 'string') {
      const esc = req.query.search.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').substring(0,50);
      filter.title = { $regex:esc, $options:'i' };
    }
    const [quizzes, total] = await Promise.all([
      Quiz.find(filter).populate('creator','name avatar').sort({ createdAt:-1 })
        .skip((page-1)*limit).limit(limit).select('-questions'),
      Quiz.countDocuments(filter)
    ]);
    res.json({ quizzes, total, page, pages:Math.ceil(total/limit) });
  } catch { res.status(500).json({ error:'Ошибка' }); }
});

// GET /api/quiz/my
router.get('/my', auth, async (req, res) => {
  try {
    const quizzes = await Quiz.find({ creator:req.user._id }).sort({ createdAt:-1 }).limit(100);
    res.json({ quizzes });
  } catch { res.status(500).json({ error:'Ошибка' }); }
});

// GET /api/quiz/:id
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    if (!/^[0-9a-fA-F]{24}$/.test(req.params.id))
      return res.status(400).json({ error:'Неверный ID' });
    const quiz = await Quiz.findById(req.params.id).populate('creator','name avatar');
    if (!quiz) return res.status(404).json({ error:'Квиз не найден' });
    res.json({ quiz });
  } catch { res.status(500).json({ error:'Ошибка' }); }
});

// DELETE /api/quiz/:id
router.delete('/:id', auth, async (req, res) => {
  try {
    if (!/^[0-9a-fA-F]{24}$/.test(req.params.id))
      return res.status(400).json({ error:'Неверный ID' });
    const quiz = await Quiz.findOneAndDelete({ _id:req.params.id, creator:req.user._id });
    if (!quiz) return res.status(404).json({ error:'Не найдено или нет прав' });
    res.json({ success:true });
  } catch { res.status(500).json({ error:'Ошибка' }); }
});

module.exports = router;
