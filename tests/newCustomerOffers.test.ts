import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { freeEntryPath, newCustomerOffers, paidOffers, subscriptionDisplayName } from '../src/lib/newCustomerOffers.js';

test('new sales have exactly the three approved USD monthly offers, expressed in cents', () => {
  assert.deepEqual(
    newCustomerOffers.map(({ name, monthlyAmountCents }) => [name, monthlyAmountCents]),
    [
      ['Free', 0],
      ['Professional', 1999],
      ['Ranch Ops', 2999],
    ],
  );
  for (const offer of newCustomerOffers) {
    assert.equal(offer.currency, 'USD');
    assert.equal(offer.interval, 'month');
    assert.ok(Number.isSafeInteger(offer.monthlyAmountCents));
  }
  assert.deepEqual(
    paidOffers.map(({ tier }) => tier),
    ['Professional', 'Ranch Ops'],
  );
});

test('Free is navigation into setup or the existing workspace, never a trial or payment', () => {
  assert.equal(newCustomerOffers[0].requiresCheckout, false);
  assert.equal(freeEntryPath(false), '/setup');
  assert.equal(freeEntryPath(true), '/');
  const source = readFileSync('src/routes/Subscriptions.tsx', 'utf8');
  assert.ok(source.includes('onClick={continueWithoutPayment}'));
  assert.match(source, /const continueWithoutPayment = \(\) => navigate\(freeEntryPath\(workspaceReady\)\);/);
  assert.doesNotMatch(source, /requestTrialStart|startTrialSubscription|Start 14-day/);
  assert.doesNotMatch(source, /Annual <small>|setBillingPeriod|annualAvailable/);
});

test('Free display does not rename a legacy paid Starter subscription', () => {
  assert.equal(subscriptionDisplayName({ tier: 'Starter', monthlyRate: 0 }), 'Free');
  assert.equal(subscriptionDisplayName({ tier: 'Starter', monthlyRate: 12 }), 'Starter');
  assert.equal(subscriptionDisplayName({ tier: 'Enterprise', monthlyRate: 199 }), 'Enterprise');
});
