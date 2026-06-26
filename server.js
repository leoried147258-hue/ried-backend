const express = require('express');
const rateLimit = require('express-rate-limit');
const axios = require('axios');
const path = require('path');
const fs = require('fs');
const nodemailer = require('nodemailer');

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(express.static('public'));

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: { error: 'Too many requests. Wait a minute.' }
});

// ---------- IP ----------
function getClientIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) {
        const ips = forwarded.split(',');
        return ips[0].trim();
    }
    return req.socket.remoteAddress;
}

// ---------- Логирование ----------
const LOG_FILE = path.join(__dirname, 'admin.log');
function logToFile(message) {
    const timestamp = new Date().toISOString();
    fs.appendFileSync(LOG_FILE, `[${timestamp}] ${message}\n`);
}

// ---------- Почта ----------
let transporter = null;
if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: parseInt(process.env.SMTP_PORT || '587'),
        secure: process.env.SMTP_PORT === '465',
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    });
}
function sendEmail(subject, text) {
    if (!transporter) return;
    transporter.sendMail({
        from: process.env.SMTP_USER,
        to: process.env.NOTIFY_EMAIL || process.env.SMTP_USER,
        subject: `[RIED] ${subject}`,
        text: text
    }).catch(console.error);
}
function logAndNotify(action, details, ip, username = 'system') {
    const timestamp = new Date().toISOString();
    logToFile(`[${timestamp}] ${action} | ${username} | IP ${ip} | ${JSON.stringify(details)}`);
    if (username !== 'admin' && transporter) {
        sendEmail(action, `Время: ${timestamp}\nПользователь: ${username}\nIP: ${ip}\nДетали: ${JSON.stringify(details, null, 2)}`);
    }
}

// ---------- Администраторы ----------
const admins = {
    'admin': 'ried2407',
    'editor': 'ried062026'
};
function checkAuth(req) {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Basic ')) return null;
    const base64 = auth.slice(6);
    const credentials = Buffer.from(base64, 'base64').toString('utf8');
    const [login, password] = credentials.split(':');
    if (admins[login] && admins[login] === password) return login;
    return null;
}
function requireAuth(req, res) {
    const user = checkAuth(req);
    if (!user) {
        res.setHeader('WWW-Authenticate', 'Basic');
        res.status(401).send('Требуется авторизация');
        return null;
    }
    return user;
}
function requireAdmin(req, res) {
    const user = checkAuth(req);
    if (!user) {
        res.setHeader('WWW-Authenticate', 'Basic');
        return res.status(401).json({ error: 'Unauthorized' });
    }
    if (user !== 'admin') {
        return res.status(403).json({ error: 'Forbidden: admin access required' });
    }
    return user;
}
app.get('/logout', (req, res) => {
    res.setHeader('WWW-Authenticate', 'Basic realm="Logout"');
    res.status(401).send('Logged out');
});
app.get('/api/whoami', (req, res) => {
    const username = checkAuth(req);
    if (!username) return res.status(401).json({ error: 'Unauthorized' });
    res.json({ username, role: username === 'admin' ? 'admin' : 'editor' });
});

// ---------- Комнаты и вопросы ----------
const ROOMS_FILE = path.join(__dirname, 'rooms.json');
function loadRooms() {
    if (!fs.existsSync(ROOMS_FILE)) {
        const defaultRooms = {
            revelation: { name: "Revelation", description: "Откровение (18+)", order: 1, questions: ["Какая твоя самая смелая фантазия?", "Что тебя смущает в постели?"] },
            insight: { name: "Insight", description: "Понимание", order: 2, questions: ["Где ты видишь нас через 5 лет?", "Чего ты боишься?"] },
            emergence: { name: "Emergence", description: "Появление", order: 3, questions: ["Что во мне изменило твою жизнь?", "Какой момент вспоминаешь чаще?"] },
            deliverance: { name: "Deliverance", description: "Спасение", order: 4, questions: ["В чём мы зашли в тупик?", "Какую уступку ты готов?"] }
        };
        fs.writeFileSync(ROOMS_FILE, JSON.stringify(defaultRooms, null, 2));
        return defaultRooms;
    }
    return JSON.parse(fs.readFileSync(ROOMS_FILE));
}
function saveRooms(rooms) {
    fs.writeFileSync(ROOMS_FILE, JSON.stringify(rooms, null, 2));
}
app.get('/api/rooms', (req, res) => {
    res.json(loadRooms());
});

// ---------- Дизайн и AI-настройки ----------
const DESIGN_FILE = path.join(__dirname, 'design.json');
function loadDesign() {
    if (!fs.existsSync(DESIGN_FILE)) {
        const defaultDesign = {
            bgColor: '#f9f7f5', cardColor: '#ffffff', primaryColor: '#2d3e50',
            secondaryColor: '#8b5e3c', accentColor: '#c17b4c', textColor: '#1e2a36',
            fontFamily: 'system-ui, -apple-system, sans-serif', borderRadius: '32px', buttonRadius: '48px',
            logoText: 'RIED', logoIcon: '💞', defaultButtonIcon: '✨',
            modeSoloText: '📖 SOLO (список вопросов)',
            modeRemoteText: '💑 IT TAKES TWO (вместе на расстоянии)',
            modeNearText: '👁️ NEAR (глядя в глаза)',
            aiProvider: 'mistral',
            aiApiKey: process.env.API_KEY || '',
            aiModel: 'mistral-large-latest',
            aiApiUrl: process.env.API_URL || 'https://api.mistral.ai'
        };
        fs.writeFileSync(DESIGN_FILE, JSON.stringify(defaultDesign, null, 2));
        return defaultDesign;
    }
    return JSON.parse(fs.readFileSync(DESIGN_FILE));
}
function saveDesign(design) {
    fs.writeFileSync(DESIGN_FILE, JSON.stringify(design, null, 2));
}
app.get('/api/design', (req, res) => {
    res.json(loadDesign());
});

// ---------- Админские эндпоинты ----------
app.post('/admin/add-room', express.json(), (req, res) => {
    const username = checkAuth(req);
    if (!username) return res.status(401).json({ error: 'Unauthorized' });
    const { id, name, description } = req.body;
    if (!id || !name) return res.status(400).json({ error: 'Missing id or name' });
    const rooms = loadRooms();
    if (rooms[id]) return res.status(400).json({ error: 'Room already exists' });
    rooms[id] = { name, description: description || '', order: Object.keys(rooms).length + 1, questions: [] };
    saveRooms(rooms);
    logAndNotify('ADD_ROOM', { id, name }, getClientIp(req), username);
    res.json({ success: true });
});

app.post('/admin/update-room', express.json(), (req, res) => {
    const username = checkAuth(req);
    if (!username) return res.status(401).json({ error: 'Unauthorized' });
    const { id, name, description } = req.body;
    if (!id || !name) return res.status(400).json({ error: 'Missing id or name' });
    const rooms = loadRooms();
    if (!rooms[id]) return res.status(404).json({ error: 'Room not found' });
    rooms[id].name = name;
    rooms[id].description = description || '';
    saveRooms(rooms);
    logAndNotify('UPDATE_ROOM', { id, name }, getClientIp(req), username);
    res.json({ success: true });
});

app.post('/admin/delete-room', express.json(), (req, res) => {
    const username = requireAdmin(req, res);
    if (!username) return;
    const { id } = req.body;
    if (!id) return res.status(400).json({ error: 'Missing id' });
    const rooms = loadRooms();
    if (!rooms[id]) return res.status(404).json({ error: 'Room not found' });
    delete rooms[id];
    saveRooms(rooms);
    logAndNotify('DELETE_ROOM', { id }, getClientIp(req), username);
    res.json({ success: true });
});

app.post('/admin/add-question', express.json(), (req, res) => {
    const username = checkAuth(req);
    if (!username) return res.status(401).json({ error: 'Unauthorized' });
    const { roomId, newQuestion } = req.body;
    if (!roomId || !newQuestion) return res.status(400).json({ error: 'Invalid data' });
    const rooms = loadRooms();
    if (!rooms[roomId]) return res.status(404).json({ error: 'Room not found' });
    rooms[roomId].questions.push(newQuestion);
    saveRooms(rooms);
    logAndNotify('ADD_QUESTION', { roomId, question: newQuestion }, getClientIp(req), username);
    res.json({ success: true, questions: rooms[roomId].questions });
});

app.post('/admin/edit-question', express.json(), (req, res) => {
    const username = checkAuth(req);
    if (!username) return res.status(401).json({ error: 'Unauthorized' });
    const { roomId, index, newText } = req.body;
    if (!roomId || index === undefined || !newText) return res.status(400).json({ error: 'Invalid data' });
    const rooms = loadRooms();
    if (!rooms[roomId] || !rooms[roomId].questions[index]) return res.status(404).json({ error: 'Question not found' });
    rooms[roomId].questions[index] = newText;
    saveRooms(rooms);
    logAndNotify('EDIT_QUESTION', { roomId, index, newText }, getClientIp(req), username);
    res.json({ success: true });
});

app.post('/admin/delete-question', express.json(), (req, res) => {
    const username = checkAuth(req);
    if (!username) return res.status(401).json({ error: 'Unauthorized' });
    const { roomId, index } = req.body;
    if (!roomId || index === undefined) return res.status(400).json({ error: 'Invalid data' });
    const rooms = loadRooms();
    if (!rooms[roomId] || !rooms[roomId].questions[index]) return res.status(404).json({ error: 'Question not found' });
    rooms[roomId].questions.splice(index, 1);
    saveRooms(rooms);
    logAndNotify('DELETE_QUESTION', { roomId, index }, getClientIp(req), username);
    res.json({ success: true });
});

app.post('/admin/save-design', express.json(), (req, res) => {
    const username = checkAuth(req);
    if (!username) return res.status(401).json({ error: 'Unauthorized' });
    const newDesign = req.body;
    saveDesign(newDesign);
    logAndNotify('DESIGN_UPDATED', newDesign, getClientIp(req), username);
    res.json({ success: true });
});

app.post('/admin/save-ai-settings', express.json(), (req, res) => {
    const username = checkAuth(req);
    if (!username) return res.status(401).json({ error: 'Unauthorized' });
    const { provider, apiKey, model, apiUrl } = req.body;
    const design = loadDesign();
    design.aiProvider = provider || design.aiProvider;
    design.aiApiKey = apiKey || design.aiApiKey;
    design.aiModel = model || design.aiModel;
    design.aiApiUrl = apiUrl || design.aiApiUrl;
    saveDesign(design);
    logAndNotify('AI_SETTINGS_UPDATED', { provider, model }, getClientIp(req), username);
    res.json({ success: true });
});

app.get('/admin/logs', (req, res) => {
    const username = requireAdmin(req, res);
    if (!username) return;
    if (!fs.existsSync(LOG_FILE)) return res.json({ logs: '' });
    const logs = fs.readFileSync(LOG_FILE, 'utf8');
    res.json({ logs });
});

// ---------- AI эндпоинты ----------
app.post('/api/deepen', aiLimiter, async (req, res) => {
    const { userAnswer, previousQuestion, room } = req.body;
    if (!userAnswer || !previousQuestion || !room) return res.status(400).json({ error: 'Missing data' });
    try {
        const design = loadDesign();
        const provider = design.aiProvider || 'mistral';
        const apiKey = design.aiApiKey || process.env.API_KEY;
        const model = design.aiModel || 'mistral-large-latest';
        const apiUrl = design.aiApiUrl || 'https://api.mistral.ai';
        if (!apiKey) return res.status(400).json({ error: 'AI API key not configured' });

        let deepQuestion = '';
        if (provider === 'mistral') {
            const response = await axios.post(
                `${apiUrl}/v1/chat/completions`,
                {
                    model: model,
                    messages: [
                        { role: 'system', content: `Ты помощник для пар. Комната: ${room}. Не оценивай ответ. Задай один уточняющий вопрос.` },
                        { role: 'user', content: `Вопрос: "${previousQuestion}". Ответ: "${userAnswer}". Задай уточняющий вопрос.` }
                    ],
                    max_tokens: 100,
                    temperature: 0.7,
                },
                { headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` } }
            );
            deepQuestion = response.data.choices[0].message.content;
        } else {
            throw new Error('Unsupported provider');
        }
        res.json({ deepQuestion });
    } catch (error) {
        console.error('AI error:', error.response?.data || error.message);
        res.status(500).json({ error: 'AI error' });
    }
});

app.post('/api/deepen-near', aiLimiter, async (req, res) => {
    const { room, lastQuestion } = req.body;
    if (!room || !lastQuestion) return res.status(400).json({ error: 'Missing data' });
    try {
        const design = loadDesign();
        const provider = design.aiProvider || 'mistral';
        const apiKey = design.aiApiKey || process.env.API_KEY;
        const model = design.aiModel || 'mistral-large-latest';
        const apiUrl = design.aiApiUrl || 'https://api.mistral.ai';
        if (!apiKey) return res.status(400).json({ error: 'AI API key not configured' });

        let newQuestion = '';
        if (provider === 'mistral') {
            const response = await axios.post(
                `${apiUrl}/v1/chat/completions`,
                {
                    model: model,
                    messages: [
                        { role: 'system', content: `Ты помощник для пар. Комната: ${room}. Задай новый вопрос для пары.` },
                        { role: 'user', content: `Последний вопрос: "${lastQuestion}". Задай следующий вопрос.` }
                    ],
                    max_tokens: 100,
                    temperature: 0.8,
                },
                { headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` } }
            );
            newQuestion = response.data.choices[0].message.content;
        } else throw new Error('Unsupported provider');
        res.json({ newQuestion });
    } catch (error) {
        console.error('AI near error:', error.response?.data || error.message);
        res.status(500).json({ error: 'AI error' });
    }
});

// ---------- REMOTE сессии ----------
const sessions = new Map();
function generateCode() { return Math.random().toString(36).substring(2, 8).toUpperCase(); }
setInterval(() => {
    const now = Date.now();
    for (const [id, sess] of sessions.entries()) {
        if (now - sess.lastActivity > 30 * 60 * 1000) sessions.delete(id);
    }
}, 5 * 60 * 1000);

app.post('/api/remote/create', async (req, res) => {
    const { room } = req.body;
    if (!room) return res.status(400).json({ error: 'No room' });
    const code = generateCode();
    sessions.set(code, {
        code, room, participants: [], currentIndex: 0, currentAnswers: [], aiQuestion: null,
        lastActivity: Date.now(), state: 'waiting'
    });
    res.json({ code });
});
app.post('/api/remote/join', async (req, res) => {
    const { code } = req.body;
    if (!code) return res.status(400).json({ error: 'No code' });
    const sess = sessions.get(code);
    if (!sess) return res.status(404).json({ error: 'Session not found' });
    if (sess.participants.length >= 2) return res.status(400).json({ error: 'Session full' });
    sess.participants.push('user');
    sess.lastActivity = Date.now();
    if (sess.participants.length === 2) sess.state = 'active';
    res.json({ success: true, room: sess.room });
});
app.get('/api/remote/state', async (req, res) => {
    const { code } = req.query;
    if (!code) return res.status(400).json({ error: 'No code' });
    const sess = sessions.get(code);
    if (!sess) return res.status(404).json({ error: 'Session not found' });
    const rooms = loadRooms();
    const roomData = rooms[sess.room];
    const roomQuestions = roomData ? roomData.questions : [];
    const currentQuestion = (sess.currentIndex < roomQuestions.length) ? roomQuestions[sess.currentIndex] : null;
    res.json({
        state: sess.state,
        participantsCount: sess.participants.length,
        currentIndex: sess.currentIndex,
        currentQuestion,
        totalQuestions: roomQuestions.length,
        answers: sess.currentAnswers || [],
        aiQuestion: sess.aiQuestion || null,
        lastActivity: sess.lastActivity
    });
});
app.post('/api/remote/answer', async (req, res) => {
    const { code, answer } = req.body;
    if (!code || !answer) return res.status(400).json({ error: 'Missing data' });
    const sess = sessions.get(code);
    if (!sess) return res.status(404).json({ error: 'Session not found' });
    if (!sess.currentAnswers) sess.currentAnswers = [];
    if (sess.currentAnswers.length < 2) sess.currentAnswers.push(answer);
    else sess.currentAnswers[1] = answer;
    sess.aiQuestion = null;
    sess.lastActivity = Date.now();
    res.json({ success: true });
});
app.post('/api/remote/next', async (req, res) => {
    const { code } = req.body;
    if (!code) return res.status(400).json({ error: 'No code' });
    const sess = sessions.get(code);
    if (!sess) return res.status(404).json({ error: 'Session not found' });
    const rooms = loadRooms();
    const roomData = rooms[sess.room];
    if (sess.currentIndex + 1 < (roomData?.questions.length || 0)) {
        sess.currentIndex++;
        sess.currentAnswers = [];
        sess.aiQuestion = null;
    } else sess.state = 'completed';
    sess.lastActivity = Date.now();
    res.json({ success: true, completed: sess.state === 'completed' });
});
app.post('/api/remote/deepen', aiLimiter, async (req, res) => {
    const { code, question, answer1, answer2, room } = req.body;
    if (!code || !question || !answer1 || !answer2 || !room) return res.status(400).json({ error: 'Missing data' });
    try {
        const design = loadDesign();
        const provider = design.aiProvider || 'mistral';
        const apiKey = design.aiApiKey || process.env.API_KEY;
        const model = design.aiModel || 'mistral-large-latest';
        const apiUrl = design.aiApiUrl || 'https://api.mistral.ai';
        if (!apiKey) return res.status(400).json({ error: 'AI API key not configured' });

        let deepQuestion = '';
        if (provider === 'mistral') {
            const response = await axios.post(
                `${apiUrl}/v1/chat/completions`,
                {
                    model: model,
                    messages: [
                        { role: 'system', content: `Ты помощник для пар. Комната: ${room}. Проанализируй оба ответа и задай уточняющий вопрос.` },
                        { role: 'user', content: `Вопрос: "${question}". Ответ первого: "${answer1}". Ответ второго: "${answer2}". Задай уточняющий вопрос.` }
                    ],
                    max_tokens: 120,
                    temperature: 0.8,
                },
                { headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` } }
            );
            deepQuestion = response.data.choices[0].message.content;
        } else throw new Error('Unsupported provider');
        if (sessions.has(code)) sessions.get(code).aiQuestion = deepQuestion;
        res.json({ deepQuestion });
    } catch (error) {
        console.error('AI remote error:', error.response?.data || error.message);
        res.status(500).json({ error: 'AI error' });
    }
});

app.post('/api/remote/delete', (req, res) => {
    const { code } = req.body;
    if (code && sessions.has(code)) sessions.delete(code);
    res.json({ success: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Сервер запущен на порту ${PORT}`));
