import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import session from 'express-session';
import multer from 'multer';
import { DATA_DIR, getDb, getSessionSecret, getStoredSession, setStoredSession, touchStoredSession, destroyStoredSession, initStore, logActivity, persist, pruneExpired, randomToken, mergeStored } from './store.js';
import { loadTenantContext, runWithTenantContext, getTenantContext, getCachedTenantContext, getCachedTenantContexts, savePlatformSession, deletePlatformSession } from './tenant-store.js';
import { verifyTikTokBridgeSignature, safeFileName, isValidHttpUrl } from './security.js';
import { handleTikTokEvent, getCatalogStats, findCatalogTool, getCommandStats, testBotCommand } from './bot.js';
import { getTelegramStatus, getWhatsAppStatus, refreshWhatsAppStatus, sendPlatformText, startConfiguredConnectors, startTelegramPolling, stopTelegramPolling, testTelegramToken, startWhatsApp, stopWhatsApp, handleWhatsAppWorkerEvent, handleTelegramWorkerEvent, syncTikTokWorkerConfig } from './connectors.js';
import { testFreeAI, askFreeAI, isFallbackAIResponse } from './ai.js';

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.resolve('.');
const OUTPUT_DIR = path.join(DATA_DIR, 'outputs');
await initStore();
await fs.mkdir(OUTPUT_DIR, { recursive: true, mode: 0o700 });


async function botWorkerRequest(route, body = {}, method = 'POST') {
  const base = String(process.env.WHATSAPP_WORKER_URL || '').replace(/\/$/, '');
  const secret = String(process.env.WHATSAPP_WORKER_SECRET || '');
  if (!base || !secret) throw new Error('Bot worker belum dikonfigurasi.');
  const query = method === 'GET' ? '?' + new URLSearchParams(body).toString() : '';
  const response = await fetch(base + route + query, {
    method,
    headers: { Authorization: 'Bearer ' + secret, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) throw new Error(payload.error || 'Bot worker gagal merespons (HTTP ' + response.status + ').');
  return payload;
}

const app = express();
if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

class PersistentSessionStore extends session.Store {
  get(sid, callback) {
    getStoredSession(sid).then(value => callback(null, value)).catch(callback);
  }
  set(sid, value, callback) {
    setStoredSession(sid, value).then(() => callback?.(null)).catch(error => callback?.(error));
  }
  touch(sid, value, callback) {
    touchStoredSession(sid, value).then(() => callback?.(null)).catch(error => callback?.(error));
  }
  destroy(sid, callback) {
    destroyStoredSession(sid).then(() => callback?.(null)).catch(error => callback?.(error));
  }
}

const sessionSecret = await getSessionSecret();
app.use(session({
  store: new PersistentSessionStore(),
  name: 'dafzz.admin',
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'strict',
    secure: 'auto',
    maxAge: 8 * 60 * 60 * 1000
  }
}));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024, files: 1, fields: 8 },
  fileFilter: (_req, file, cb) => {
    if (!file.originalname || file.originalname.length > 180) return cb(new Error('Nama file tidak valid.'));
    cb(null, true);
  }
});

function isAdmin(req) { return Boolean(req.session?.userId && req.session?.supabaseAccessToken); }
function isOwner(req) { return req.session?.ownerAuthenticated === true; }
function requireOwner(req, res, next) {
  if (!isOwner(req)) return sendError(res, 401, 'Akses khusus Owner diperlukan.');
  next();
}
function sendError(res, status, message) { return res.status(status).json({ ok: false, error: message }); }
function requireAdmin(req, res, next) {
  if (!isAdmin(req)) return sendError(res, 401, 'Silakan login ke Admin DAFZZ.');
  next();
}
function ensureCsrf(req, res, next) {
  const token = req.get('X-CSRF-Token');
  if (!req.session?.csrfToken || token !== req.session.csrfToken) return sendError(res, 403, 'Sesi keamanan kedaluwarsa. Muat ulang halaman.');
  next();
}
function publicOrigin(req) {
  const configured = getDb().settings.publicBaseUrl || process.env.APP_PUBLIC_URL;
  if (configured) return configured.replace(/\/$/, '');
  const proto = req.get('x-forwarded-proto')?.split(',')[0] || req.protocol;
  return `${proto}://${req.get('host')}`;
}
function withTokenTenant(req, res, next) {
  const token = String(req.params?.token || '');
  const tenantId = token.split('.')[0];
  const context = getCachedTenantContext(tenantId);
  if (!context) return res.status(410).send('Sesi tool kedaluwarsa. Masuk kembali ke akun DAFZZ lalu jalankan tool dari chat bot.');
  return runWithTenantContext(context, next);
}

function makeDownloadToken(fileRecord) {
  const tenantId = getTenantContext()?.userId;
  const token = tenantId ? `${tenantId}.${randomToken(28)}` : randomToken(28);
  getDb().downloads[token] = fileRecord;
  return token;
}

// Every account has its own webhook path and signing secret.
app.post('/webhooks/tiktok', express.raw({ type: 'application/json', limit: '64kb' }), (_req, res) => {
  return res.status(410).send('Webhook lama dinonaktifkan. Gunakan URL webhook khusus akun dari panel DAFZZ.');
});

app.post('/webhooks/tiktok/:userId', express.raw({ type: 'application/json', limit: '64kb' }), async (req, res) => {
  if (process.env.TIKTOK_WORKER_ENABLED === 'true') return res.status(410).send('Webhook TikTok sudah dipindahkan ke worker. Gunakan URL terbaru dari panel DAFZZ.');
  const userId = String(req.params.userId || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) return res.status(404).send('Webhook tidak ditemukan');
  const context = getCachedTenantContext(userId);
  if (!context) return res.status(503).send('Akun perlu masuk ke panel DAFZZ untuk mengaktifkan konektornya.');
  return runWithTenantContext(context, async () => {
    const settings = getDb().settings;
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifyTikTokBridgeSignature(raw, req.headers, settings.webhookSecret)) return res.status(401).send('Invalid webhook signature');
    let event;
    try { event = JSON.parse(raw.toString('utf8')); }
    catch { return res.status(400).send('Invalid JSON'); }
    const headerId = String(req.get('X-TTDM-Event-ID') || '');
    if (!headerId || String(event.id || '') !== headerId) return res.status(401).send('Event ID mismatch');
    const db = getDb();
    if (db.processedEvents[headerId]?.status === 'done') return res.status(200).json({ accepted: true, duplicate: true });
    try {
      db.processedEvents[headerId] = { status: 'processing', createdAt: Date.now() };
      await persist();
      await handleTikTokEvent(event, publicOrigin(req));
      db.processedEvents[headerId] = { status: 'done', createdAt: Date.now() };
      await persist();
      return res.status(200).json({ accepted: true });
    } catch (error) {
      delete db.processedEvents[headerId];
      await persist();
      console.error('[tiktok-webhook]', error?.message || error);
      logActivity('error', 'Pemrosesan webhook TikTok mengalami kesalahan');
      await persist();
      return res.status(500).json({ accepted: false });
    }
  });
});

app.post('/internal/whatsapp/events', express.raw({ type: 'application/json', limit: '500kb' }), async (req, res) => {
  const secret = String(process.env.WHATSAPP_MAIN_WEBHOOK_SECRET || '');
  const supplied = String(req.get('X-DAFZZ-Signature') || '');
  if (!secret || !Buffer.isBuffer(req.body)) return res.status(401).json({ ok: false });
  const expected = crypto.createHmac('sha256', secret).update(req.body).digest('hex');
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return res.status(401).json({ ok: false });
  let payload;
  try { payload = JSON.parse(req.body.toString('utf8')); }
  catch { return res.status(400).json({ ok: false }); }
  const tenantId = String(payload?.tenantId || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId) || !['whatsapp', 'telegram', 'tiktok'].includes(payload?.platform)) {
    return res.status(400).json({ ok: false });
  }
  const context = getCachedTenantContext(tenantId);
  if (!context) return res.status(404).json({ ok: false, error: 'Konteks akun belum dimuat.' });
  try {
    const result = await runWithTenantContext(context, () => payload.platform === 'telegram'
      ? handleTelegramWorkerEvent(payload.event || {})
      : payload.platform === 'tiktok'
        ? handleTikTokEvent(payload.event || {})
        : handleWhatsAppWorkerEvent(payload.event || {}));
    return res.json({ ok: true, processed: result.processed || 0 });
  } catch (error) {
    console.error('[whatsapp-worker-event]', error?.message || error);
    return res.status(500).json({ ok: false });
  }
});

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));

app.get('/healthz', (_req, res) => res.json({ ok: true, app: 'DAFZZ Multi-Platform Bot', tools: getCatalogStats().total }));
app.get('/api/catalog', (_req, res) => res.json(getCatalogStats()));

// Public Chat AI endpoint: API credentials remain on the server and requests are rate limited.
const publicAiRequests = new Map();
app.post('/api/ai/ask', async (req, res) => {
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 100);
  const now = Date.now();
  const recent = (publicAiRequests.get(ip) || []).filter(time => now - time < 60_000);
  if (recent.length >= 10) return sendError(res, 429, 'Batas Chat AI tercapai. Coba lagi sekitar satu menit.');
  recent.push(now);
  publicAiRequests.set(ip, recent);
  if (publicAiRequests.size > 2000) {
    for (const [key, times] of publicAiRequests) if (!times.some(time => now - time < 60_000)) publicAiRequests.delete(key);
  }
  const message = String(req.body?.message || '').trim();
  if (!message) return sendError(res, 400, 'Masukkan pertanyaan atau teks terlebih dahulu.');
  if (message.length > 7000) return sendError(res, 413, 'Teks terlalu panjang. Batas 7.000 karakter.');
  const answer = await askFreeAI(message, { includePrefix: false, requesterIp: ip });
  if (isFallbackAIResponse(answer)) return res.status(503).json({ ok: false, error: answer });
  return res.json({ ok: true, answer });
});

app.get('/api/admin/state', (req, res) => {
  if (!req.session.csrfToken) req.session.csrfToken = randomToken(24);
  res.json({
    setupRequired: false,
    setupTokenRequired: false,
    authenticated: isAdmin(req),
    ownerAuthenticated: isOwner(req),
    csrfToken: req.session.csrfToken
  });
});

function secretMatches(actual, expected) {
  const a = Buffer.from(String(actual || ''));
  const b = Buffer.from(String(expected || ''));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

const loginAttempts = new Map();
function loginLocked(ip) {
  const entry = loginAttempts.get(ip);
  if (!entry) return false;
  if (entry.lockedUntil > Date.now()) return true;
  if (entry.lockedUntil) loginAttempts.delete(ip);
  return false;
}
function failLogin(ip) {
  const entry = loginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= 5) { entry.lockedUntil = Date.now() + 30 * 1000; entry.count = 0; }
  loginAttempts.set(ip, entry);
}

async function fetchSupabaseUserCount() {
  const base = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  if (!base || !serviceKey) return { available: false, totalAccounts: null, note: 'Tambahkan SUPABASE_SERVICE_ROLE_KEY di Render untuk mengaktifkan hitungan akun.' };
  let total = 0;
  const createdTimes = [];
  for (let page = 1; page <= 10000; page += 1) {
    const response = await fetch(base + '/auth/v1/admin/users?page=' + page + '&per_page=1000', {
      headers: { apikey: serviceKey, Authorization: 'Bearer ' + serviceKey },
      signal: AbortSignal.timeout(15000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.msg || payload.message || 'Supabase Auth Admin API tidak dapat diakses.');
    const users = Array.isArray(payload) ? payload : payload.users;
    if (!Array.isArray(users)) throw new Error('Respons daftar akun Supabase tidak valid.');
    total += users.length;
    for (const user of users) {
      const timestamp = Date.parse(user?.created_at || '');
      if (Number.isFinite(timestamp)) createdTimes.push(timestamp);
    }
    if (users.length < 1000) {
      createdTimes.sort((a, b) => a - b);
      const today = new Date();
      const todayStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
      const values = [];
      const labels = [];
      let cursor = 0;
      for (let offset = -6; offset <= 0; offset += 1) {
        const dayStart = todayStart + offset * 86400000;
        const dayEnd = dayStart + 86400000;
        while (cursor < createdTimes.length && createdTimes[cursor] < dayEnd) cursor += 1;
        const date = new Date(dayStart);
        labels.push(date.toISOString().slice(5, 10));
        values.push(offset === 0 ? total : cursor);
      }
      return {
        available: true,
        totalAccounts: total,
        userTrend: { labels, values },
        note: 'Jumlah akun dan riwayat pertumbuhan Supabase Auth berhasil diperiksa.'
      };
    }
  }
  throw new Error('Hitungan akun melewati batas pemeriksaan aman.');
}

app.post('/api/owner/login', ensureCsrf, async (req, res) => {
  const ip = req.ip || 'unknown';
  if (loginLocked(ip)) return sendError(res, 429, 'Terlalu banyak percobaan. Coba lagi setelah 30 detik.');
  const expectedUsername = String(process.env.DAFZZ_OWNER_USERNAME || '').trim().toLowerCase();
  const expectedPassword = String(process.env.DAFZZ_OWNER_PASSWORD || '');
  const username = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!expectedUsername || !expectedPassword) return sendError(res, 503, 'Login Owner belum dikonfigurasi di server Render.');
  if (!secretMatches(username, expectedUsername) || !secretMatches(password, expectedPassword)) {
    failLogin(ip);
    return sendError(res, 401, 'Username atau password Owner tidak cocok.');
  }
  await new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
  req.session.ownerAuthenticated = true;
  req.session.ownerUsername = expectedUsername;
  req.session.csrfToken = randomToken(24);
  loginAttempts.delete(ip);
  return res.json({ ok: true, ownerAuthenticated: true });
});

app.get('/api/owner/overview', requireOwner, async (_req, res) => {
  try {
    const result = await fetchSupabaseUserCount();
    return res.json({ ok: true, ...result, ownerName: '𓆩 ᖽᐸɪղᘜ ༒ ᙃᴀ̷𝖿ᴢᴢ 𓆪' });
  } catch (error) {
    return res.status(503).json({ ok: false, available: false, totalAccounts: null, note: error.message || 'Hitungan akun belum tersedia.' });
  }
});

async function supabaseAdminRequest(path, method = 'GET', body) {
  const base = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  if (!base || !serviceKey) throw new Error('Fitur pengelolaan akun belum aktif. Tambahkan SUPABASE_SERVICE_ROLE_KEY di Render.');
  const response = await fetch(base + '/auth/v1/admin/' + path, {
    method,
    headers: { apikey: serviceKey, Authorization: 'Bearer ' + serviceKey, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.msg || payload.message || payload.error_description || payload.error || 'Permintaan Supabase Auth Admin gagal.');
  return payload;
}

function ownerSafeUser(user) {
  const metaUsername = String(user?.user_metadata?.username || '').trim();
  let username = metaUsername;
  if (!username && typeof user?.email === 'string') {
    const match = user.email.match(/^u-([a-f0-9]+)@accounts\.dafzz-tools\.com$/i);
    if (match) {
      try { username = Buffer.from(match[1], 'hex').toString('utf8'); } catch {}
    }
  }
  return {
    id: String(user.id || ''),
    username: username || 'akun-tanpa-username',
    createdAt: user.created_at || null
  };
}

app.get('/api/owner/accounts', requireOwner, async (req, res) => {
  try {
    const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
    const payload = await supabaseAdminRequest('users?page=' + page + '&per_page=50');
    const users = Array.isArray(payload) ? payload : payload.users;
    if (!Array.isArray(users)) throw new Error('Daftar akun Supabase tidak valid.');
    const count = await fetchSupabaseUserCount();
    return res.json({ ok: true, users: users.map(ownerSafeUser), page, totalAccounts: count.totalAccounts });
  } catch (error) {
    return res.status(503).json({ ok: false, error: error.message || 'Daftar akun tidak dapat dimuat.' });
  }
});

app.post('/api/owner/accounts', ensureCsrf, requireOwner, async (req, res) => {
  let username;
  try { username = normalizeDafzzUsername(req.body?.username); }
  catch (error) { return sendError(res, 400, error.message); }
  const password = String(req.body?.password || '');
  if (password.length < 8 || password.length > 128) return sendError(res, 400, 'Password akun harus terdiri dari 8–128 karakter.');
  try {
    const payload = await supabaseAdminRequest('users', 'POST', {
      email: dafzzUsernameAuthEmail(username),
      password,
      email_confirm: true,
      user_metadata: { username }
    });
    const user = payload.user || payload;
    return res.status(201).json({ ok: true, user: ownerSafeUser(user), note: 'Akun berhasil dibuat dan siap digunakan.' });
  } catch (error) {
    const message = error.message || 'Akun tidak dapat dibuat.';
    const status = /already|exists|registered|duplicate/i.test(message) ? 409 : 400;
    return sendError(res, status, status === 409 ? 'Username tersebut sudah digunakan.' : message);
  }
});

app.delete('/api/owner/accounts/:userId', ensureCsrf, requireOwner, async (req, res) => {
  const userId = String(req.params.userId || '');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return sendError(res, 400, 'ID akun tidak valid.');
  }
  try {
    await supabaseAdminRequest('users/' + encodeURIComponent(userId), 'DELETE');
    return res.json({ ok: true, note: 'Akun berhasil dihapus dari Supabase Auth.' });
  } catch (error) {
    return sendError(res, 400, error.message || 'Akun tidak dapat dihapus.');
  }
});


app.get('/api/owner/system-status', requireOwner, async (_req, res) => {
  try {
    const count = await fetchSupabaseUserCount();
    const contexts = getCachedTenantContexts();
    const platforms = { tiktok: { connected: false }, whatsapp: { connected: false }, telegram: { connected: false } };
    for (const context of contexts) {
      await runWithTenantContext(context, async () => {
        const tg = getTelegramStatus();
        const wa = getWhatsAppStatus();
        platforms.telegram.connected ||= Boolean(tg.connected);
        platforms.whatsapp.connected ||= Boolean(wa.connected);
        const settings = context.db?.settings || {};
        platforms.tiktok.connected ||= Boolean(settings.botEnabled && settings.bridgeBaseUrl);
      });
    }
    const services = [
      { name: 'Website DAFZZ', status: 'ONLINE', ok: true, note: 'Endpoint Owner sedang merespons.' },
      { name: 'Supabase Auth', status: count.available ? 'TERHUBUNG' : 'TIDAK TERSEDIA', ok: Boolean(count.available), note: count.note },
      { name: 'Bot TikTok', status: platforms.tiktok.connected ? 'TERKONFIGURASI' : 'BELUM AKTIF', ok: platforms.tiktok.connected, note: 'Status konfigurasi bot pada sesi akun yang dimuat server.' },
      { name: 'Bot WhatsApp', status: platforms.whatsapp.connected ? 'TERHUBUNG' : 'BELUM TERHUBUNG', ok: platforms.whatsapp.connected, note: 'Koneksi runtime WhatsApp pada sesi yang aktif di server.' },
      { name: 'Bot Telegram', status: platforms.telegram.connected ? 'TERHUBUNG' : 'BELUM TERHUBUNG', ok: platforms.telegram.connected, note: 'Koneksi runtime Telegram pada sesi yang aktif di server.' }
    ];
    return res.json({ ok: true, totalAccounts: count.totalAccounts || 0, userTrend: count.userTrend || null, platforms, services, checkedAt: new Date().toISOString() });
  } catch (error) {
    return sendError(res, 503, error.message || 'Status sistem belum dapat diperiksa.');
  }
});

app.post('/api/owner/logout', ensureCsrf, requireOwner, (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

async function supabaseAuthRequest(route, body, accessToken = '') {
  const base = String(process.env.SUPABASE_URL || '').trim().replace(/\/$/, '');
  // All keys here stay server-side. Prefer the public Auth key; use the service
  // key only as a fallback when the public key is absent in the Render environment.
  const key = [
    process.env.SUPABASE_ANON_KEY,
    process.env.SUPABASE_PUBLISHABLE_KEY,
    process.env.SUPABASE_SERVICE_ROLE_KEY
  ].map(value => String(value || '').trim()).find(Boolean) || '';
  if (!base || !key) {
    console.error('[DAFZZ_AUTH_CONFIG]', JSON.stringify({
      supabaseUrlPresent: Boolean(base),
      supabaseAnonKeyPresent: Boolean(String(process.env.SUPABASE_ANON_KEY || '').trim()),
      supabasePublishableKeyPresent: Boolean(String(process.env.SUPABASE_PUBLISHABLE_KEY || '').trim()),
      serviceRoleKeyPresent: Boolean(String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()),
      selectedKeyPresent: Boolean(key)
    }));
    throw new Error('Layanan akun belum dikonfigurasi. Hubungi pemilik DAFZZ.');
  }
  const response = await fetch(`${base}/auth/v1/${route}`, {
    method: body ? 'POST' : 'GET',
    headers: { apikey: key, 'Content-Type': 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.msg || payload.message || payload.error_description || payload.error || 'Autentikasi gagal.');
  return payload;
}

async function establishUserSession(req, payload) {
  const user = payload.user;
  if (!user?.id || !payload.access_token || !payload.refresh_token) throw new Error('Supabase belum memberikan sesi login. Periksa verifikasi email.');
  await new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
  req.session.userId = user.id;
  req.session.userEmail = user.email || '';
  req.session.supabaseAccessToken = payload.access_token;
  req.session.supabaseRefreshToken = payload.refresh_token;
  req.session.csrfToken = randomToken(24);
}

app.post('/api/admin/setup', ensureCsrf, (_req, res) => sendError(res, 410, 'Setup token lama sudah dinonaktifkan. Gunakan pendaftaran akun.'));
function normalizeDafzzUsername(value) {
  const username = String(value || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,23}$/.test(username)) {
    throw new Error('Username harus 3–24 karakter: huruf kecil, angka, titik, garis bawah, atau tanda hubung.');
  }
  return username;
}

// Supabase Auth tetap mengelola password dan JWT. Alamat internal ini tidak ditampilkan
// kepada pengguna dan hanya dipakai sebagai identifier Auth; email confirmation harus
// dinonaktifkan pada konfigurasi Email provider Supabase agar tidak ada email verifikasi.
function dafzzUsernameAuthEmail(username) {
  // Encode the username so every generated email local-part is validator-safe
  // (usernames may contain underscores, which some email validators reject).
  const encodedUsername = Buffer.from(username, 'utf8').toString('hex');
  return `u-${encodedUsername}@accounts.dafzz-tools.com`;
}

app.post('/api/admin/signup', ensureCsrf, async (req, res) => {
  const ip = req.ip || 'unknown';
  if (loginLocked(ip)) return sendError(res, 429, 'Terlalu banyak percobaan. Coba lagi setelah 30 detik.');
  const password = String(req.body?.password || '');
  let username;
  try { username = normalizeDafzzUsername(req.body?.username); }
  catch (error) { return sendError(res, 400, error.message); }
  if (password.length < 8 || password.length > 128) return sendError(res, 400, 'Password harus terdiri dari 8–128 karakter.');
  try {
    const email = dafzzUsernameAuthEmail(username);
    const payload = await supabaseAuthRequest('signup', { email, password, data: { username } });
    if (payload.access_token) {
      await establishUserSession(req, payload);
      return res.json({ ok: true, authenticated: true });
    }
    return res.status(503).json({
      ok: false,
      error: 'Konfirmasi email masih aktif di Supabase. Pemilik perlu menonaktifkan Confirm email pada Authentication → Providers → Email, lalu coba daftar lagi.'
    });
  } catch (error) { failLogin(ip); return sendError(res, 400, error.message); }
});

app.post('/api/admin/login', ensureCsrf, async (req, res) => {
  const ip = req.ip || 'unknown';
  if (loginLocked(ip)) return sendError(res, 429, 'Terlalu banyak percobaan. Coba lagi setelah 30 detik.');
  const identifier = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  let email;
  try {
    // Email lama tetap diterima sementara agar akun yang sudah ada tidak terkunci.
    email = identifier.includes('@')
      ? identifier.toLowerCase()
      : dafzzUsernameAuthEmail(normalizeDafzzUsername(identifier));
    if (!email || email.length > 254) return sendError(res, 400, 'Masukkan username yang valid.');
    const payload = await supabaseAuthRequest('token?grant_type=password', { email, password });
    await establishUserSession(req, payload);
    loginAttempts.delete(ip);
    return res.json({ ok: true });
  } catch (error) {
    failLogin(ip);
    return sendError(res, 401, error.message || 'Username atau password tidak cocok.');
  }
});

app.post('/api/admin/logout', ensureCsrf, (req, res) => {
  if (!isAdmin(req)) return sendError(res, 401, 'Sesi akun tidak aktif.');
  const tenant = getCachedTenantContext(req.session.userId);
  if (tenant) { tenant.session = null; tenant.sessionId = null; }
  req.session.destroy(() => res.json({ ok: true }));
});

app.use('/api/admin', async (req, res, next) => {
  if (['/state', '/signup', '/login', '/logout', '/setup'].includes(req.path)) return next();
  if (!isAdmin(req)) return sendError(res, 401, 'Silakan masuk ke akun DAFZZ.');
  try {
    const cachedContext = getCachedTenantContext(req.session.userId);
    let accessToken = cachedContext?.accessToken || req.session.supabaseAccessToken;
    let user;
    try {
      user = await supabaseAuthRequest('user', null, accessToken);
    } catch (error) {
      const refreshToken = cachedContext?.refreshToken || req.session.supabaseRefreshToken;
      if (!refreshToken) throw error;
      const refreshed = await supabaseAuthRequest('token?grant_type=refresh_token', { refresh_token: refreshToken });
      accessToken = refreshed.access_token;
      req.session.supabaseAccessToken = refreshed.access_token;
      req.session.supabaseRefreshToken = refreshed.refresh_token || refreshToken;
      user = refreshed.user || await supabaseAuthRequest('user', null, accessToken);
    }
    if (!user?.id || user.id !== req.session.userId) return sendError(res, 401, 'Sesi akun tidak valid. Silakan masuk kembali.');
    const context = await loadTenantContext({ userId: user.id, accessToken, refreshToken: req.session.supabaseRefreshToken, user, session: req.session, sessionId: req.sessionID });
    if (!context.initialized) {
      context.db = mergeStored(context.db || {});
      context.initialized = true;
    }
    await runWithTenantContext(context, async () => {
      if (!context.loaded) await persist();
      await startConfiguredConnectors().catch(error => console.warn('[tenant-connectors]', error?.message || error));
      next();
    });
  } catch (error) {
    console.error('[tenant-auth]', error?.message || error);
    return sendError(res, 503, 'Data akun belum dapat dimuat. Coba lagi sebentar.');
  }
});

app.get('/api/admin/overview', requireAdmin, async (req, res) => {
  const db = getDb();
  const tenant = getTenantContext();
  const accountUser = tenant?.user || {};
  const accountMetadata = accountUser.user_metadata || {};
  const username = String(accountMetadata.username || accountMetadata.user_name || '').slice(0, 24);
  const catalog = getCatalogStats();
  let bridge = { configured: Boolean(db.settings.bridgeApiToken && db.settings.webhookSecret), connected: false, note: 'Belum diuji' };
  if (db.settings.bridgeApiToken) {
    try {
      const response = await fetch(`${db.settings.bridgeBaseUrl.replace(/\/$/, '')}/readyz`, {
        headers: { Authorization: `Bearer ${db.settings.bridgeApiToken}` },
        signal: AbortSignal.timeout(3000)
      });
      bridge.connected = response.ok;
      bridge.note = response.ok ? 'Bridge siap menerima DM' : `Bridge merespons HTTP ${response.status}`;
    } catch { bridge.note = 'Bridge belum dapat dijangkau'; }
  }
  let engineMetrics = null;
  if (process.env.BOT_ENGINE_REMOTE_ENABLED === 'true') {
    try {
      engineMetrics = await botWorkerRequest('/internal/bot/stats', { tenantId: String(getTenantContext()?.userId || '') }, 'GET');
    } catch (error) {
      console.warn('[bot-worker-stats]', String(error?.message || error).slice(0, 180));
    }
  }
  const engineStats = engineMetrics?.stats || db.stats;
  const engineLogs = Array.isArray(engineMetrics?.logs) ? engineMetrics.logs : (Array.isArray(db.logs) ? db.logs : []);
  const activeSessions = Number.isFinite(engineMetrics?.activeSessions)
    ? engineMetrics.activeSessions
    : Object.values(db.sessions).filter(item => item?.expiresAt > Date.now()).length;
  const storedResults = Object.values(db.downloads).filter(item => item?.expiresAt > Date.now()).length;
  const aiMode = db.settings.aiMode === 'custom' ? 'custom' : 'pollinations';
  const platforms = {
    tiktok: { enabled: db.settings.botEnabled !== false, riskAcceptedAt: db.settings.platforms?.tiktok?.riskAcceptedAt || null },
    telegram: { ...getTelegramStatus(), riskAcceptedAt: db.settings.platforms?.telegram?.riskAcceptedAt || null },
    whatsapp: {
      enabled: db.settings.platforms?.whatsapp?.enabled === true,
      connected: getWhatsAppStatus().connected,
      status: getWhatsAppStatus().status,
      phoneNumber: getWhatsAppStatus().phoneNumber,
      displayName: getWhatsAppStatus().displayName,
      lastError: getWhatsAppStatus().lastError,
      riskAcceptedAt: db.settings.platforms?.whatsapp?.riskAcceptedAt || null
    }
  };
  const jakartaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const activityToday = engineLogs.filter(item => {
    if (!item?.at) return false;
    const date = new Date(item.at);
    return !Number.isNaN(date.getTime()) && new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date) === jakartaDate;
  }).length;
  const configuredPlatforms = [
    Boolean(db.settings.bridgeApiToken && db.settings.webhookSecret),
    Boolean(db.settings.telegramBotToken),
    Boolean(db.settings.platforms?.whatsapp?.enabled)
  ].filter(Boolean).length;
  const pollinationsKeySet = String(db.settings.pollinationsApiKey || process.env.POLLINATIONS_API_KEY || '').trim().startsWith('sk_');
  res.json({
    database: { status: 'connected', provider: 'Supabase', note: 'Supabase berhasil diakses untuk akun ini.' },
    adminMetrics: { totalAccounts: null, activityToday, totalLogs: engineLogs.length, configuredPlatforms },
    catalog,
    account: {
      id: String(accountUser.id || req.session.userId || '').slice(0, 8) + '…',
      username: username || 'Pengguna DAFZZ',
      createdAt: accountUser.created_at || null,
      lastSignInAt: accountUser.last_sign_in_at || null
    },
    platforms,
    stats: engineStats,
    bridge,
    bot: { enabled: db.settings.botEnabled !== false, webhookPath: `/webhooks/tiktok/${req.session.userId}`, webhookUrl: process.env.TIKTOK_WORKER_ENABLED === 'true' && process.env.WHATSAPP_WORKER_URL ? process.env.WHATSAPP_WORKER_URL.replace(/\/$/, '') + `/webhooks/tiktok/${req.session.userId}` : '', activeSessions, storedResults },
    storage: { location: 'APP_DATA_DIR/.data', activeSessions, storedResults, bridgeVolume: 'tiktok-data (Docker volume)' },
    ai: {
      enabled: db.settings.aiEnabled,
      mode: aiMode,
      provider: aiMode === 'pollinations' ? (pollinationsKeySet ? 'Pollinations → Kilo → LLM7 → AI Horde' : 'Kilo → LLM7 → AI Horde (Pollinations menunggu secret key)') : 'Custom API → Kilo → LLM7 → AI Horde',
      endpoint: aiMode === 'pollinations' ? 'https://gen.pollinations.ai/v1/chat/completions' : db.settings.aiEndpoint,
      model: aiMode === 'pollinations' ? 'openai/gpt-5.4-nano' : db.settings.aiModel,
      apiKeySet: aiMode === 'pollinations' ? pollinationsKeySet : Boolean(db.settings.aiApiKey)
    },
    logs: engineLogs.slice(0, 30),
    settings: {
      bridgeBaseUrl: db.settings.bridgeBaseUrl,
      bridgeTokenSet: Boolean(db.settings.bridgeApiToken),
      webhookSecretSet: Boolean(db.settings.webhookSecret),
      botEnabled: db.settings.botEnabled !== false,
      aiEnabled: db.settings.aiEnabled,
      aiMode,
      aiEndpoint: aiMode === 'pollinations' ? 'https://gen.pollinations.ai/v1/chat/completions' : db.settings.aiEndpoint,
      aiModel: aiMode === 'pollinations' ? 'openai/gpt-5.4-nano' : db.settings.aiModel,
      aiApiKeySet: Boolean(db.settings.aiApiKey),
      pollinationsApiKeySet: pollinationsKeySet,
      fallbackPrefix: db.settings.fallbackPrefix,
      publicBaseUrl: db.settings.publicBaseUrl
    }
  });
});

app.post('/api/admin/command-test', requireAdmin, ensureCsrf, async (req, res) => {
  const platform = String(req.body?.platform || '').toLowerCase();
  const command = String(req.body?.command || '').trim();
  const mode = String(req.body?.mode || 'simulation').toLowerCase() === 'live' ? 'live' : 'simulation';
  if (!['tiktok', 'whatsapp', 'telegram'].includes(platform)) return sendError(res, 400, 'Pilih platform yang tersedia.');
  if (!command || command.length > 3500) return sendError(res, 400, 'Masukkan satu perintah (maksimal 3.500 karakter).');
  try {
    if (process.env.BOT_ENGINE_REMOTE_ENABLED === 'true') {
      const tenantId = String(getTenantContext()?.userId || '');
      const result = await botWorkerRequest('/internal/bot/test', { tenantId, platform, command, mode });
      return res.json(result);
    }
    const result = await testBotCommand(platform, command, mode);
    return res.json({ ...result, stats: getCommandStats(platform) });
  } catch (error) {
    return sendError(res, 502, error?.message || 'Pengujian perintah gagal.');
  }
});

app.post('/api/admin/settings', requireAdmin, ensureCsrf, async (req, res) => {
  const body = req.body || {};
  const settings = getDb().settings;
  const previousBotEnabled = settings.botEnabled !== false;
  if (typeof body.bridgeBaseUrl === 'string' && body.bridgeBaseUrl.trim()) {
    if (!isValidHttpUrl(body.bridgeBaseUrl.trim())) return sendError(res, 400, 'Alamat bridge harus URL HTTP atau HTTPS yang valid.');
    settings.bridgeBaseUrl = body.bridgeBaseUrl.trim().replace(/\/$/, '');
  }
  if (typeof body.bridgeApiToken === 'string' && body.bridgeApiToken.trim()) settings.bridgeApiToken = body.bridgeApiToken.trim();
  if (typeof body.webhookSecret === 'string' && body.webhookSecret.trim()) settings.webhookSecret = body.webhookSecret.trim();
  if (body.clearBridgeToken === true) settings.bridgeApiToken = '';
  if (body.clearWebhookSecret === true) settings.webhookSecret = '';
  if (typeof body.botEnabled === 'boolean') {
    if (body.botEnabled && !settings.platforms?.tiktok?.riskAcceptedAt && body.riskAcknowledged !== true) return sendError(res, 428, 'Baca dan setujui lima peringatan risiko sebelum mengaktifkan bot TikTok.');
    if (body.riskAcknowledged === true) { settings.platforms ||= {}; settings.platforms.tiktok ||= {}; settings.platforms.tiktok.riskAcceptedAt = new Date().toISOString(); }
    settings.botEnabled = body.botEnabled;
  }
  if (typeof body.aiEnabled === 'boolean') settings.aiEnabled = body.aiEnabled;
  if (body.aiMode === 'pollinations' || body.aiMode === 'custom') settings.aiMode = body.aiMode;
  if (settings.aiMode === 'pollinations') {
    settings.aiEndpoint = 'https://gen.pollinations.ai/v1/chat/completions';
    settings.aiModel = 'openai/gpt-5.4-nano';
  } else {
    if (typeof body.aiEndpoint === 'string' && body.aiEndpoint.trim()) {
      if (!isValidHttpUrl(body.aiEndpoint.trim()) || !body.aiEndpoint.trim().startsWith('https://')) return sendError(res, 400, 'Endpoint AI harus URL HTTPS.');
      settings.aiEndpoint = body.aiEndpoint.trim();
    }
    if (typeof body.aiModel === 'string' && /^[\w./:-]{2,120}$/.test(body.aiModel.trim())) settings.aiModel = body.aiModel.trim();
    if (!settings.aiEndpoint || !settings.aiModel) return sendError(res, 400, 'Endpoint dan model AI manual wajib diisi.');
  }
  if (typeof body.aiApiKey === 'string' && body.aiApiKey.trim()) {
    if (body.aiApiKey.length > 1000) return sendError(res, 400, 'API key terlalu panjang.');
    settings.aiApiKey = body.aiApiKey.trim();
  }
  if (body.clearAiApiKey === true) settings.aiApiKey = '';
  if (typeof body.pollinationsApiKey === 'string' && body.pollinationsApiKey.trim()) {
    if (!body.pollinationsApiKey.trim().startsWith('sk_')) return sendError(res, 400, 'Secret key Pollinations harus berawalan sk_. Jangan gunakan App Key pk_ untuk permintaan API.');
    if (body.pollinationsApiKey.length > 1000) return sendError(res, 400, 'Secret key Pollinations terlalu panjang.');
    settings.pollinationsApiKey = body.pollinationsApiKey.trim();
  }
  if (body.clearPollinationsApiKey === true) settings.pollinationsApiKey = '';
  if (typeof body.fallbackPrefix === 'string' && body.fallbackPrefix.trim().length <= 120) settings.fallbackPrefix = body.fallbackPrefix.trim();
  if (typeof body.publicBaseUrl === 'string') {
    const value = body.publicBaseUrl.trim();
    if (value && (!isValidHttpUrl(value) || !value.startsWith('https://'))) return sendError(res, 400, 'URL publik harus HTTPS.');
    settings.publicBaseUrl = value.replace(/\/$/, '');
  }
  if (typeof body.botEnabled === 'boolean' && previousBotEnabled !== settings.botEnabled) {
    logActivity(settings.botEnabled ? 'bot_on' : 'bot_off', settings.botEnabled ? 'Bot TikTok dinyalakan' : 'Bot TikTok dimatikan');
  }
  logActivity('settings_saved', 'Konfigurasi bot dan AI diperbarui');
  await persist();
  if (process.env.TIKTOK_WORKER_ENABLED === 'true') {
    try { await syncTikTokWorkerConfig(); }
    catch (error) { return sendError(res, 502, 'Konfigurasi tersimpan, tetapi worker TikTok belum menerima sinkronisasi. Coba simpan ulang setelah worker aktif.'); }
  }
  const tenant = getTenantContext();
  if (tenant && settings.bridgeApiToken && settings.webhookSecret) {
    await savePlatformSession(tenant, 'tiktok', 'bridge', {
      bridgeBaseUrl: settings.bridgeBaseUrl,
      bridgeApiToken: settings.bridgeApiToken,
      webhookSecret: settings.webhookSecret
    }, { configuredAt: new Date().toISOString() });
  } else if (tenant) {
    await deletePlatformSession(tenant, 'tiktok', 'bridge');
  }
  return res.json({ ok: true });
});

app.post('/api/admin/test-bridge', requireAdmin, ensureCsrf, async (_req, res) => {
  const settings = getDb().settings;
  if (!settings.bridgeApiToken) return sendError(res, 400, 'Isi token bridge terlebih dahulu.');
  try {
    const response = await fetch(`${settings.bridgeBaseUrl.replace(/\/$/, '')}/readyz`, {
      headers: { Authorization: `Bearer ${settings.bridgeApiToken}` },
      signal: AbortSignal.timeout(5000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return sendError(res, response.status, data.detail || 'Bridge belum siap.');
    logActivity('bridge_test', 'Uji koneksi bridge berhasil');
    await persist();
    return res.json({ ok: true, status: data });
  } catch (error) { return sendError(res, 502, error.message || 'Bridge tidak dapat dijangkau.'); }
});

app.post('/api/admin/test-ai', requireAdmin, ensureCsrf, async (_req, res) => {
  const result = await testFreeAI();
  logActivity(result.ok ? 'ai_test' : 'ai_error', result.ok ? 'Uji koneksi AI berhasil' : 'Uji koneksi AI gagal');
  await persist();
  return res.json({ ok: result.ok, answer: result.answer, note: result.ok ? 'AI memberi respons.' : 'AI belum berhasil menjawab. Periksa secret key Pollinations bila dipakai, lalu periksa koneksi dan status Kilo, LLM7, serta AI Horde.' });
});

// Platform connector configuration. Secrets are never returned to the browser.
app.get('/api/admin/platforms/status', requireAdmin, async (_req, res) => {
  const settings = getDb().settings;
  let whatsappStatus;
  try { whatsappStatus = await refreshWhatsAppStatus(); }
  catch (error) { whatsappStatus = { ...getWhatsAppStatus(), lastError: error?.message || 'Status WhatsApp gagal dimuat.' }; }
  res.json({
    ok: true,
    telegram: { ...getTelegramStatus(), enabled: settings.platforms?.telegram?.enabled === true, riskAcceptedAt: settings.platforms?.telegram?.riskAcceptedAt || null },
    whatsapp: { ...whatsappStatus, enabled: settings.platforms?.whatsapp?.enabled === true, riskAcceptedAt: settings.platforms?.whatsapp?.riskAcceptedAt || null }
  });
});

app.post('/api/admin/platforms/telegram/test', requireAdmin, ensureCsrf, async (req, res) => {
  try {
    const identity = await testTelegramToken(String(req.body?.token || ''));
    return res.json({ ok: true, bot: { username: identity.bot.username, firstName: identity.bot.first_name }, webhookActive: Boolean(identity.webhook?.url) });
  } catch (error) { return sendError(res, 400, error.message || 'Token Telegram tidak bisa diperiksa.'); }
});

app.post('/api/admin/platforms/telegram/config', requireAdmin, ensureCsrf, async (req, res) => {
  const settings = getDb().settings;
  const token = String(req.body?.token || '').trim();
  const enabled = req.body?.enabled === true;
  if (token && token.length > 300) return sendError(res, 400, 'Token Telegram terlalu panjang.');
  if (enabled && !token && !settings.telegramBotToken) return sendError(res, 400, 'Masukkan token Telegram terlebih dahulu.');
  if (enabled && req.body?.riskAcknowledged !== true && !settings.platforms?.telegram?.riskAcceptedAt) return sendError(res, 428, 'Setujui lima peringatan risiko sebelum mengaktifkan Telegram.');
  const changed = token && token !== settings.telegramBotToken;
  if (changed || !enabled) await stopTelegramPolling();
  if (token) settings.telegramBotToken = token;
  settings.platforms ||= {};
  settings.platforms.telegram ||= {};
  settings.platforms.telegram.enabled = enabled;
  if (req.body?.riskAcknowledged === true) settings.platforms.telegram.riskAcceptedAt = new Date().toISOString();
  if (!enabled) settings.telegramUpdateOffset = 0;
  await persist();
  const tenant = getTenantContext();
  if (tenant && enabled && settings.telegramBotToken) {
    await savePlatformSession(tenant, 'telegram', 'bot-token', {
      token: settings.telegramBotToken,
      updateOffset: settings.telegramUpdateOffset || 0
    }, { enabled: true });
  } else if (tenant) {
    await deletePlatformSession(tenant, 'telegram', 'bot-token');
  }
  if (enabled) {
    try { await startTelegramPolling(); }
    catch (error) {
      logActivity('telegram_error', `Bot Telegram gagal diaktifkan: ${error.message}`);
      await persist();
      return sendError(res, 502, error.message || 'Bot Telegram gagal dimulai.');
    }
  }
  logActivity(enabled ? 'telegram_configured' : 'telegram_stopped', enabled ? 'Bot Telegram diaktifkan' : 'Bot Telegram dinonaktifkan');
  await persist();
  return res.json({ ok: true, telegram: getTelegramStatus() });
});

app.post('/api/admin/platforms/whatsapp/qr', requireAdmin, ensureCsrf, async (req, res) => {
  if (req.body?.riskAcknowledged !== true && !getDb().settings.platforms?.whatsapp?.riskAcceptedAt) return sendError(res, 428, 'Setujui lima peringatan risiko sebelum menautkan WhatsApp.');
  const settings = getDb().settings;
  settings.platforms ||= {};
  settings.platforms.whatsapp ||= {};
  settings.platforms.whatsapp.enabled = true;
  if (req.body?.riskAcknowledged === true) settings.platforms.whatsapp.riskAcceptedAt = new Date().toISOString();
  await persist();
  try {
    // Start a fresh unregistered socket for the QR flow, without deleting saved credentials.
    await stopWhatsApp();
    const status = await startWhatsApp();
    logActivity('whatsapp_qr_started', 'Proses penautan WhatsApp melalui QR dimulai');
    await persist();
    return res.json({ ok: true, whatsapp: status });
  } catch (error) {
    logActivity('whatsapp_error', `Konektor QR WhatsApp gagal dimulai: ${error.message}`);
    await persist();
    return sendError(res, 502, error.message || 'QR WhatsApp gagal dibuat.');
  }
});

app.post('/api/admin/platforms/whatsapp/pair', requireAdmin, ensureCsrf, async (req, res) => {
  if (req.body?.riskAcknowledged !== true && !getDb().settings.platforms?.whatsapp?.riskAcceptedAt) return sendError(res, 428, 'Setujui lima peringatan risiko sebelum menautkan WhatsApp.');
  const phoneNumber = String(req.body?.phoneNumber || '').trim();
  const settings = getDb().settings;
  settings.platforms ||= {};
  settings.platforms.whatsapp ||= {};
  settings.platforms.whatsapp.enabled = true;
  if (req.body?.riskAcknowledged === true) settings.platforms.whatsapp.riskAcceptedAt = new Date().toISOString();
  await persist();
  try {
    if (!phoneNumber) return sendError(res, 400, 'Masukkan nomor WhatsApp dengan kode negara untuk meminta kode pairing.');
    const status = await startWhatsApp(phoneNumber);
    // Pairing code may be generated after this request is acknowledged; the dashboard polls status.
    logActivity('whatsapp_pair_started', 'Kode pairing WhatsApp berhasil diminta');
    await persist();
    return res.json({ ok: true, whatsapp: status });
  } catch (error) {
    logActivity('whatsapp_error', `Konektor WhatsApp gagal dimulai: ${error.message}`);
    await persist();
    return sendError(res, 502, error.message || 'Konektor WhatsApp gagal dimulai.');
  }
});

app.post('/api/admin/platforms/whatsapp/logout', requireAdmin, ensureCsrf, async (_req, res) => {
  const settings = getDb().settings;
  settings.platforms ||= {};
  settings.platforms.whatsapp ||= {};
  try {
    // Stop the remote worker before changing the persisted enabled flag. A worker
    // timeout/502 must return a controlled response, never an unhandled rejection.
    const status = await stopWhatsApp({ logout: true });
    settings.platforms.whatsapp.enabled = false;
    await persist();
    logActivity('whatsapp_logged_out', 'Sesi WhatsApp dihapus dan konektor dinonaktifkan');
    return res.json({ ok: true, whatsapp: status });
  } catch (error) {
    const message = String(error?.message || 'Server WhatsApp tidak dapat menyelesaikan logout.');
    logActivity('whatsapp_error', 'Logout WhatsApp gagal karena worker tidak dapat dijangkau.');
    await persist().catch(persistError => console.warn('[whatsapp-logout-persist]', persistError?.message || persistError));
    console.warn('[whatsapp-logout]', message);
    return sendError(res, 502, 'Logout WhatsApp belum selesai. Server worker mungkin sedang tidur atau tidak tersedia. Coba lagi setelah worker aktif.');
  }
});

app.post('/api/admin/platforms/whatsapp/stop', requireAdmin, ensureCsrf, async (_req, res) => {
  const settings = getDb().settings;
  settings.platforms ||= {};
  settings.platforms.whatsapp ||= {};
  try {
    const status = await stopWhatsApp();
    settings.platforms.whatsapp.enabled = false;
    await persist();
    return res.json({ ok: true, whatsapp: status });
  } catch (error) {
    const message = String(error?.message || 'Server WhatsApp tidak dapat dihentikan.');
    logActivity('whatsapp_error', 'Stop WhatsApp gagal karena worker tidak dapat dijangkau.');
    await persist().catch(persistError => console.warn('[whatsapp-stop-persist]', persistError?.message || persistError));
    console.warn('[whatsapp-stop]', message);
    return sendError(res, 502, 'WhatsApp belum berhasil dihentikan. Server worker mungkin sedang tidur atau tidak tersedia. Coba lagi setelah worker aktif.');
  }
});

app.post('/api/run/:token/result', upload.single('file'), withTokenTenant, async (req, res) => {
  const db = getDb();
  pruneExpired();
  let runSession = db.sessions[req.params.token];
  let remoteRunSession = false;
  if ((!runSession || runSession.expiresAt <= Date.now()) && process.env.BOT_ENGINE_REMOTE_ENABLED === 'true') {
    try {
      const tenantId = String(getTenantContext()?.userId || '');
      const remote = await botWorkerRequest('/internal/bot/session', { tenantId, token: req.params.token }, 'GET');
      runSession = remote.session;
      remoteRunSession = true;
    } catch {}
  }
  if (!runSession || runSession.expiresAt <= Date.now()) return sendError(res, 410, 'Sesi DAFZZ sudah kedaluwarsa. Jalankan perintah tool lagi dari chat bot.');
  let buffer;
  let fileName;
  let mime;
  if (req.file) {
    buffer = req.file.buffer;
    fileName = safeFileName(req.file.originalname);
    mime = req.file.mimetype || 'application/octet-stream';
  } else {
    const outputText = String(req.body?.text || '');
    if (!outputText || outputText.length > 500_000) return sendError(res, 400, 'Hasil teks kosong atau terlalu besar.');
    buffer = Buffer.from(outputText, 'utf8');
    fileName = safeFileName(req.body?.filename || 'hasil.txt');
    mime = 'text/plain; charset=utf-8';
  }
  const diskName = `${crypto.randomUUID()}-${fileName}`;
  const diskPath = path.join(OUTPUT_DIR, diskName);
  await fs.writeFile(diskPath, buffer, { mode: 0o600 });
  const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
  const downloadToken = makeDownloadToken({ fileName, diskPath, mime, size: buffer.length, expiresAt, conversationId: runSession.conversationId });
  runSession.lastDownloadToken = downloadToken;
  runSession.lastResultAt = Date.now();
  runSession.state = 'result-ready';
  db.stats.outputs += 1;
  logActivity('result_saved', `Hasil tool ${runSession.toolSlug} disimpan`);
  if (remoteRunSession) {
    const tenantId = String(getTenantContext()?.userId || '');
    await botWorkerRequest('/internal/bot/session/update', {
      tenantId, token: req.params.token,
      patch: { lastDownloadToken: downloadToken, lastResultAt: runSession.lastResultAt, state: 'result-ready', outputSaved: true, toolSlug: runSession.toolSlug }
    });
    await persist().catch(() => {});
  } else {
    await persist();
  }

  const base = publicOrigin(req);
  const link = `${base}/download/${downloadToken}`;
  const tool = findCatalogTool(runSession.toolSlug);
  const reply = [
    `DAFZZ - HASIL ${tool?.name?.toUpperCase() || 'TOOL'}`,
    'Proses selesai. File hasil dapat diunduh melalui tautan ini:',
    link,
    '',
    `Nama file: ${fileName}`,
    `Ukuran: ${(buffer.length / 1024).toFixed(1)} KB`,
    'Tautan berlaku 24 jam.'
  ].join('\n');
  let sent = false;
  try {
    const key = crypto.createHash('sha256').update(`${req.params.token}:${diskName}`).digest('hex');
    await sendPlatformText(runSession.platform || 'tiktok', runSession.conversationId, reply, `result:${key}`);
    sent = true;
  } catch (error) {
    console.error('[result-notify]', error?.message || error);
  }
  return res.json({ ok: true, fileName, size: buffer.length, downloadUrl: link, notified: sent, notifiedTikTok: (runSession.platform || 'tiktok') === 'tiktok' ? sent : false, platform: runSession.platform || 'tiktok' });
});

app.get('/api/run/:token/status', withTokenTenant, async (req, res) => {
  let runSession = getDb().sessions[req.params.token];
  if ((!runSession || runSession.expiresAt <= Date.now()) && process.env.BOT_ENGINE_REMOTE_ENABLED === 'true') {
    try {
      const tenantId = String(getTenantContext()?.userId || '');
      runSession = (await botWorkerRequest('/internal/bot/session', { tenantId, token: req.params.token }, 'GET')).session;
    } catch {}
  }
  if (!runSession || runSession.expiresAt <= Date.now()) return sendError(res, 404, 'Sesi tidak ditemukan.');
  res.json({ ok: true, toolSlug: runSession.toolSlug, state: runSession.state, expiresAt: runSession.expiresAt });
});

app.get('/download/:token', withTokenTenant, async (req, res) => {
  pruneExpired();
  const record = getDb().downloads[req.params.token];
  if (!record || record.expiresAt <= Date.now()) return res.status(404).send('Tautan unduhan tidak ditemukan atau sudah kedaluwarsa.');
  try {
    await fs.access(record.diskPath);
    res.setHeader('Content-Type', record.mime || 'application/octet-stream');
    res.setHeader('Content-Length', record.size);
    res.setHeader('Content-Disposition', `attachment; filename="${record.fileName.replace(/["\\\r\n]/g, '_')}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.sendFile(record.diskPath);
  } catch { return res.status(404).send('File hasil sudah tidak tersedia.'); }
});

app.get('/', async (req, res, next) => {
  try {
    const html = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    const origin = publicOrigin(req);
    res.type('html').send(html.replaceAll('__PUBLIC_ORIGIN__', origin));
  } catch (error) { next(error); }
});

app.get('/admin', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));
app.get('/bot', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'bot.html')));
app.get('/bot/config', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));
app.get('/run/:token', withTokenTenant, async (req, res) => {
  let entry = getDb().sessions[req.params.token];
  if ((!entry || entry.expiresAt <= Date.now()) && process.env.BOT_ENGINE_REMOTE_ENABLED === 'true') {
    try {
      const tenantId = String(getTenantContext()?.userId || '');
      entry = (await botWorkerRequest('/internal/bot/session', { tenantId, token: req.params.token }, 'GET')).session;
    } catch {}
  }
  if (!entry || entry.expiresAt <= Date.now()) return res.status(410).send('Sesi tool kedaluwarsa. Jalankan perintah tool kembali dari chat bot.');
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});
app.get('/upload', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
app.use(express.static(PUBLIC_DIR, { index: 'index.html', dotfiles: 'ignore', etag: true, maxAge: '1h' }));

app.use((error, _req, res, _next) => {
  console.error('[server]', error?.stack || error);
  if (error instanceof multer.MulterError) return sendError(res, error.code === 'LIMIT_FILE_SIZE' ? 413 : 400, error.code === 'LIMIT_FILE_SIZE' ? 'File hasil melebihi batas 30 MB.' : 'Upload tidak valid.');
  return sendError(res, 500, 'Terjadi kesalahan pada server.');
});

setInterval(async () => {
  const livePaths = new Set();
  for (const context of getCachedTenantContexts()) {
    await runWithTenantContext(context, async () => {
      const db = getDb();
      const before = Object.keys(db.downloads).length;
      pruneExpired();
      if (Object.keys(db.downloads).length !== before) await persist().catch(error => console.warn('[tenant-cleanup]', error?.message || error));
      for (const item of Object.values(db.downloads)) if (item?.diskPath) livePaths.add(item.diskPath);
    });
  }
  try {
    const files = await fs.readdir(OUTPUT_DIR);
    for (const name of files) {
      const target = path.join(OUTPUT_DIR, name);
      if (!livePaths.has(target)) await fs.unlink(target).catch(() => {});
    }
  } catch { /* cleanup is best effort */ }
}, 60 * 60 * 1000).unref();

app.listen(PORT, '0.0.0.0', () => {
  // Tenant connectors are started only inside an authenticated account context.
  const catalog = getCatalogStats();
  console.log(`DAFZZ web/bot listening on :${PORT}; catalog=${catalog.total}, categories=${catalog.categories.length}`);
});
