import test from 'node:test';
import assert from 'node:assert/strict';
import { createWhatsAppEngineManager } from './whatsapp-engine-manager.js';

test('failover stops the active engine before starting the next engine', async () => {
  const events = [];
  const sessions = new Map();
  const notices = [];
  const manager = createWhatsAppEngineManager({
    tenantId: 'tenant-test',
    loadSession: async (_tenant, key) => sessions.get(key) || null,
    saveSession: async (_tenant, key, value) => sessions.set(key, value),
    notifyOwner: async event => notices.push(event)
  });

  manager.register('baileys', {
    start: async ({ saveSession }) => {
      events.push('baileys:start');
      await saveSession({ marker: 'baileys-session' });
      return { connected: true };
    },
    stop: async () => { events.push('baileys:stop'); },
    sendText: async () => true
  });
  manager.register('whatsapp-web.js', {
    start: async ({ saveSession }) => {
      events.push('webjs:start');
      await saveSession({ marker: 'webjs-session' });
      return { connected: true };
    },
    stop: async () => { events.push('webjs:stop'); }
  });

  await manager.connect();
  await manager.failover('test-disconnect');

  assert.deepEqual(events, ['baileys:start', 'baileys:stop', 'webjs:start']);
  assert.equal(manager.getStatus().activeEngine, 'whatsapp-web.js');
  assert.deepEqual(sessions.get('whatsapp:baileys:auth'), { marker: 'baileys-session' });
  assert.deepEqual(sessions.get('whatsapp:whatsapp-web.js:auth'), { marker: 'webjs-session' });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].from, 'baileys');
  assert.equal(notices[0].to, 'whatsapp-web.js');
});

test('failed engines are stopped and the next engine is attempted serially', async () => {
  const events = [];
  const manager = createWhatsAppEngineManager({
    tenantId: 'tenant-test',
    loadSession: async () => null,
    saveSession: async () => {}
  });
  manager.register('baileys', {
    start: async () => { events.push('baileys:start'); throw new Error('offline'); },
    stop: async () => { events.push('baileys:stop'); }
  });
  manager.register('whatsapp-web.js', {
    start: async () => { events.push('webjs:start'); return { connected: true }; },
    stop: async () => { events.push('webjs:stop'); }
  });

  await manager.connect();
  assert.deepEqual(events, ['baileys:start', 'baileys:stop', 'webjs:start']);
  assert.equal(manager.getStatus().activeEngine, 'whatsapp-web.js');
});
