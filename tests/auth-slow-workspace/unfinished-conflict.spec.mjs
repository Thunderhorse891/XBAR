import { expect, test } from '@playwright/test';
import { createEmptyWorkspaceState, WORKSPACE_SCHEMA_VERSION } from '../../src/store/xbarStoreHelpers.js';
import { blockWebfonts, refreshedSession, stubGoTrueUser, USER_ID, RECOVERY_EMAIL } from '../auth-smoke/support.js';
import { fulfillRelationalFixture } from './relationalFixture.js';

blockWebfonts();

for (const mode of ['empty', 'draft', 'other-ranch']) {
  const draft = mode !== 'empty';
  const other = mode === 'other-ranch';
  const id = '7f1d0c44-0000-4000-8000-0000000000ab';
  test(
    other
      ? 'another ranch cannot see or push an unfinished draft'
      : draft
        ? 'a device draft keeps conflict resolution available without automatic writes'
        : 'a returning empty device does not count the server membership as a local edit',
    async ({ page }, testInfo) => {
      const local = structuredClone(createEmptyWorkspaceState());
      if (draft) Object.assign(local.workspaceProfile, { ranchName: 'Device draft', setupCompleteAt: '' });
      await page.goto('/');
      await page.evaluate(
        ({ state, version, session, id }) => {
          localStorage.setItem('xbar-records-owner', id);
          localStorage.setItem('xbar-live-workspace', JSON.stringify({ state, version }));
          localStorage.setItem('sb-127-auth-token', JSON.stringify(session));
        },
        {
          id: other ? '7f1d0c44-0000-4000-8000-0000000000dd' : id,
          state: local,
          version: WORKSPACE_SCHEMA_VERSION,
          session: refreshedSession(),
        },
      );
      const updatedAt = '2026-09-10T12:00:00Z';
      let writes = 0;
      await stubGoTrueUser(page);
      await page.route('**/rest/v1/**', (route) => {
        const request = route.request();
        if (request.method() !== 'GET') {
          writes++;
          return route.fulfill({ status: 503, json: { message: 'No writes' } });
        }
        const table = new URL(request.url()).pathname.split('/').pop();
        return fulfillRelationalFixture(route, {
          json:
            table === 'workspaces'
              ? { id }
              : table === 'workspace_memberships'
                ? [
                    {
                      workspace_id: id,
                      user_id: USER_ID,
                      role: 'Admin',
                      status: 'active',
                      email: RECOVERY_EMAIL,
                      payload: {
                        id: 'member',
                        email: RECOVERY_EMAIL,
                        role: 'Admin',
                        status: 'Active',
                        joinedAt: updatedAt,
                      },
                    },
                  ]
                : table === 'workspace_profiles'
                  ? { payload: { setupCompleteAt: updatedAt, ranchName: 'Cloud Ranch' }, updated_at: updatedAt }
                  : table === 'workspace_subscription_profiles'
                    ? { payload: {}, updated_at: updatedAt }
                    : [],
        });
      });
      await page.goto('/app/settings?section=workspace');
      const ranch = page.getByLabel('Ranch name', { exact: true });
      if (other) {
        await expect(page.getByRole('heading', { name: 'Check the ranch account' })).toBeVisible({ timeout: 10000 });
        await expect(ranch).toHaveCount(0);
        await expect(page.getByText('Device draft')).toHaveCount(0);
        await expect(page.getByRole('button', { name: /Push cloud|Pull cloud/ })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Sign out' }).first()).toBeVisible();
        expect(writes).toBe(0);
        return;
      }
      if (draft) {
        await expect(page.getByText(/Local and cloud both contain different ranch work/)).toBeVisible({
          timeout: 10000,
        });
        await expect(ranch).toHaveValue('Device draft');
        await expect(page.getByRole('button', { name: 'Retry ranch connection' })).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath('conflict-review.png'), animations: 'disabled' });
        expect(writes).toBe(0);
        await page.getByRole('button', { name: 'Pull cloud', exact: true }).click();
        await expect(page.getByText('Cloud workspace loaded', { exact: true })).toBeVisible();
      }
      await expect(ranch).toHaveValue('Cloud Ranch', { timeout: 10000 });
      await expect(page).toHaveURL(/\/app\/settings\?section=workspace$/);
      await expect(page.getByText('Autosave on', { exact: true })).toBeVisible();
      expect(writes).toBe(0);
    },
  );
}
