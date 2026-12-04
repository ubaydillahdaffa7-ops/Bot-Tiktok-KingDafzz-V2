import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';

const tenantStorage = new AsyncLocalStorage();
const pendingWrites = new WeakMap();
const tenantContexts = new Map();

export function getTenantContext() {
  return tenantStorage.getStore() || null;
}

export function runWithTenantContext(context, callback) {
  return tenantStorage.run(context, callback);
}

function config() {
  const url = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = String(process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '');
  if (!url || !key) throw new Error('Supabase belum dikonfigurasi pada server.');
  return { url, key };
}

function encryptionKey() {
  const raw = String(process.env.DAFZZ_ENCRYPTION_KEY || '');
  if (!/^[a-f0-9]{64}$/i.test(raw)) throw new Error('Kunci enkripsi server belum dikonfigurasi dengan benar.');
  return Buffer.from(raw, 'hex');
}

function encryptState(state) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(state), 'utf8'), cipher.final()]);
  return { version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: encrypted.toString('base64') };
}

function decryptState(envelope) {
  if (!envelope || envelope.version !== 1) return null;
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const clear = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
  return JSON.parse(clear.toString('utf8'));
}

async function refreshContext(context) {
  if (!context?.refreshToken) return false;
  const { url, key } = config();
  const response = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: context.refreshToken }),
    signal: AbortSignal.timeout(10000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) return false;
  context.accessToken = payload.access_token;
  context.refreshToken = payload.refresh_token || context.refreshToken;
  if (context.session && context.session.userId === context.userId && context.sessionId && typeof context.session.save === 'function') {
    context.session.supabaseAccessToken = context.accessToken;
    context.session.supabaseRefreshToken = context.refreshToken;
    await new Promise(resolve => context.session.save(() => resolve()));
  }
  return true;
}

async function request(path, context, options = {}, retry = true) {
  const { url, key } = config();
  const response = await fetch(`${url}${path}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${context.accessToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(10000)
  });
  if (response.status === 401 && retry && await refreshContext(context)) {
    return request(path, context, options, false);
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Supabase data request gagal (HTTP ${response.status}): ${detail.slice(0, 180)}`);
  }
  if (response.status === 204) return null;
  return response.json().catch(() => null);
}

export async function loadTenantContext({ userId, accessToken, refreshToken, user, session, sessionId }) {
  if (!userId || !accessToken) throw new Error('Sesi akun tidak valid.');
  const cached = tenantContexts.get(userId);
  if (cached) {
    cached.accessToken = accessToken;
    cached.refreshToken = refreshToken || cached.refreshToken;
    cached.user = user;
    cached.session = session || cached.session;
    cached.sessionId = sessionId || cached.sessionId;
    return cached;
  }
  const context = { userId, accessToken, refreshToken, user, session, sessionId, db: null, loaded: false };
  const rows = await request('/rest/v1/dafzz_user_configs?select=general_config&user_id=eq.' + encodeURIComponent(userId) + '&limit=1', context);
  try { context.db = decryptState(rows?.[0]?.general_config); }
  catch (error) { throw new Error('Data akun tidak dapat dibuka. Kunci enkripsi server mungkin berubah.'); }
  context.loaded = Boolean(context.db);
  tenantContexts.set(userId, context);
  return context;
}

export function getCachedTenantContext(userId) {
  return tenantContexts.get(String(userId || '')) || null;
}

export function getCachedTenantContexts() {
  return [...tenantContexts.values()];
}

export function persistTenantState(context, state) {
  if (!context?.userId || !context?.accessToken) return Promise.reject(new Error('Konteks akun tidak valid.'));
  const previous = pendingWrites.get(context) || Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const envelope = encryptState(state);
    await request('/rest/v1/dafzz_user_configs?on_conflict=user_id', context, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        user_id: context.userId,
        general_config: envelope,
        updated_at: new Date().toISOString()
      })
    });
    context.loaded = true;
  });
  pendingWrites.set(context, next);
  return next;
}

export async function getPlatformSession(context, platform, sessionKey) {
  const query = `/rest/v1/dafzz_platform_sessions?select=encrypted_payload,metadata&user_id=eq.${encodeURIComponent(context.userId)}&platform=eq.${encodeURIComponent(platform)}&session_key=eq.${encodeURIComponent(sessionKey)}&limit=1`;
  const rows = await request(query, context);
  const row = rows?.[0];
  if (!row?.encrypted_payload) return null;
  let envelope = row.encrypted_payload;
  if (typeof envelope === 'string') {
    try { envelope = JSON.parse(envelope); } catch { return null; }
  }
  return { payload: decryptState(envelope), metadata: row.metadata || {} };
}

export async function savePlatformSession(context, platform, sessionKey, payload, metadata = {}) {
  const query = '/rest/v1/dafzz_platform_sessions?on_conflict=user_id,platform,session_key';
  await request(query, context, {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      user_id: context.userId,
      platform,
      session_key: sessionKey,
      encrypted_payload: JSON.stringify(encryptState(payload)),
      metadata,
      updated_at: new Date().toISOString()
    })
  });
}

export async function deletePlatformSession(context, platform, sessionKey) {
  let query = `/rest/v1/dafzz_platform_sessions?user_id=eq.${encodeURIComponent(context.userId)}&platform=eq.${encodeURIComponent(platform)}`;
  if (sessionKey) query += `&session_key=eq.${encodeURIComponent(sessionKey)}`;
  await request(query, context, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
}
