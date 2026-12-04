import test from 'node:test';
import assert from 'node:assert/strict';
import { getTenantContext, runWithTenantContext } from '../tenant-store.js';

test('tenant async contexts remain isolated across concurrent work', async () => {
  const first = { userId: 'user-a', db: { settings: { label: 'A' } } };
  const second = { userId: 'user-b', db: { settings: { label: 'B' } } };

  const results = await Promise.all([
    runWithTenantContext(first, async () => {
      await new Promise(resolve => setTimeout(resolve, 15));
      return [getTenantContext().userId, getTenantContext().db.settings.label];
    }),
    runWithTenantContext(second, async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      return [getTenantContext().userId, getTenantContext().db.settings.label];
    })
  ]);

  assert.deepEqual(results, [['user-a', 'A'], ['user-b', 'B']]);
  assert.equal(getTenantContext(), null);
});
