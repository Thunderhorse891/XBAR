/* global history, dispatchEvent, PopStateEvent */
import { expect, test } from '@playwright/test';
import { fulfillRelationalFixture } from './relationalFixture.js';
import {
  createEmptyWorkspaceState,
  createHorseRecord,
  WORKSPACE_SCHEMA_VERSION,
} from '../../src/store/xbarStoreHelpers.js';
import { blockWebfonts, readStoredAccessToken, sessionLink, stubGoTrueUser } from '../auth-smoke/support.js';

blockWebfonts();

test('loading the cloud copy settles autosave without rewriting the records just read', async ({ page }) => {
  const workspaceId = '7f1d0c44-0000-4000-8000-0000000000ab';
  const remote = structuredClone(createEmptyWorkspaceState());
  Object.assign(remote.workspaceProfile, {
    setupCompleteAt: '2026-09-10T12:00:00Z',
    ranchName: 'Cloud recovery ranch',
    businessName: 'Fixture',
  });
  const horse = (name) =>
    createHorseRecord(
      {
        name,
        barnName: name,
        owner: 'Owner',
        ownerEntity: 'Ranch',
        barn: 'Barn',
        pasture: 'North',
        sex: 'Mare',
        segment: 'Broodmare',
        status: 'Pasture',
      },
      remote.workspaceProfile,
    );
  remote.horses = [horse('Cloud horse')];
  const local = structuredClone(remote);
  local.horses = [horse('Separate device horse')];
  await page.addInitScript(
    ({ state, version }) => {
      if (!localStorage.getItem('manual-pull-fixture-seeded')) {
        localStorage.setItem('xbar-live-workspace', JSON.stringify({ state, version }));
        localStorage.setItem('manual-pull-fixture-seeded', 'true');
      }
    },
    { state: local, version: WORKSPACE_SCHEMA_VERSION },
  );
  const writes = [];
  let acceptNewEdits = false;
  let conflictReads = 0;
  await stubGoTrueUser(page);
  await page.route('**/rest/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const table = url.pathname.split('/').pop();
    if (request.method() !== 'GET') {
      const data = request.postDataJSON();
      writes.push({ table, method: request.method(), data });
      if (!acceptNewEdits)
        return route.fulfill({ status: 500, json: { message: 'No writes are expected from a cloud pull' } });
      const single = request.headers().accept?.includes('application/vnd.pgrst.object+json');
      return route.fulfill({ status: 200, json: single ? data : Array.isArray(data) ? data : [data] });
    }
    if (table === 'workspaces') return route.fulfill({ status: 200, json: { id: workspaceId } });
    if (table === 'workspace_subscription_profiles')
      return route.fulfill({
        status: 200,
        json: { tier: 'Enterprise', billing_state: 'Manual Billing', monthly_rate: 0, payload: {} },
      });
    if (table === 'workspace_profiles')
      return route.fulfill({
        status: 200,
        json: { payload: remote.workspaceProfile, updated_at: '2026-10-02T00:00:00Z' },
      });
    if (table === 'horses' && url.searchParams.has('horse_id')) {
      conflictReads++;
      return route.fulfill({
        status: 200,
        json:
          url.searchParams.get('horse_id') === `eq.${remote.horses[0].id}`
            ? { horse_id: remote.horses[0].id, payload: remote.horses[0], updated_at: '2026-10-02T00:00:00Z' }
            : null,
      });
    }
    if (table === 'ownership_records' && url.searchParams.has('ownership_record_id'))
      return route.fulfill({ status: 200, json: null });
    const slices = {
      horses: 'horses',
      documents: 'documents',
      intake_batches: 'intakeBatches',
      ownership_records: 'ownershipRecords',
      expense_receipts: 'expenseReceipts',
      ranch_assets: 'ranchAssets',
      sales_leads: 'salesLeads',
      shared_listings: 'sharedListings',
      workspace_memberships: 'workspaceMembers',
      workspace_invitations: 'workspaceInvitations',
    };
    return fulfillRelationalFixture(route, {
      status: 200,
      json: (remote[slices[table]] ?? []).map((payload) => ({ payload, updated_at: '2026-10-02T00:00:00Z' })),
    });
  });
  await page.goto(sessionLink('signin'));
  await expect.poll(() => readStoredAccessToken(page), { timeout: 15000 }).not.toBe('');
  await page.goto('/app/settings');
  await expect(
    page.getByText(
      'Local and cloud both contain different ranch work. Autosave is locked until you choose Push cloud or Pull cloud in Settings.',
      { exact: true },
    ),
  ).toBeVisible({ timeout: 20000 });
  await page.clock.install();
  expect(writes, 'the initial conflict must not write either copy').toEqual([]);
  await page.getByRole('button', { name: 'Pull cloud', exact: true }).click();
  await expect(page.getByText('Cloud workspace loaded', { exact: true })).toBeVisible();
  await page.clock.fastForward(5000);
  await expect(page.getByText('Autosave on', { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
  expect(conflictReads).toBe(0);
  await expect(page.getByText('Cloud save paused', { exact: true })).toHaveCount(0);

  acceptNewEdits = true;
  await page.evaluate(() => {
    history.pushState({}, '', '/app/horses?new=1');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.getByLabel('Registered name', { exact: true }).fill('New edit after cloud pull');
  await page.getByLabel('Barn name', { exact: true }).fill('New edit');
  await page.getByLabel('Legal owner', { exact: true }).fill('Owner');
  await page.getByLabel('Owner entity', { exact: true }).fill('Ranch');
  await page.getByLabel('Barn', { exact: true }).fill('Barn');
  await page.getByLabel('Pasture', { exact: true }).fill('North');
  await page.getByRole('button', { name: 'Create horse record', exact: true }).click();
  await page.clock.fastForward(5000);
  await expect.poll(() => writes.filter((write) => write.table === 'horses').length).toBe(1);
  const horseWrite = writes.find((write) => write.table === 'horses').data;
  expect(horseWrite.payload.name).toBe('NEW EDIT AFTER CLOUD PULL');
  expect(horseWrite.horse_id).not.toBe(remote.horses[0].id);
  expect(writes.some((write) => write.table === 'workspaces' || write.table === 'workspace_memberships')).toBe(false);
});
