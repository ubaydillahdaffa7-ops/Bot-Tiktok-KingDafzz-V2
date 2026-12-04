import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { getTenantContext, persistTenantState } from './tenant-store.js';

export const DATA_DIR = path.resolve(process.env.APP_DATA_DIR || '.data');
const DB_FILE = path.join(DATA_DIR, 'state.json');
const DEFAULTS = {
  admin: null,
  settings: {
    bridgeBaseUrl: process.env.TIKTOK_BRIDGE_URL || 'http://tiktok-bridge:8000',
    bridgeApiToken: '',
    webhookSecret: '',
    botEnabled: true,
    aiEnabled: true,
    aiMode: 'pollinations',
    aiEndpoint: 'https://gen.pollinations.ai/v1/chat/completions',
    aiModel: 'openai/gpt-5.4-nano',
    aiApiKey: '',
    pollinationsApiKey: '',
    fallbackPrefix: 'Maaf kamu ngetik apa mpruy',
    publicBaseUrl: process.env.APP_PUBLIC_URL || '',
    telegramBotToken: '',
    telegramUpdateOffset: 0,
    platforms: {
      tiktok: { riskAcceptedAt: null },
      telegram: { enabled: false, riskAcceptedAt: null },
      whatsapp: { enabled: false, riskAcceptedAt: null }
    }
  },
  sessions: {},
  downloads: {},
  processedEvents: {},
  stats: { received: 0, replied: 0, aiReplies: 0, toolLinks: 0, outputs: 0, byPlatform: { tiktok: 0, whatsapp: 0, telegram: 0 } },
  logs: []
};

let db = structuredClone(DEFAULTS);
let writeQueue = Promise.resolve();
let revision = 0;
let pools = [];
let databaseConfigured = false;
let databaseInitError = '';
const sessionMemoryFallback = new Map();

const PROVIDERS = [
  ['Neon', 'DATABASE_URL_NEON'],
  ['Supabase', 'DATABASE_URL_SUPABASE'],
  ['Aiven', 'DATABASE_URL_AIVEN'],
  ['Prisma Postgres', 'DATABASE_URL_PRISMA']
];

export function mergeStored(stored = {}) {
  return {
    ...structuredClone(DEFAULTS), ...stored,
    settings: { ...DEFAULTS.settings, ...(stored.settings || {}), platforms: { ...DEFAULTS.settings.platforms, ...(stored.settings?.platforms || {}) } },
    stats: { ...DEFAULTS.stats, ...(stored.stats || {}), byPlatform: { ...DEFAULTS.stats.byPlatform, ...(stored.stats?.byPlatform || {}) } },
    logs: Array.isArray(stored.logs) ? stored.logs.slice(0, 120) : []
  };
}

async function writeLocalSnapshot(snapshot) {
  await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${DB_FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmp, snapshot, { mode: 0o600 });
  await fs.rename(tmp, DB_FILE);
  await fs.chmod(DB_FILE, 0o600).catch(() => {});
}

async function readLocalState() {
  try {
    const stored = JSON.parse(await fs.readFile(DB_FILE, 'utf8'));
    db = mergeStored(stored);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('[storage] Local cache tidak bisa dibaca; mencoba database cloud:', error.message);
    return false;
  }
}

async function ensureSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dafzz_app_state (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      revision BIGINT NOT NULL,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dafzz_sessions (
      sid TEXT PRIMARY KEY,
      sess JSONB NOT NULL,
      expire TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query('ALTER TABLE dafzz_sessions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()');
  await pool.query('CREATE INDEX IF NOT EXISTS dafzz_sessions_expire_idx ON dafzz_sessions (expire)');
}

async function saveSnapshotToPool(pool, snapshot, nextRevision) {
  await pool.query(
    `INSERT INTO dafzz_app_state (id, revision, payload, updated_at)
     VALUES (1, $1, $2::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE
       SET revision = EXCLUDED.revision,
           payload = EXCLUDED.payload,
           updated_at = EXCLUDED.updated_at
     WHERE dafzz_app_state.revision <= EXCLUDED.revision`,
    [nextRevision, snapshot]
  );
}

export async function initStore() {
  await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
  await readLocalState();

  const configured = PROVIDERS
    .map(([name, env]) => ({ name, connectionString: process.env[env] }))
    .filter(item => typeof item.connectionString === 'string' && item.connectionString.trim());

  // Backward compatibility: one DATABASE_URL is treated as the first/primary database.
  if (!configured.length && process.env.DATABASE_URL?.trim()) {
    configured.push({ name: 'PostgreSQL', connectionString: process.env.DATABASE_URL.trim() });
  }
  databaseConfigured = configured.length > 0;

  if (databaseConfigured) {
    try {
      const { Pool } = await import('pg');
      pools = configured.map(item => {
        const pool = new Pool({
          connectionString: item.connectionString,
          max: 2,
          idleTimeoutMillis: 10000,
          connectionTimeoutMillis: 3000,
          query_timeout: 7000,
          statement_timeout: 6000,
          keepAlive: true,
          application_name: 'dafzz-bot'
        });
        const record = { name: item.name, pool, online: false, lastError: '' };
        pool.on('error', error => {
          record.online = false;
          record.lastError = String(error?.message || 'Database connection error').slice(0, 180);
        });
        return record;
      });

      const candidates = [];
      for (const record of pools) {
        try {
          await ensureSchema(record.pool);
          const result = await record.pool.query('SELECT revision, payload FROM dafzz_app_state WHERE id = 1');
          record.online = true;
          record.lastError = '';
          if (result.rows[0]) {
            candidates.push({
              revision: Number(result.rows[0].revision) || 0,
              payload: result.rows[0].payload
            });
          }
        } catch (error) {
          record.online = false;
          record.lastError = String(error?.message || 'Connection failed').slice(0, 180);
        }
      }

      if (candidates.length) {
        candidates.sort((a, b) => b.revision - a.revision);
        revision = candidates[0].revision;
        db = mergeStored(typeof candidates[0].payload === 'string' ? JSON.parse(candidates[0].payload) : candidates[0].payload);
      } else {
        // First deployment: migrate any local JSON state into every reachable database.
        revision = 0;
      }

      const snapshot = JSON.stringify(db);
      const onlineTargets = pools.filter(record => record.online);
      const seeded = await Promise.allSettled(
        onlineTargets.map(record => saveSnapshotToPool(record.pool, snapshot, revision))
      );
      seeded.forEach((result, index) => {
        const record = onlineTargets[index];
        if (result.status === 'rejected') {
          record.online = false;
          record.lastError = String(result.reason?.message || 'Initial sync failed').slice(0, 180);
        }
      });
      databaseInitError = pools.some(item => item.online) ? '' : 'Tidak ada database yang berhasil dihubungkan.';
    } catch (error) {
      databaseInitError = String(error?.message || 'Driver PostgreSQL tidak tersedia');
      pools = [];
      console.error('[storage] Database gagal diinisialisasi:', databaseInitError);
    }
  }

  // Migrate old anonymous-AI defaults without changing explicitly selected custom mode.
  if (!db.settings?.aiMode && String(db.settings?.aiEndpoint || '').includes('ovh.endpoints')) {
    db.settings.aiMode = 'pollinations';
    db.settings.aiEndpoint = 'https://gen.pollinations.ai/v1/chat/completions';
    db.settings.aiModel = 'openai/gpt-5.4-nano';
    db.settings.aiApiKey = '';
    db.settings.pollinationsApiKey = '';
  }
  if (!['pollinations', 'custom'].includes(db.settings.aiMode)) db.settings.aiMode = 'pollinations';
  await fs.chmod(DATA_DIR, 0o700).catch(() => {});
  if (!databaseConfigured) await persist();
}

export function getDb() { return getTenantContext()?.db || db; }
export function hasDatabase() { return databaseConfigured; }

export function getDatabaseStatus() {
  return {
    configured: databaseConfigured,
    online: pools.filter(item => item.online).length,
    total: pools.length,
    providers: pools.map(item => ({
      name: item.name,
      configured: true,
      online: item.online,
      lastError: item.lastError || ''
    })),
    mode: databaseConfigured ? 'replicated-postgresql' : 'local-file',
    initError: databaseInitError
  };
}

export function logActivity(type, message) {
  const target = getDb();
  if (!Array.isArray(target.logs)) target.logs = [];
  target.logs.unshift({
    id: crypto.randomUUID(),
    type: String(type || 'info').slice(0, 32),
    message: String(message || '').slice(0, 220),
    at: new Date().toISOString()
  });
  target.logs = target.logs.slice(0, 120);
}

export function persist() {
  const tenant = getTenantContext();
  if (tenant) return persistTenantState(tenant, tenant.db);
  const snapshotObject = db;
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    const snapshot = JSON.stringify(snapshotObject);
    if (!databaseConfigured) {
      await writeLocalSnapshot(snapshot);
      return;
    }

    const nextRevision = revision + 1;
    const targets = pools;
    const results = await Promise.allSettled(targets.map(async record => {
      try {
        await saveSnapshotToPool(record.pool, snapshot, nextRevision);
        record.online = true;
        record.lastError = '';
        return true;
      } catch (error) {
        record.online = false;
        record.lastError = String(error?.message || 'Write failed').slice(0, 180);
        throw error;
      }
    }));
    const successes = results.filter(item => item.status === 'fulfilled').length;
    if (successes > 0) {
      revision = nextRevision;
      await writeLocalSnapshot(snapshot).catch(() => {});
      return;
    }

    // Keep a best-effort local emergency copy, but do not pretend remote persistence succeeded.
    await writeLocalSnapshot(snapshot).catch(() => {});
    throw new Error('Semua database online gagal menyimpan data. Periksa koneksi DATABASE_URL_* di Render.');
  });
  return writeQueue;
}

export function randomToken(bytes = 24) { return crypto.randomBytes(bytes).toString('base64url'); }

export function pruneExpired(now = Date.now()) {
  const target = getDb();
  for (const [token, entry] of Object.entries(target.sessions)) {
    if (!entry.expiresAt || entry.expiresAt <= now) delete target.sessions[token];
  }
  for (const [token, entry] of Object.entries(target.downloads)) {
    if (!entry.expiresAt || entry.expiresAt <= now) delete target.downloads[token];
  }
  for (const [eventId, entry] of Object.entries(target.processedEvents)) {
    if (!entry.createdAt || entry.createdAt < now - 7 * 86400000) delete target.processedEvents[eventId];
  }
}

export function makePasswordRecord(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return { salt: salt.toString('hex'), hash: hash.toString('hex'), createdAt: new Date().toISOString() };
}

export function verifyPassword(password, record) {
  if (!record?.salt || !record?.hash) return false;
  const expected = Buffer.from(record.hash, 'hex');
  const actual = crypto.scryptSync(password, Buffer.from(record.salt, 'hex'), expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function expiryFromSession(sess) {
  const expires = sess?.cookie?.expires ? new Date(sess.cookie.expires) : null;
  return expires && Number.isFinite(expires.getTime()) ? expires : new Date(Date.now() + 8 * 60 * 60 * 1000);
}

export async function getStoredSession(sid) {
  if (!databaseConfigured) return sessionMemoryFallback.get(sid) || null;
  const results = await Promise.allSettled(pools.map(async record => {
    const result = await record.pool.query(
      'SELECT sess, updated_at FROM dafzz_sessions WHERE sid = $1 AND expire > NOW()',
      [sid]
    );
    record.online = true;
    record.lastError = '';
    return result.rows[0] || null;
  }));
  let newest = null;
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      const record = pools[index];
      record.online = false;
      record.lastError = String(result.reason?.message || 'Session read failed').slice(0, 180);
      return;
    }
    const found = result.value;
    if (found && (!newest || new Date(found.updated_at).getTime() > new Date(newest.updated_at).getTime())) newest = found;
  });
  return newest?.sess || null;
}

export async function setStoredSession(sid, sess) {
  if (!databaseConfigured) {
    sessionMemoryFallback.set(sid, sess);
    return;
  }
  const expire = expiryFromSession(sess);
  const results = await Promise.allSettled(pools.map(async record => {
    try {
      await record.pool.query(
        `INSERT INTO dafzz_sessions (sid, sess, expire, updated_at) VALUES ($1, $2::jsonb, $3, NOW())
         ON CONFLICT (sid) DO UPDATE SET sess = EXCLUDED.sess, expire = EXCLUDED.expire, updated_at = NOW()`,
        [sid, JSON.stringify(sess), expire]
      );
      record.online = true;
      record.lastError = '';
    } catch (error) {
      record.online = false;
      record.lastError = String(error?.message || 'Session write failed').slice(0, 180);
      throw error;
    }
  }));
  if (!results.some(item => item.status === 'fulfilled')) {
    throw new Error('Tidak ada database yang bisa menyimpan sesi admin.');
  }
}

export async function touchStoredSession(sid, sess) {
  if (!databaseConfigured) {
    if (sessionMemoryFallback.has(sid)) sessionMemoryFallback.set(sid, sess);
    return;
  }
  const expire = expiryFromSession(sess);
  const results = await Promise.allSettled(pools.map(async record => {
    try {
      await record.pool.query('UPDATE dafzz_sessions SET expire = $2, updated_at = NOW() WHERE sid = $1', [sid, expire]);
      record.online = true;
      record.lastError = '';
    } catch (error) {
      record.online = false;
      record.lastError = String(error?.message || 'Session touch failed').slice(0, 180);
      throw error;
    }
  }));
  if (!results.some(item => item.status === 'fulfilled')) throw new Error('Tidak ada database yang bisa memperbarui sesi admin.');
}

export async function destroyStoredSession(sid) {
  sessionMemoryFallback.delete(sid);
  if (!databaseConfigured) return;
  const results = await Promise.allSettled(pools.map(async record => {
    try {
      await record.pool.query('DELETE FROM dafzz_sessions WHERE sid = $1', [sid]);
      record.online = true;
      record.lastError = '';
    } catch (error) {
      record.online = false;
      record.lastError = String(error?.message || 'Session delete failed').slice(0, 180);
      throw error;
    }
  }));
  if (!results.some(item => item.status === 'fulfilled')) throw new Error('Tidak ada database yang bisa menghapus sesi admin.');
}

export async function getSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32) return process.env.SESSION_SECRET;
  const file = path.join(DATA_DIR, 'session-secret');
  try { return await fs.readFile(file, 'utf8'); }
  catch {
    const secret = randomToken(48);
    await fs.writeFile(file, secret, { mode: 0o600, flag: 'wx' }).catch(async () => {});
    return fs.readFile(file, 'utf8');
  }
}
