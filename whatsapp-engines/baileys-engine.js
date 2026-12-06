import { DATA_DIR } from '../store.js';
import { getTenantContext, getPlatformSession, savePlatformSession, deletePlatformSession } from '../tenant-store.js';
import { createWhatsAppEngineManager } from '../whatsapp-engine-manager.js';
import { createBaileysAdapter } from './baileys-adapter.js';
import { createBaileysHandlerBridge } from './baileys-handler-bridge.js';

/**
 * Testable per-tenant composition of manager + Baileys adapter + existing bot
 * handlers. It is intentionally not imported by connectors.js yet.
 */
export function createTenantBaileysEngine({
  context = getTenantContext(),
  dataDir = DATA_DIR,
  loadDependencies,
  notifyOwner,
  onStateChange,
  onError,
  handleExternalMessageFn,
  handleGroupMessageFn,
  groupMemberNoticeFn,
  loadSession,
  saveSession,
  deleteSession
} = {}) {
  if (!context?.userId) throw new Error('Konteks akun diperlukan untuk mesin WhatsApp tenant.');
  const tenantId = String(context.userId);

  const manager = createWhatsAppEngineManager({
    tenantId,
    loadSession: loadSession || (async (_tenant, key) => {
      const stored = await getPlatformSession(context, 'whatsapp', key);
      return stored?.payload ?? null;
    }),
    saveSession: saveSession || ((_tenant, key, payload) => savePlatformSession(
      context, 'whatsapp', key, payload, { engine: 'baileys', updatedAt: new Date().toISOString() }
    )),
    deleteSession: deleteSession || ((_tenant, key) => deletePlatformSession(context, 'whatsapp', key)),
    notifyOwner,
    onStateChange
  });

  const bridge = createBaileysHandlerBridge({
    sendText: (chatId, message) => manager.sendText(chatId, message),
    onError,
    handleExternalMessageFn,
    handleGroupMessageFn,
    groupMemberNoticeFn
  });

  const adapter = createBaileysAdapter({
    dataDir,
    loadDependencies,
    onMessages: bridge.onMessages,
    onGroupParticipantsUpdate: bridge.onGroupParticipantsUpdate,
    onStateChange
  });
  manager.register('baileys', adapter);

  return {
    connect: options => manager.connect(options),
    disconnect: reason => manager.disconnect(reason),
    logout: async () => {
      await manager.disconnect('logout');
      await adapter.clearSession();
      await deletePlatformSession(context, 'whatsapp', 'whatsapp:baileys:auth');
      return { ...manager.getStatus(), adapter: adapter.getStatus() };
    },
    sendText: (chatId, message) => manager.sendText(chatId, message),
    getStatus: () => ({ ...manager.getStatus(), adapter: adapter.getStatus() })
  };
}
