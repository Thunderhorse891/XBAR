import { expect, test } from '@playwright/test';
import { blockWebfonts, refreshedSession, stubGoTrueUser } from '../auth-smoke/support.js';
import { fulfillRelationalFixture } from './relationalFixture.js';

blockWebfonts();

test('a failed first profile read keeps the Settings link and retries without onboarding or writes', async ({
  page,
}, testInfo) => {
  const workspaceId = '7f1d0c44-0000-4000-8000-0000000000ab';
  const updatedAt = '2026-09-10T12:00:00Z';
  let outage = true;
  let failures = 0;
  let writes = 0;
  const visits: string[] = [];
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) visits.push(new URL(frame.url()).pathname);
  });
  await page.goto('/');
  await page.evaluate(
    (session) => localStorage.setItem('sb-127-auth-token', JSON.stringify(session)),
    refreshedSession(),
  );
  await stubGoTrueUser(page);
  await page.route('**/rest/v1/**', (route) => {
    const req = route.request();
    if (req.method() !== 'GET') {
      writes += 1;
      return route.fulfill({ status: 503, json: { message: 'No writes' } });
    }
    const table = new URL(req.url()).pathname.split('/').pop();
    if (table === 'workspaces') return fulfillRelationalFixture(route, { json: { id: workspaceId } });
    if (table === 'workspace_profiles' && outage) {
      failures += 1;
      return route.fulfill({ status: 503, json: { message: 'Temporary profile outage' } });
    }
    return fulfillRelationalFixture(route, {
      json:
        table === 'workspace_profiles'
          ? {
              payload: { setupCompleteAt: updatedAt, ranchName: 'Recovered Ranch', businessName: 'Fixture' },
              updated_at: updatedAt,
            }
          : table === 'workspace_subscription_profiles'
            ? { payload: {}, updated_at: updatedAt }
            : [],
    });
  });
  await page.goto('/app/settings?section=workspace');
  await expect.poll(() => failures, { timeout: 12_000 }).toBeGreaterThan(0);
  const retry = page.getByRole('button', { name: 'Retry ranch connection' });
  await expect(retry).toBeVisible({ timeout: 20_000 });
  expect(visits).not.toContain('/app/setup');
  expect(writes).toEqual(0);
  await page.screenshot({ path: testInfo.outputPath('ranch-retry.png'), animations: 'disabled' });
  outage = false;
  await retry.click();
  await expect(page.getByLabel('Ranch name', { exact: true })).toHaveValue('Recovered Ranch', { timeout: 15_000 });
  await page.screenshot({ path: testInfo.outputPath('ranch-recovered.png'), animations: 'disabled' });
  await expect(page).toHaveURL(/\/app\/settings\?section=workspace$/);
  expect(visits).not.toContain('/app/setup');
  expect(writes).toEqual(0);
});
