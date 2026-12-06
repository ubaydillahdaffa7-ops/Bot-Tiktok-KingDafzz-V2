import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Baileys adapter for the staged failover manager.
 * It uses a dedicated auth directory and never reads/deletes the legacy
 * connectors.js whatsapp-auth directory.
 */
export function createBaileysAdapter({
  dataDir,
  loadDependencies = async () => {
    const baileys = await import('@whiskeysockets/baileys');
    return {
      makeWASocket: baileys.default,
      useMultiFileAuthState: baileys.useMultiFileAuthState,
      fetchLatestBaileysVersion: baileys.fetchLatestBaileysVersion,
      Browsers: baileys.Browsers
    };
  },
  onConnectionUpdate = () => {},
  onMessages = () => {},
  openTimeoutMs = 45000
} = {}) {
  if (!dataDir) throw new Error('dataDir wajib disediakan untuk adapter Baileys.');

  let socket = null;
  let startPromise = null;
  let generation = 0;
  let connected = false;

  function authDirectory(tenantId) {
    const tenantHash = crypto.createHash('sha256').update(String(tenantId)).digest('hex').slice(0, 24);
    return path.join(dataDir, 'whatsapp-engine-sessions', 'baileys', tenantHash);
  }

  async function exportSession(directory) {
    const names = await fs.readdir(directory).catch(() => []);
    const files = {};
    let total = 0;
    for (const name of names) {
      if (!/^[a-zA-Z0-9._-]+\.json$/.test(name)) continue;
      const value = await fs.readFile(path.join(directory, name), 'utf8');
      total += Buffer.byteLength(value, 'utf8');
      if (total > 1500000) throw new Error('Sesi Baileys melebihi batas penyimpanan 1,5 MB.');
      files[name] = value;
    }
    return files;
  }

  async function restoreSession(directory, snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return;
    for (const [name, value] of Object.entries(snapshot)) {
      if (!/^[a-zA-Z0-9._-]+\.json$/.test(name) || typeof value !== 'string' || value.length > 500000) continue;
      await fs.writeFile(path.join(directory, name), value, { mode: 0o600 });
    }
  }

  async function stop() {
    ++generation;
    const current = socket;
    socket = null;
    connected = false;
    if (current) {
      try { current.end(undefined); } catch {}
    }
    if (startPromise) {
      await startPromise.catch(() => {});
      startPromise = null;
    }
  }

  async function start({ tenantId, session, saveSession: persistSession, phoneNumber = '' } = {}) {
    if (!tenantId || typeof persistSession !== 'function') {
      throw new Error('tenantId dan penyimpan sesi wajib tersedia untuk Baileys.');
    }
    if (connected && socket) return { connected: true, reused: true };
    if (startPromise) return startPromise;

    const myGeneration = ++generation;
    startPromise = (async () => {
      const deps = await loadDependencies();
      const directory = authDirectory(tenantId);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const existing = await fs.readdir(directory).catch(() => []);
      if (!existing.length) await restoreSession(directory, session);

      const auth = await deps.useMultiFileAuthState(directory);
      const latest = await deps.fetchLatestBaileysVersion?.().catch(() => null);
      if (myGeneration !== generation) throw new Error('Startup Baileys dibatalkan.');

      const nextSocket = deps.makeWASocket({
        auth: auth.state,
        ...(latest?.version ? { version: latest.version } : {}),
        printQRInTerminal: false,
        browser: deps.Browsers?.ubuntu ? deps.Browsers.ubuntu('DAFZZ Bot') : undefined,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false
      });
      socket = nextSocket;

      nextSocket.ev.on('creds.update', async (...args) => {
        if (myGeneration !== generation || socket !== nextSocket) return;
        await auth.saveCreds(...args);
        const snapshot = await exportSession(directory);
        if (Object.keys(snapshot).length) await persistSession(snapshot);
      });

      nextSocket.ev.on('messages.upsert', event => {
        if (myGeneration !== generation || socket !== nextSocket) return;
        Promise.resolve(onMessages(event, nextSocket)).catch(error => {
          console.warn('[baileys-adapter-messages]', error?.message || error);
        });
      });

      return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => finish(new Error(
          'Baileys tidak berhasil tersambung dalam batas waktu. Mesin cadangan belum dijalankan.'
        )), openTimeoutMs);

        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) {
            if (socket === nextSocket) socket = null;
            connected = false;
            try { nextSocket.end(error); } catch {}
            reject(error);
          } else {
            connected = true;
            resolve(value);
          }
        };

        nextSocket.ev.on('connection.update', update => {
          if (myGeneration !== generation || socket !== nextSocket) return;
          Promise.resolve(onConnectionUpdate(update, nextSocket)).catch(error => {
            console.warn('[baileys-adapter-status]', error?.message || error);
          });
          if (update.connection === 'open') {
            const snapshotPromise = exportSession(directory)
              .then(value => Object.keys(value).length ? persistSession(value) : undefined);
            snapshotPromise.then(() => finish(null, {
              connected: true,
              engine: 'baileys',
              phoneNumber: String(phoneNumber || '')
            })).catch(finish);
          }
          if (update.connection === 'close') {
            const reason = update.lastDisconnect?.error?.message || 'Koneksi Baileys ditutup.';
            finish(new Error(reason));
          }
        });
      });
    })().finally(() => { startPromise = null; });

    return startPromise;
  }

  async function sendText(chatId, text) {
    if (!socket || !connected) throw new Error('Baileys belum terhubung.');
    return socket.sendMessage(String(chatId), { text: String(text || '').slice(0, 3900) });
  }

  return {
    start,
    stop,
    sendText,
    getStatus: () => ({ engine: 'baileys', connected, running: Boolean(socket) })
  };
}
