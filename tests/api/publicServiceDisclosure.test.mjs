import test from 'node:test';
import assert from 'node:assert/strict';
import health from '../../api/health.js';
import { sendEmail } from '../../api/_lib/email.js';

const internal = /RESEND|SENDGRID|SMTP|STRIPE_|SUPABASE_|sk_live_|private-provider-detail/i;

function publicHealth(values) {
  const saved = { ...process.env };
  let body;
  try {
    for (const name of Object.keys(process.env))
      if (
        /^(RESEND|SENDGRID|GMAIL|SMTP|EMAIL_|STRIPE|SUPABASE|VITE_SUPABASE|VITE_STRIPE|MANAGED_BILLING|VITE_MANAGED)/.test(
          name,
        )
      )
        delete process.env[name];
    Object.assign(process.env, values);
    health(
      { method: 'GET' },
      {
        setHeader() {},
        end(value) {
          body = JSON.parse(value);
        },
      },
    );
    return body;
  } finally {
    process.env = saved;
  }
}

const configured = {
  SUPABASE_URL: 'https://synthetic.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
  STRIPE_SECRET_KEY: 'sk_live_synthetic',
  STRIPE_WEBHOOK_SECRET: 'whsec_synthetic',
  MANAGED_BILLING_ENABLED: 'true',
  VITE_MANAGED_BILLING_ENABLED: 'true',
  STRIPE_NEW_PRICE_ID_PROFESSIONAL_MONTHLY: 'price_new_pro',
  STRIPE_NEW_PRICE_ID_RANCH_OPS_MONTHLY: 'price_new_ranch',
  RESEND_API_KEY: 'synthetic-key',
  EMAIL_FROM_ADDRESS: 'records@example.invalid',
};

test('configuration is unverified service state, never checkout proof', () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw Error('No provider I/O from health');
  };
  try {
    const body = publicHealth(configured);
    assert.equal(body.status, 'unverified');
    assert.equal(body.ok, false);
    assert.equal(body.healthy, false);
    assert.equal(body.alive, true);
    assert.equal(body.checks.billingConfigured, true);
    assert.equal(body.checks.billingReady, false);
    assert.equal(body.checks.checkoutVerified, false);
    assert.equal(body.checks.servicesVerified, false);
    for (const part of [body.database, body.email, body.stripe]) {
      assert.equal(part.configured, true);
      assert.equal(part.verified, false);
      assert.equal(part.healthy, false);
    }
    assert.deepEqual(Object.keys(body.subsystems).sort(), ['email', 'remindersCron']);
    assert.doesNotMatch(JSON.stringify(body), internal);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('missing application email is degraded even when billing is configured', () => {
  const { RESEND_API_KEY, EMAIL_FROM_ADDRESS, ...withoutEmail } = configured;
  void RESEND_API_KEY;
  void EMAIL_FROM_ADDRESS;
  const body = publicHealth(withoutEmail);
  assert.equal(body.status, 'degraded');
  assert.equal(body.subsystems.email, false);
  assert.equal(body.email.status, 'unconfigured');
  assert.equal(body.checks.billingConfigured, true);
  assert.equal(body.checks.billingReady, false);
  assert.doesNotMatch(JSON.stringify(body), internal);
});

test('public health suppresses internal diagnostic labels for every refused configuration', () => {
  for (const values of [
    {},
    { STRIPE_SECRET_KEY: 'sk_live_private-provider-detail' },
    {
      ...configured,
      STRIPE_NEW_PRICE_ID_RANCH_OPS_MONTHLY: 'price_new_pro',
    },
    { RESEND_API_KEY: 'synthetic-key' },
  ]) {
    const body = publicHealth(values);
    assert.equal(body.ok, false);
    assert.equal(body.status, 'degraded');
    assert.equal(body.checks.billingReady, false);
    assert.deepEqual(body.reasons, ['service_unavailable']);
    assert.doesNotMatch(JSON.stringify(body), internal);
    assert.match(body.warnings.join(' '), /have not been verified/);
  }
});

test('email rejection and transport exceptions expose stable public copy and retain retry semantics', async () => {
  const saved = { ...process.env },
    originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const logs = [];
  console.warn = (...args) => logs.push(args);
  try {
    process.env.RESEND_API_KEY = 'synthetic-key';
    for (const status of [400, 429, 500]) {
      globalThis.fetch = async () => new Response('RESEND_API_KEY private-provider-detail sk_live_private', { status });
      const result = await sendEmail({ to: 'synthetic@example.invalid', subject: 'Synthetic', text: 'Synthetic' });
      assert.equal(result.ok, false);
      assert.doesNotMatch(JSON.stringify(result), internal);
      assert.equal(result.message, 'Email service is currently unavailable. Please contact support.');
      if (status === 429) assert.equal(result.retryable, true);
      if (status === 400) assert.equal(result.rejected, true);
    }
    globalThis.fetch = async () => {
      throw new Error('SMTP private-provider-detail');
    };
    const result = await sendEmail({ to: 'synthetic@example.invalid', subject: 'Synthetic', text: 'Synthetic' });
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), internal);
    assert.doesNotMatch(JSON.stringify(logs), /RESEND_API_KEY|private-provider-detail|sk_live_private/);
  } finally {
    process.env = saved;
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});
