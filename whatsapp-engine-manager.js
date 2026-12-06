/**
 * DAFZZ WhatsApp engine failover foundation.
 *
 * This module deliberately has no WhatsApp-library imports. Each adapter is
 * isolated and receives only its own session slot. It is not wired into the
 * production connector until every adapter passes the compatibility tests.
 */
const ENGINE_ORDER = Object.freeze(['baileys', 'whatsapp-web.js', 'wppconnect', 'open-wa']);

export function createWhatsAppEngineManager({
  tenantId,
  loadSession,
  saveSession,
  notifyOwner = async () => {},
  onStateChange = () => {}
}) {
  if (!tenantId) throw new Error('tenantId wajib diisi.');
  if (typeof loadSession !== 'function' || typeof saveSession !== 'function') {
    throw new Error('Penyimpanan sesi per mesin wajib disediakan.');
  }

  const adapters = new Map();
  let active = null;
  let operation = Promise.resolve();
  let generation = 0;
  let state = { status: 'idle', activeEngine: null, lastError: '', attempts: [] };

  const publish = patch => {
    state = { ...state, ...patch };
    onStateChange({ ...state, attempts: [...state.attempts] });
    return state;
  };

  const serialize = task => {
    const next = operation.catch(() => {}).then(task);
    operation = next;
    return next;
  };

  function register(id, adapter) {
    if (!ENGINE_ORDER.includes(id)) throw new Error(`Mesin tidak dikenal: ${id}`);
    if (!adapter || typeof adapter.start !== 'function' || typeof adapter.stop !== 'function') {
      throw new Error(`Adapter ${id} wajib memiliki start() dan stop().`);
    }
    adapters.set(id, adapter);
  }

  async function stopActive(reason = 'switch') {
    const previous = active;
    active = null;
    if (!previous) return;
    try {
      await previous.adapter.stop({ reason });
    } finally {
      publish({ activeEngine: null, status: 'stopped' });
    }
  }

  async function tryEngine(id, options, attemptGeneration) {
    const adapter = adapters.get(id);
    if (!adapter) throw new Error(`Adapter ${id} belum dipasang atau belum lulus uji.`);

    // Never let the next engine start before the previous adapter is stopped.
    await stopActive('failover');
    if (attemptGeneration !== generation) throw new Error('Percobaan koneksi dibatalkan.');

    const sessionKey = `whatsapp:${id}:auth`;
    const session = await loadSession(tenantId, sessionKey);
    publish({ status: 'starting', activeEngine: null, lastError: '' });

    let result;
    const queuedEvents = [];
    const handleEngineEvent = event => {
      if (attemptGeneration !== generation) return;
      if (!active || active.id !== id) {
        queuedEvents.push(event);
        return;
      }
      if (event?.type === 'connected') {
        publish({ status: 'connected', activeEngine: id, lastError: '' });
      } else if (event?.type === 'disconnected') {
        publish({ status: 'reconnecting', activeEngine: id, lastError: String(event.reason || 'Koneksi mesin terputus.') });
        failover(event.reason || 'connection-lost', options).catch(error => {
          publish({ status: 'error', activeEngine: null, lastError: error?.message || 'Failover gagal.' });
        });
      }
    };
    try {
      result = await adapter.start({
        ...options,
        tenantId,
        session: session ?? null,
        saveSession: payload => saveSession(tenantId, sessionKey, payload),
        onEngineEvent: handleEngineEvent
      });
      if (!result || (result.connected !== true && result.pending !== true)) {
        throw new Error(result?.lastError || `Mesin ${id} tidak mengonfirmasi koneksi atau status penautan.`);
      }
    } catch (error) {
      try { await adapter.stop({ reason: 'start-failed' }); } catch {}
      throw error;
    }

    if (attemptGeneration !== generation) {
      try { await adapter.stop({ reason: 'superseded' }); } catch {}
      throw new Error('Percobaan koneksi dibatalkan.');
    }

    active = { id, adapter };
    publish({
      status: result.connected === true ? 'connected' : 'waiting-for-link',
      activeEngine: id,
      lastError: ''
    });
    for (const event of queuedEvents) handleEngineEvent(event);
    return { engine: id, ...result };
  }

  async function connect(options = {}, { fromEngine = null } = {}) {
    return serialize(async () => {
      const attemptGeneration = ++generation;
      const startIndex = fromEngine ? Math.max(0, ENGINE_ORDER.indexOf(fromEngine) + 1) : 0;
      const candidates = ENGINE_ORDER.slice(startIndex);
      const attempts = [];

      publish({ status: 'trying', activeEngine: active?.id || null, lastError: '', attempts: [] });
      for (const id of candidates) {
        if (!adapters.has(id)) {
          attempts.push({ engine: id, ok: false, skipped: true, reason: 'Adapter belum tersedia.' });
          publish({ attempts: [...attempts] });
          continue;
        }
        try {
          const result = await tryEngine(id, options, attemptGeneration);
          attempts.push({ engine: id, ok: true });
          publish({ attempts: [...attempts] });
          if (fromEngine && id !== fromEngine) {
            await notifyOwner({
              tenantId,
              event: 'whatsapp_engine_failover',
              from: fromEngine,
              to: id,
              message: `WhatsApp berpindah dari ${fromEngine} ke ${id}.`
            });
          }
          return { ...result, attempts: [...attempts] };
        } catch (error) {
          attempts.push({ engine: id, ok: false, reason: String(error?.message || 'Koneksi gagal').slice(0, 240) });
          publish({ status: 'trying', activeEngine: null, lastError: attempts.at(-1).reason, attempts: [...attempts] });
        }
      }

      await stopActive('all-engines-failed');
      const message = 'Semua mesin WhatsApp yang tersedia gagal tersambung.';
      publish({ status: 'error', activeEngine: null, lastError: message, attempts: [...attempts] });
      throw Object.assign(new Error(message), { attempts });
    });
  }

  function failover(reason = 'connection-lost', options = {}) {
    const failedEngine = active?.id || state.activeEngine;
    return serialize(async () => {
      ++generation;
      await stopActive(reason);
      if (!failedEngine) throw new Error('Tidak ada mesin aktif untuk dipindahkan.');
      return connectAfterStop(options, failedEngine);
    });
  }

  async function connectAfterStop(options, failedEngine) {
    // Reuse the ordered fallback routine without nesting the serializer.
    const attempts = [];
    const candidates = ENGINE_ORDER.slice(Math.max(0, ENGINE_ORDER.indexOf(failedEngine) + 1));
    const attemptGeneration = generation;
    for (const id of candidates) {
      if (!adapters.has(id)) {
        attempts.push({ engine: id, ok: false, skipped: true, reason: 'Adapter belum tersedia.' });
        continue;
      }
      try {
        const result = await tryEngine(id, options, attemptGeneration);
        attempts.push({ engine: id, ok: true });
        await notifyOwner({
          tenantId,
          event: 'whatsapp_engine_failover',
          from: failedEngine,
          to: id,
          message: `Mesin ${failedEngine} gagal; WhatsApp berhasil berpindah ke ${id}.`
        });
        publish({ attempts: [...attempts] });
        return { ...result, attempts: [...attempts] };
      } catch (error) {
        attempts.push({ engine: id, ok: false, reason: String(error?.message || 'Koneksi gagal').slice(0, 240) });
        publish({ attempts: [...attempts], activeEngine: null, status: 'trying' });
      }
    }
    publish({ status: 'error', activeEngine: null, lastError: 'Tidak ada mesin cadangan yang berhasil tersambung.', attempts: [...attempts] });
    throw Object.assign(new Error('Tidak ada mesin cadangan yang berhasil tersambung.'), { attempts });
  }

  async function disconnect(reason = 'manual') {
    return serialize(async () => {
      ++generation;
      await stopActive(reason);
      publish({ status: 'idle', activeEngine: null, lastError: '' });
      return { ...state, attempts: [...state.attempts] };
    });
  }

  async function sendText(chatId, text) {
    if (!active || typeof active.adapter.sendText !== 'function') {
      throw new Error('WhatsApp belum terhubung melalui mesin aktif.');
    }
    return active.adapter.sendText(chatId, text);
  }

  return {
    register,
    connect,
    failover,
    disconnect,
    sendText,
    getStatus: () => ({ ...state, attempts: [...state.attempts] })
  };
}

export { ENGINE_ORDER };
