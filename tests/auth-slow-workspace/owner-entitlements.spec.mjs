import { fulfillRelationalFixture } from './relationalFixture.js';
/* global indexedDB, history, dispatchEvent, PopStateEvent */
import { expect, test } from '@playwright/test';
// Playwright resolves the app's Vite aliases. Keep this browser-only fixture
// outside the separate NodeNext unit-test compilation.
import {
  createEmptyWorkspaceState,
  createHorseRecord,
  WORKSPACE_SCHEMA_VERSION,
} from '../../src/store/xbarStoreHelpers.js';
import { blockWebfonts, sessionLink, stubGoTrueUser } from '../auth-smoke/support.js';

blockWebfonts();

const workspaceId = '7f1d0c44-0000-4000-8000-0000000000ee';
function ranch() {
  const state = structuredClone(createEmptyWorkspaceState());
  Object.assign(state.workspaceProfile, {
    setupCompleteAt: '2026-09-10T12:00:00Z',
    ranchName: 'Owner entitlement ranch',
    businessName: 'Fixture',
    defaultOwnerName: 'Owner',
    defaultOwnerEntity: 'Ranch',
    defaultBarn: 'Main barn',
    defaultPasture: 'North pasture',
  });
  state.horses = Array.from({ length: 5 }, (_, i) =>
    createHorseRecord(
      {
        name: `Preserved horse ${i + 1}`,
        barnName: `Horse ${i + 1}`,
        owner: 'Owner',
        ownerEntity: 'Ranch',
        barn: 'Main barn',
        pasture: 'North pasture',
        sex: 'Mare',
        segment: 'Broodmare',
        status: 'Pasture',
      },
      state.workspaceProfile,
    ),
  );
  return state;
}

async function readRanch(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('xbar-workspace', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const read = db.transaction('persist', 'readonly').objectStore('persist').get('xbar-live-workspace');
        read.onsuccess = () => resolve(JSON.parse(read.result ?? '{}').state ?? {});
        read.onerror = () => reject(read.error);
      });
    } finally {
      db.close();
    }
  });
}

for (const scenario of ['relational', 'conflict', 'missing-snapshot', 'settled-outage']) {
  const conflict = scenario === 'conflict' || scenario === 'missing-snapshot';
  const missingSnapshot = scenario === 'missing-snapshot';
  const settledOutage = scenario === 'settled-outage';
  const description = conflict
    ? `canonical owner grant preserves unverified local work and recovery access ${missingSnapshot ? 'with no cloud snapshot' : 'during failed ranch reads'}`
    : `canonical owner grant restores reports and sixth-horse entry ${settledOutage ? 'through a later outage after reconciliation' : 'from complete relational records'}`;
  test(description, async ({ page }) => {
    const remote = ranch();
    const local = structuredClone(remote);
    if (conflict) {
      local.horses[0].notes.push({
        id: 'local-only-note',
        body: 'Keep this unsynced note',
        title: 'Unsynced owner note',
        createdAt: '2026-10-01T00:00:00Z',
        tone: 'info',
        author: 'Owner',
      });
      // Seed at the same schema version to exercise the actual current store.
      await page.addInitScript(
        ({ state, version }) => {
          if (!localStorage.getItem('owner-entitlement-fixture-seeded')) {
            localStorage.setItem('xbar-live-workspace', JSON.stringify({ state, version }));
            localStorage.setItem('owner-entitlement-fixture-seeded', 'true');
          }
        },
        { state: local, version: WORKSPACE_SCHEMA_VERSION },
      );
    }
    let cloudWrites = 0;
    let cloudWriteAcknowledgments = 0;
    let recordOutage = conflict;
    let unavailableRecordReads = 0;
    let snapshotReads = 0;
    await stubGoTrueUser(page);
    await page.route('**/rest/v1/**', async (route) => {
      const request = route.request();
      const table = new URL(request.url()).pathname.split('/').pop();
      if (request.method() !== 'GET') {
        cloudWrites += 1;
        if (recordOutage) return route.fulfill({ status: 503, json: { message: 'Record writes unavailable' } });
        cloudWriteAcknowledgments += 1;
        return route.fulfill({ status: 200, json: [] });
      }
      if (table === 'workspaces') return route.fulfill({ status: 200, json: { id: workspaceId } });
      if (table === 'workspace_subscription_profiles')
        return route.fulfill({
          status: 200,
          json: { tier: 'Enterprise', billing_state: 'Manual Billing', monthly_rate: 0, payload: {} },
        });
      if (table === 'workspace_snapshots') {
        snapshotReads += 1;
        return route.fulfill({
          status: 200,
          json: {
            payload: missingSnapshot ? null : { app: 'XBAR', version: WORKSPACE_SCHEMA_VERSION, workspace: remote },
            updated_at: '2026-10-02T00:00:00Z',
          },
        });
      }
      // Failed record reads retain local work without installing a stale snapshot;
      // the subscription remains an independently authoritative read.
      if (recordOutage) {
        unavailableRecordReads += 1;
        return route.fulfill({ status: 503, json: { message: 'Relational fixture unavailable' } });
      }
      if (table === 'workspace_profiles')
        return route.fulfill({
          status: 200,
          json: { payload: remote.workspaceProfile, updated_at: '2026-10-02T00:00:00Z' },
        });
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
    await expect(page.getByText(/This page needs a current password-reset link/)).toBeVisible();
    await page.evaluate(() => {
      history.pushState({}, '', '/app/reports');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect.poll(async () => (await readRanch(page)).subscription?.tier).toBe('Enterprise');
    const saved = await readRanch(page);
    expect(saved.horses).toEqual(conflict ? local.horses : remote.horses);
    expect(saved.subscription.monthlyRate).toBe(0);
    expect(snapshotReads, 'unavailable relational data cannot be replaced by a recovery snapshot').toBe(0);
    if (conflict) {
      // A canonical plan grant is not evidence that the unbound device records
      // belong to this ranch. Failed reads must preserve them for explicit
      // recovery instead of exposing reports or permitting a sixth record.
      await expect(page.getByRole('heading', { name: 'Connect your ranch before adding records' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Download PDF report' })).toHaveCount(0);
      await page.goto('/app/horses?new=1');
      await expect(page.getByRole('heading', { name: 'Connect your ranch before adding records' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Create horse record', exact: true })).toHaveCount(0);
      await page.getByRole('link', { name: 'Open Settings', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Export backup', exact: true })).toBeVisible();
      await page.waitForTimeout(2000); // beyond autosave debounce
      const retained = await readRanch(page);
      expect(retained.horses, 'all five horses and the unsynced note remain unchanged').toEqual(local.horses);
      expect(retained.subscription.tier).toBe('Enterprise');
      expect(retained.subscription.monthlyRate).toBe(0);
      expect(cloudWrites, 'unverified local work must never be automatically pushed').toBe(0);
      expect(snapshotReads, 'failed record reads cannot install a stale recovery snapshot').toBe(0);
      return;
    }
    await expect(page.getByRole('button', { name: 'Download PDF report' })).toBeVisible({ timeout: 20_000 });
    if (settledOutage) {
      recordOutage = true;
      // Exercise the real background refresh after a verified reconciliation;
      // merely setting the route flag would not prove the outage occurred.
      await page.evaluate(() => dispatchEvent(new Event('focus')));
      await expect.poll(() => unavailableRecordReads).toBeGreaterThan(0);
      await expect(page.getByText('Teammate updates unavailable', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Download PDF report' })).toBeVisible();
    }
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export spreadsheet' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.csv$/);
    if (settledOutage) {
      // Keep the settled device session: this is an outage after verified
      // reconciliation, not another first load with unknown record ownership.
      await page.evaluate(() => {
        history.pushState({}, '', '/app/horses?new=1');
        dispatchEvent(new PopStateEvent('popstate'));
      });
    } else {
      // Retain the existing complete-relational case's fresh-page coverage.
      await page.goto('/app/horses?new=1');
    }
    await expect(page.getByRole('heading', { name: 'Add a horse', exact: true })).toBeVisible();
    await expect(page.getByLabel('Registered name', { exact: true })).toBeEnabled();
    await page.getByLabel('Registered name', { exact: true }).fill('Sixth preserved horse');
    await page.getByLabel('Barn name', { exact: true }).fill('Sixth');
    await expect(page.getByRole('button', { name: 'Create horse record', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Create horse record', exact: true }).click();
    await expect.poll(async () => (await readRanch(page)).horses?.length).toBe(6);
    await expect.poll(async () => (await readRanch(page)).subscription?.tier).toBe('Enterprise');
    if (settledOutage) {
      await page.waitForTimeout(2000); // beyond autosave debounce
      expect(cloudWriteAcknowledgments, 'an unavailable service never acknowledges the local edit').toBe(0);
      const retained = (await readRanch(page)).horses;
      for (const original of remote.horses) {
        expect(
          retained.find((horse) => horse.id === original.id),
          'each original horse remains unchanged',
        ).toEqual(original);
      }
    }
  });
}
