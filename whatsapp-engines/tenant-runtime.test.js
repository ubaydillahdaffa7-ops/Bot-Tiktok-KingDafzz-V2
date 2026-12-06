import test from 'node:test';
import assert from 'node:assert/strict';
import { createTenantWhatsAppRuntime } from './tenant-runtime.js';

test('tenant runtime requires a tenant context', () => {
  assert.throws(() => createTenantWhatsAppRuntime({ context: null }), /Konteks akun/);
});

test('tenant runtime starts once, forwards pairing options and exposes logout', async () => {
  const calls = [];
  let status = { status: 'idle', activeEngine: null };
  const runtime = createTenantWhatsAppRuntime({
    context: { userId: 'tenant-runtime' },
    createEngine: () => ({
      connect: async options => {
        calls.push(['connect', options]);
        status = { status: 'waiting-for-link', activeEngine: 'baileys' };
        return status;
      },
      disconnect: async reason => { calls.push(['disconnect', reason]); status = { status: 'idle' }; return status; },
      logout: async () => { calls.push(['logout']); status = { status: 'idle' }; return status; },
      sendText: async (chatId, message) => ({ chatId, message }),
      getStatus: () => status
    })
  });

  assert.equal((await runtime.ensureStarted()).status, 'waiting-for-link');
  assert.equal((await runtime.ensureStarted()).status, 'waiting-for-link');
  assert.equal(calls.filter(x => x[0] === 'connect').length, 1);
  await runtime.connect({ phoneNumber: '6281234567890' });
  assert.deepEqual(calls.at(-1), ['connect', { phoneNumber: '6281234567890' }]);
  assert.deepEqual(await runtime.sendText('chat', 'hello'), { chatId: 'chat', message: 'hello' });
  await runtime.logout();
  assert.deepEqual(calls.at(-1), ['logout']);
});
