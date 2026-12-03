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

test('billing-only warnings do not report an email delivery problem', () => {
  const email = { RESEND_API_KEY: 'synthetic-key', EMAIL_FROM_ADDRESS: 'records@example.invalid' };
  const links = publicHealth({ ...email, VITE_STRIPE_PAYMENT_LINK_STARTER: 'https://buy.stripe.com/test_synthetic' });
  assert.equal(links.checks.manualPlanConfirmationRequired, true);
  assert.doesNotMatch(links.warnings.join(' '), /email/i);
  assert.equal(links.checks.emailDeliveryVerificationRequired, false);
  const monthly = publicHealth({
    ...email,
    SUPABASE_URL: 'https://example.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
    STRIPE_SECRET_KEY: 'sk_live_synthetic',
    STRIPE_WEBHOOK_SECRET: 'whsec_synthetic',
    MANAGED_BILLING_ENABLED: 'true',
    VITE_MANAGED_BILLING_ENABLED: 'true',
    ...Object.fromEntries(
      ['STARTER', 'PROFESSIONAL', 'RANCH_OPS', 'ENTERPRISE'].map((tier) => [
        `STRIPE_PRICE_ID_${tier}`,
        `price_${tier}`,
      ]),
    ),
  });
  assert.equal(monthly.ok, true);
  assert.match(monthly.warnings.join(' '), /Annual billing is currently unavailable/);
  assert.doesNotMatch(monthly.warnings.join(' '), /email/i);
  assert.equal(monthly.checks.annualBillingUnavailable, true);
  assert.equal(monthly.checks.emailDeliveryVerificationRequired, false);
});

test('email-specific readiness warnings remain explicit without exposing configuration', () => {
  for (const values of [
    { RESEND_API_KEY: 'synthetic-key' },
    { GMAIL_SMTP_ENABLED: 'true', GMAIL_SMTP_USER: 'synthetic@gmail.com', GMAIL_SMTP_APP_PASSWORD: 'abcdefghijklmnop' },
  ]) {
    const body = publicHealth(values);
    assert.equal(body.subsystems.email, true);
    assert.equal(body.checks.emailDeliveryVerificationRequired, true);
    assert.match(body.warnings.join(' '), /Email delivery needs verification/);
    assert.doesNotMatch(JSON.stringify(body), internal);
  }
});

test('public health response never includes configuration diagnostics', async () => {
  const saved = { ...process.env };
  try {
    for (const name of Object.keys(process.env))
      if (/^(RESEND|SENDGRID|GMAIL|SMTP|STRIPE|SUPABASE|VITE_STRIPE|MANAGED_BILLING|VITE_MANAGED)/.test(name))
        delete process.env[name];
    let body;
    health(
      { method: 'GET' },
      {
        setHeader() {},
        end(value) {
          body = JSON.parse(value);
        },
      },
    );
    assert.equal(body.subsystems.email, false);
    assert.doesNotMatch(JSON.stringify(body), internal);
    assert.match(body.warnings.join(' '), /Email service is currently unavailable\. Please contact support\./);
    process.env.VITE_STRIPE_PAYMENT_LINK_STARTER = 'https://buy.stripe.com/test_synthetic';
    health(
      { method: 'GET' },
      {
        setHeader() {},
        end(value) {
          body = JSON.parse(value);
        },
      },
    );
    assert.equal(body.checks.manualPlanConfirmationRequired, true);
    assert.match(body.warnings.join(' '), /manual plan confirmation/);
    assert.doesNotMatch(JSON.stringify(body), internal);
  } finally {
    process.env = saved;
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
