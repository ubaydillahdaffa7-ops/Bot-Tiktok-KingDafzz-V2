import { getTenantContext } from '../tenant-store.js';
import { createTenantBaileysEngine } from './baileys-engine.js';

const runtimes = new Map();

export function createTenantWhatsAppRuntime({ context = getTenantContext(), createEngine = createTenantBaileysEngine } = {}) {
  if (!context?.userId) throw new Error('Konteks akun diperlukan untuk runtime WhatsApp.');
  const engine = createEngine({ context });

  return {
    connect: options => engine.connect(options || {}),
    ensureStarted: async () => {
      const current = engine.getStatus();
      if (current.status !== 'idle') return current;
      return engine.connect({});
    },
    disconnect: reason => engine.disconnect(reason || 'manual'),
    logout: () => engine.logout(),
    sendText: (chatId, message) => engine.sendText(chatId, message),
    getStatus: () => engine.getStatus()
  };
}

export function getTenantWhatsAppRuntime() {
  const context = getTenantContext();
  if (!context?.userId) throw new Error('Konteks akun diperlukan untuk runtime WhatsApp.');
  const key = String(context.userId);
  let runtime = runtimes.get(key);
  if (!runtime) {
    runtime = createTenantWhatsAppRuntime({ context });
    runtimes.set(key, runtime);
  }
  return runtime;
}
