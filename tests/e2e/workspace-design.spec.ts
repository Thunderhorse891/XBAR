import { test, expect } from '@playwright/test';

test('signed-in workspace uses ranch data, the approved mark and an accessible, persistent night mode', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Redbud');
  await page.getByLabel('Ranch name').fill('Redbud Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  const home = page.locator('.ranch-home');
  await expect(home.getByRole('heading', { name: 'Redbud Ranch' })).toBeVisible();
  await expect(page.locator('.xs-mobile-brand img')).toHaveAttribute('src', '/brand/xbar-day.jpg');
  await expect(page.locator('.xb-intro')).toHaveCount(0);
  await expect(home.getByRole('link', { name: /Records health/ })).toContainText('—');
  await home.getByRole('button', { name: 'Add Horse', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Add Horse' });
  await drawer.getByPlaceholder('e.g. THR Copper Canyon').fill('North Star');
  await drawer.getByRole('button', { name: 'Add Horse', exact: true }).click();
  await expect(page).toHaveURL(/\/horses\//);
  const id = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.evaluate((id) => {
    const path = '/src/store/useXbarStore.ts';
    return import(/* @vite-ignore */ path).then(({ useXbarStore }) =>
      useXbarStore.setState({
        buyerRoomEvents: [
          { id: 'one', kind: 'packet-downloaded', horseId: id, actor: 'Jen Q.', at: new Date().toISOString() },
          { id: 'two', kind: 'packet-viewed', horseId: 'other', actor: 'Unknown Horse', at: new Date().toISOString() },
        ],
      }),
    );
  }, id);
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await expect(home.getByText('Jen Q.')).toBeVisible();
  await expect(home.getByText('Unknown Horse')).toHaveCount(0);
  await expect(home.locator('.ranch-photo.horse-media-fallback')).toBeVisible();
  await expect(home.locator('.ranch-photo img')).toHaveCount(0);
  await expect(home.getByRole('link', { name: /Build packet/i })).toHaveAttribute(
    'href',
    '/app/sale-packets?horse=' + encodeURIComponent(id),
  );
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Dark mode' }).click();
  await expect(page.locator('.xs-mobile-brand img')).toHaveAttribute('src', '/brand/xbar-night.jpg');
  await page.reload();
  await expect(page.locator('.xs-shell.xb-night')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Replay XBAR logo' }).click();
  await expect(page.locator('.xb-intro')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.xb-intro')).toHaveCount(0);
});

test('Home keeps horse names visible below multiple priorities and packet activity at iPhone width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByLabel('Business name').fill('Double Creek');
  await page.getByLabel('Ranch name').fill('Double Creek Ranch');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.locator('.ranch-home')).toBeVisible();
  await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore: store } = await import(/* @vite-ignore */ path);
    for (const name of ['Copper Canyon', 'River Song', 'Mesa Sunrise', 'Juniper Sky']) {
      const added = store.getState().addHorse({
        name,
        barnName: name,
        segment: 'Show String',
        sex: 'Mare',
        status: 'Pasture',
        owner: 'Test',
        ownerEntity: 'Test',
        barn: 'East',
        pasture: '',
      });
      if (!added.ok) throw Error(added.message);
    }
    const pair = store.getState().horses.slice(0, 2);
    const now = new Date();
    const documents = pair.map(({ id }: { id: string }, i: number) => {
      const exam = new Date();
      exam.setDate(exam.getDate() - 361 + i);
      return {
        id: 'file' + i,
        horseId: id,
        state: 'Ready',
        title: 'Coggins report',
        fileName: 'report.pdf',
        type: 'Coggins',
        uploadedAt: now.toISOString(),
        uploadedBy: 'Test',
        source: 'Manual Upload',
        localFileKey: 'file' + i,
        confidence: 1,
        duplicateRisk: 'Low',
        entities: { examDate: exam.toISOString().slice(0, 10) },
        summary: '',
        extractedTextPreview: '',
      };
    });
    const buyerRoomEvents = pair.map(({ id }: { id: string }, i: number) => ({
      id: 'log' + i,
      horseId: id,
      actor: i ? 'James T.' : 'Sarah M.',
      at: now.toISOString(),
      kind: i ? 'packet-downloaded' : 'packet-viewed',
    }));
    store.setState({ documents, buyerRoomEvents });
  });
  const home = page.locator('.ranch-home');
  await expect(home.locator('.xb-event')).toHaveCount(2);
  const more = home.locator('.ranch-focus summary');
  await expect(more).toBeVisible();
  const names = home.locator('.ranch-plates strong');
  await expect(names).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready);
  for (const name of await names.all()) await expect(name).toBeInViewport({ ratio: 1 });
  await more.click();
  await expect(home.locator('.ranch-priority').last()).toBeVisible();
});
