import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const sql = await readFile('supabase/migrations/20261129163847_atomic_subscription_event_claim.sql', 'utf8');
const body = sql.split('as $$')[1].split('$$;')[0];
test('reconciled function matches read-only production body, with existing service-only signature', () => {
  assert.equal(createHash('md5').update(body).digest('hex'), '5946e67ef310b37162728323127036f9');
  assert.match(sql, /security definer/);
  assert.match(sql, /set search_path = public/);
  assert.doesNotMatch(sql.replace(/--[^\n]*/g, ''), /grant |create table|create policy/i);
});
test('transaction-scoped duplicate claim precedes every entitlement mutation under workspace lock', () => {
  const lock = body.indexOf('perform pg_advisory_xact_lock');
  const claim = body.indexOf('insert into public.workspace_subscription_events');
  const duplicate = body.indexOf('if not found then return false; end if;');
  const profile = body.indexOf('insert into public.workspace_subscription_profiles');
  const customer = body.indexOf('insert into public.workspace_billing_customers');
  assert.ok(lock >= 0 && lock < claim && claim < duplicate && duplicate < profile && profile < customer);
  assert.match(body, /on conflict \(stripe_event_id\) do nothing;/);
  assert.doesNotMatch(body, /exception when|commit;|rollback;/i);
});
test('distinct same-second events remain admissible and trial/checkout-lock preservation is unchanged', () => {
  assert.match(body, /p_event_created_at < last_applied then/);
  assert.doesNotMatch(body, /p_event_created_at <= last_applied/);
  assert.match(body, /and p_from_sibling/);
  assert.match(body, /workspace_subscription_profiles.payload -> 'trial'/);
  const assignments = body.split('on conflict (workspace_id) do update').at(-1);
  assert.doesNotMatch(assignments, /checkout_lock_at\s*=|checkout_lock_token\s*=/);
});
