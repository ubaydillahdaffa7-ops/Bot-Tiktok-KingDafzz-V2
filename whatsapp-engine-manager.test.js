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


test('pending QR link is kept active and connection loss advances to the next adapter', async () => {
  const calls = [];
  let notify;
  const manager = createWhatsAppEngineManager({
    tenantId: 'tenant-pending',
    loadSession: async (_tenant, key) => { calls.push('load:' + key); return null; },
    saveSession: async (_tenant, key) => { calls.push('save:' + key); },
    notifyOwner: async event => { notify = event; }
  });
  let emit;
  manager.register('baileys', {
    start: async options => {
      emit = options.onEngineEvent;
      return { connected: false, pending: true, status: 'waiting-for-link' };
    },
    stop: async () => { calls.push('stop:baileys'); }
  });
  manager.register('whatsapp-web.js', {
    start: async () => { calls.push('start:webjs'); return { connected: true }; },
    stop: async () => { calls.push('stop:webjs'); }
  });

  const first = await manager.connect();
  assert.equal(first.pending, true);
  assert.equal(manager.getStatus().status, 'waiting-for-link');
  emit({ type: 'disconnected', reason: 'test-disconnect' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(manager.getStatus().activeEngine, 'whatsapp-web.js');
  assert.equal(manager.getStatus().status, 'connected');
  assert.deepEqual(calls.slice(0, 4), [
    'load:whatsapp:baileys:auth',
    'stop:baileys',
    'load:whatsapp:whatsapp-web.js:auth',
    'start:webjs'
  ]);
  assert.equal(notify.from, 'baileys');
  assert.equal(notify.to, 'whatsapp-web.js');
});
