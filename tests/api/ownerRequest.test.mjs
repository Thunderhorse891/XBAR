import test from 'node:test';
import assert from 'node:assert/strict';
import { OwnerRequestError, ownerRequest } from '../../src/lib/ownerDashboard.ts';

test('every HTTP authorization refusal remains a denial before its response body is read', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const status of [401, 403]) {
      let bodyRead = false;
      globalThis.fetch = async () => ({
        status,
        ok: false,
        json() {
          bodyRead = true;
          throw new SyntaxError('HTML, empty, or truncated provider body');
        },
      });
      await assert.rejects(
        ownerRequest('owner-accounts', 'synthetic-token', new AbortController().signal),
        (error) => error instanceof OwnerRequestError && error.status === status,
      );
      assert.equal(bodyRead, false, 'a denial must not wait for or depend on its body');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('successful owner responses and ordinary service failures keep their separate contracts', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const payload = { ok: true, accounts: [] };
    globalThis.fetch = async () => ({ status: 200, ok: true, json: async () => payload });
    assert.deepEqual(await ownerRequest('owner-accounts', 'synthetic-token', new AbortController().signal), payload);
    globalThis.fetch = async () => ({
      status: 503,
      ok: false,
      json: async () => ({ ok: false, message: 'private diagnostic' }),
    });
    await assert.rejects(
      ownerRequest('owner-accounts', 'synthetic-token', new AbortController().signal),
      (error) =>
        error instanceof OwnerRequestError && error.status === 503 && !error.message.includes('private diagnostic'),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
