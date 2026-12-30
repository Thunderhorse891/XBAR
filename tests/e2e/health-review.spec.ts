import { expect, test } from '@playwright/test';

test('Health & Care separates incomplete records from dated deadlines and medical holds', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 15, 12));
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByPlaceholder('XBAR LLC').fill('Synthetic Care Ranch');
  await page.getByPlaceholder('Primary Ranch').fill('Synthetic Care Ranch');
  await page.getByPlaceholder('Ranch manager').fill('Test Manager');
  await page.getByPlaceholder('ops@yourranch.com').fill('care@example.test');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.evaluate(async () => {
    const storePath = '/src/store/useXbarStore.ts';
    const helpersPath = '/src/store/xbarStoreHelpers.ts';
    const { useXbarStore } = await import(storePath);
    const { createHorseRecord } = await import(helpersPath);
    const horse = (id: string, wormer?: string, dental?: string) => ({
      ...createHorseRecord(
        {
          name: id,
          barnName: '',
          segment: 'Young Stock',
          sex: 'Filly',
          status: 'Pasture',
          owner: 'Test Owner',
          ownerEntity: 'Test Ranch',
          barn: 'Main',
          pasture: '',
        },
        useXbarStore.getState().workspaceProfile,
      ),
      id,
      name: id,
      medicalTimeline: [
        { id: id + '-worm', date: wormer, status: 'Deworming', completionState: 'completed' },
        { id: id + '-dental', date: dental, status: 'Dental', completionState: 'completed' },
      ].filter((entry) => entry.date),
    });
    const exam = (horseId: string, examDate?: string) => ({
      id: 'exam-' + horseId,
      horseId,
      type: 'Coggins',
      state: 'Ready',
      title: 'Coggins report',
      fileName: horseId + '.pdf',
      duplicateRisk: 'Low',
      uploadedAt: '2026-12-02T12:00:00.000Z',
      extractedTextPreview: examDate ? 'Exam Date: ' + examDate : 'Exam date unavailable',
      entities: { examDate },
    });
    useXbarStore.setState({
      horses: [
        horse('Absent'),
        horse('Malformed', '2026-02-30', 'invalid'),
        { ...horse('Dated', '2026-08-01', '2026-01-10'), status: 'Medical Review' },
        horse('CurrentCase', '2026-12-01', '2026-12-01'),
      ],
      documents: [exam('Malformed'), exam('Dated', '2026-12-01'), exam('CurrentCase', '2026-12-01')],
      ownershipRecords: [],
      expenseReceipts: [],
    });
  });
  const records = page.locator('main tbody tr');
  const filter = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const home = page.locator('.ranch-home');
  await expect(home.getByRole('button', { name: 'Check care records 2 horses' })).toBeVisible();
  await home.getByRole('button', { name: 'Care due 1 horse', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Due 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(records).toHaveCount(1);
  await expect(records).toContainText('Wormer');
  await expect(records).toContainText('2026-10-30');
  await filter('Watch 1');
  await expect(records).toContainText('Dental Float');
  await page.goBack();
  await home.getByRole('button', { name: 'Check care records 2 horses' }).click();
  await expect(page.getByRole('button', { name: 'Review 6', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(records).toHaveCount(6);
  for (const name of ['Absent', 'Malformed']) await expect(records.filter({ hasText: name })).toHaveCount(3);
  await expect(records.filter({ hasText: 'no valid exam date' })).toHaveCount(1);
  await filter('Current');
  await expect(records).toHaveCount(2);
  await expect(records.filter({ hasText: 'CurrentCase' })).toHaveCount(1);
  await filter('Medical holds 1');
  await expect(records).toHaveCount(1);
  await expect(records).toContainText('Dated');
  await filter('All');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const selector of ['.xs-tablewrap', '.xs-fchips']) {
      expect(await page.locator('main ' + selector).evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(
        true,
      );
    }
  }
});
