import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';

async function bootstrapWorkspace(page: Page) {
  await page.addInitScript(async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem('xbar-command-center-entry', 'true');
    if (indexedDB.databases) {
      const databases = await indexedDB.databases();
      await Promise.all(
        databases
          .map((database) => database.name)
          .filter((name): name is string => Boolean(name))
          .map(
            (name) =>
              new Promise<void>((resolve) => {
                const request = indexedDB.deleteDatabase(name);
                request.onsuccess = () => resolve();
                request.onerror = () => resolve();
                request.onblocked = () => resolve();
              }),
          ),
      );
    }
  });

  // The application router lives under /app (marketing owns the site root).
  await page.goto('/app/setup');

  const setupHeading = page.getByRole('heading', { name: 'Configure Workspace' });
  const setupVisible = await setupHeading.isVisible({ timeout: 5_000 }).catch(() => false);
  if (!setupVisible) {
    await page.goto('/app/setup');
  }
  await expect(setupHeading).toBeVisible({ timeout: 10_000 });

  // Fill by placeholder — stable against label theming.
  await page.getByPlaceholder('XBAR LLC').fill('XBAR Holdings');
  await page.getByPlaceholder('Primary Ranch').fill('Thunder Horse Ranch');
  await page.getByPlaceholder('Ranch manager').fill('Erin Wyrick');
  await page.getByPlaceholder('ops@yourranch.com').fill('ops@xbar.test');
  await page.getByPlaceholder('Legal owner').fill('Thunder Horse Ranch');
  await page.getByPlaceholder('Owner entity').fill('Thunder Horse Ranch LLC');
  await page.getByPlaceholder('Barn A').fill('Barn A');
  await page.getByPlaceholder('Pasture 1').fill('North Pasture');
  await page.getByRole('button', { name: 'Create workspace' }).click();

  await expect(page).toHaveURL(/\/app$/, { timeout: 15_000 });
  // Fresh workspace lands on the plain-language getting-started dashboard (no seeded records).
  await expect(page.getByRole('heading', { name: 'Quick actions' })).toBeVisible({
    timeout: 15_000,
  });
}

// Seed one real horse through the global Create > Add Horse flow (persists to the store).
async function seedHorse(page: Page, name = 'Test Prospect') {
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Add Horse' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add Horse' });
  await expect(drawer).toBeVisible();
  await drawer.getByPlaceholder('e.g. THR Copper Canyon').fill(name);
  await drawer.getByRole('button', { name: 'Add Horse' }).click();
  await expect(page).toHaveURL(/\/horses\//, { timeout: 15_000 });
}

test('creates a workspace and lands on the getting-started dashboard', async ({ page }) => {
  await bootstrapWorkspace(page);
  await expect(page.getByRole('heading', { name: 'Quick actions' })).toBeVisible();
  await expect(page.getByText('Smart Help')).toHaveCount(0);
  const actions = page.getByRole('group', { name: 'Quick actions' });
  await expect(actions.getByRole('button')).toHaveCount(4);
  for (const name of ['Add your first horse', 'Upload documents', 'Review records', 'Sale packets']) {
    await expect(actions.getByRole('button', { name, exact: true })).toBeVisible();
  }
});

test('global Create opens a real create drawer with fields', async ({ page }) => {
  await bootstrapWorkspace(page);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Add Horse' }).click();
  const drawer = page.getByRole('dialog', { name: 'Add Horse' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('Name', { exact: true })).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Add Horse' })).toBeVisible();
});

test('a seeded horse produces care tasks and a task drawer', async ({ page }) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Task Horse');
  await page.getByRole('link', { name: 'Care Tasks', exact: true }).click();
  await page.locator('.xs-task').first().click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Open linked record' })).toBeVisible();
});

test('horses roster shows an empty state until a horse is added', async ({ page }) => {
  await bootstrapWorkspace(page);
  await page.getByRole('link', { name: 'Horses', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Start with a name or a document.', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add Horse', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Upload Documents', exact: true })).toHaveAttribute(
    'href',
    '/app/documents?upload=1',
  );
  await page.getByRole('button', { name: 'Add Horse', exact: true }).click();
  await expect(page.getByLabel('Registered name', { exact: true })).toBeVisible();
});

test('sale packets opens the real packet generator once a horse exists', async ({ page }) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Packet Horse');
  await page.getByRole('link', { name: 'Sale Packets', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sale Packets' })).toBeVisible();
  await expect(page.getByText('Horse readiness')).toBeVisible();
  await page
    .locator('.xs-mrow')
    .filter({ hasText: /packet horse/i })
    .getByRole('button', { name: 'Build packet' })
    .click();
  await expect(page.getByRole('dialog', { name: 'Sale packet generator' })).toBeVisible();
  await expect(page.getByText('is selected for release-gate review')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Ownership review needed before building this packet.')).toBeVisible();
});

test('buyer follow-up shows an empty state on a fresh workspace', async ({ page }) => {
  await bootstrapWorkspace(page);
  await page.getByRole('link', { name: 'Buyer follow-up', exact: true }).click();
  await expect(page.getByText('No buyers yet')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Prepare Sale Packet' })).toBeVisible();
});

test('documents shows an empty state on a fresh workspace', async ({ page }) => {
  await bootstrapWorkspace(page);
  await page.getByRole('link', { name: 'Documents', exact: true }).click();
  // A workspace with nothing in it opens on Upload, not on an empty review
  // queue: with no documents the useful next step is adding one, and showing
  // someone a clear queue they never filled reads as a dead end. This asserted
  // the pre-d9717cc landing stage and went unnoticed because CI does not run
  // this suite.
  await expect(page.getByText('No documents yet')).toBeVisible();
  await expect(page.getByRole('tab', { name: /Upload/ })).toHaveAttribute('aria-selected', 'true');
  // The review stage still says plainly that nothing is waiting there.
  await page.getByRole('tab', { name: /Review/ }).click();
  await expect(page.getByText('Review queue is clear')).toBeVisible();
});

test('pasture location opens a detail drawer', async ({ page }) => {
  await bootstrapWorkspace(page);
  await page.getByRole('link', { name: 'Pastures', exact: true }).click();
  await page.locator('.xs-grid-2 .xs-card').first().click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('Horses currently here')).toBeVisible();
});

test('a seeded horse opens a full profile object page with tabs', async ({ page }) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Roster Prospect');
  await page.getByRole('link', { name: 'Horses', exact: true }).click();
  await page.getByRole('link', { name: 'Horse record' }).click();
  await expect(page).toHaveURL(/\/horses\//);
  await expect(page.locator('.xs-objhead__name')).toHaveText(/roster prospect/i);
  await page.getByRole('button', { name: 'Documents', exact: true }).click();
  await expect(page.getByText('No active documents', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Document library', exact: true })).toBeVisible();
});

test('sales renders the buyer follow-up sales surface', async ({ page }) => {
  await bootstrapWorkspace(page);
  await page.getByRole('link', { name: 'Sales', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sales & Transfers' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Buyer follow-up' })).toBeVisible();
});

test('the account menu opens the two monthly billing options without changing local setup', async ({ page }) => {
  await bootstrapWorkspace(page);
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Billing', exact: true }).click();
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Review Billing' })).toBeVisible();
  await expect(page).toHaveURL(/\/app\/billing$/);

  const cards = page.locator('.checkout-plan-list .checkout-plan');
  await expect(cards).toHaveCount(2);
  for (const [tier, price] of [
    ['Professional', '$19.99'],
    ['Ranch Ops', '$49.99'],
  ]) {
    const card = cards.filter({ has: page.getByRole('heading', { name: tier, exact: true }) });
    await expect(card).toBeVisible();
    await expect(card.locator('.checkout-plan__price strong')).toHaveText(price);
    await expect(card.locator('.checkout-plan__price small')).toHaveText('/ month');
  }
  await expect(cards.getByRole('heading', { name: /^(Starter|Enterprise)$/ })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Billing period' })).toHaveCount(0);
  await expect(page.locator('.checkout-trial').getByText('Setup active', { exact: true })).toBeVisible();
  await expect(page.locator('.checkout-trial').getByText(/No card required/)).toBeVisible();
  await expect(page.locator('.checkout-primary-action')).toBeDisabled();
});

test('OCR pipeline: an uploaded image is read on-device and matched to a horse by its pixels', async ({ page }) => {
  test.setTimeout(180_000);
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Ocr Test Horse');

  // Generate a scan-like PNG in the browser. The filename is deliberately
  // generic, and no horse is selected at upload — the ONLY way this document
  // can match "Ocr Test Horse" is if tesseract actually reads the pixels.
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1400;
    canvas.height = 600;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no canvas context');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 64px Arial';
    ctx.fillText('COGGINS TEST CERTIFICATE', 60, 140);
    ctx.fillText('Horse: OCR TEST HORSE', 60, 280);
    ctx.fillText('Result: NEGATIVE', 60, 420);
    return canvas.toDataURL('image/png');
  });
  const buffer = Buffer.from(dataUrl.split(',')[1], 'base64');

  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await expect(drawer).toBeVisible();
  await drawer.locator('input[type="file"]').setInputFiles({ name: 'scan-001.png', mimeType: 'image/png', buffer });
  await expect(drawer.getByText('1 file selected — click to change')).toBeVisible();
  // Leave horse assignment to the pipeline: pixels must drive the match.
  await drawer.locator('select').first().selectOption('');
  // OCR (worker init + recognition) runs during submit — allow real time.
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  await expect(page).toHaveURL(/\/documents/, { timeout: 120_000 });

  // The document appears in the review queue, and its row shows the horse the
  // pipeline matched from the OCR text — proof the pixels were actually read
  // (the filename carries no horse signal and no horse was selected).
  const row = page.locator('tr', { hasText: 'scan-001' }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  // The source excerpt repeats this name even if the assignment fails.
  // Check the visible match and actual selected horse separately.
  await expect(row.getByRole('cell', { name: /^OCR TEST HORSE Manual Upload$/i })).toBeVisible();
  await expect(row.getByRole('cell', { name: /^Matched Check against original$/i })).toBeVisible();
  const assignment = row.getByRole('combobox', { name: 'Assign horse for scan-001' });
  await expect(assignment.locator('option:checked')).toHaveText(/^OCR TEST HORSE$/i);
});

test('registration intake extracts sex, color, sire and dam into a new horse profile', async ({ page }) => {
  test.setTimeout(120_000);
  await bootstrapWorkspace(page);

  // A registration certificate as flat text (a .txt is read directly, so this
  // asserts the field extraction + profile threading without OCR variance —
  // the pixel-reading path is covered by the OCR pipeline test above).
  const registration = [
    'AMERICAN QUARTER HORSE ASSOCIATION CERTIFICATE OF REGISTRATION',
    'Registered Name: DOCS SMART LENA',
    'Registration Number: 5544332',
    'Sex: Mare Color: Palomino Foaled: 04/12/2021',
    'Sire: SMART CHIC OLENA AQHA 3120011',
    'Dam: DOCS SUGAR BARS AQHA 3220022',
    'Owner: BLUE RIVER RANCH LLC',
  ].join('\n');
  const buffer = Buffer.from(registration, 'utf8');

  // The global Create > Upload Document flow must work on an empty workspace —
  // it is the path that bootstraps the first horses from their papers.
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await expect(drawer).toBeVisible();
  await drawer
    .locator('input[type="file"]')
    .setInputFiles({ name: 'registration-docs-smart-lena.txt', mimeType: 'text/plain', buffer });
  await expect(drawer.getByText('1 file selected — click to change')).toBeVisible();
  // Creating profiles from papers is the default opt-in.
  await expect(drawer.getByRole('checkbox')).toBeChecked();
  await drawer.getByRole('button', { name: 'Upload for review' }).click();

  // Exactly one horse is created, so the app lands on its new profile page.
  await expect(page).toHaveURL(/\/horses\//, { timeout: 60_000 });
  await expect(page.locator('.xs-objhead__name')).toHaveText(/docs smart lena/i);

  // The Overview identity card carries the extracted registration facts.
  const identity = page.locator('.xs-kv');
  await expect(identity).toContainText('Palomino');
  await expect(identity).toContainText('Mare');
  await expect(identity).toContainText('SMART CHIC OLENA (3120011)');
  await expect(identity).toContainText('DOCS SUGAR BARS (3220022)');
  await expect(identity).toContainText('5544332');
  const reviewState = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const state = useXbarStore.getState();
    return {
      document: state.documents[0].state,
      ownership: state.ownershipRecords[0].confidence,
      facts: state.horses[0].documentFacts.length,
    };
  });
  expect(reviewState).toEqual({ document: 'Needs Review', ownership: 0, facts: 0 });

  // Correcting a wrong extraction must persist: open Edit details, fix the color.
  await page.getByRole('button', { name: 'Edit details' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit Horse' });
  await expect(edit).toBeVisible();
  const colorField = edit.getByLabel('Color');
  await colorField.fill('Buckskin');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(edit).toBeHidden();
  await expect(page.locator('.xs-kv')).toContainText('Buckskin');
  await expect(page.locator('.xs-kv')).not.toContainText('Palomino');

  // A synthetic local entitlement isolates export behavior from billing. The
  // horse above still comes from the real upload -> correction workflow.
  await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const subscription = useXbarStore.getState().subscription;
    useXbarStore.setState({
      subscription: {
        ...subscription,
        tier: 'Ranch Ops',
        purchasedTier: 'Ranch Ops',
        billingState: 'Manual Billing',
      },
    });
    history.pushState({}, '', '/app/reports');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('heading', { name: 'Know what the herd is worth' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Know what the herd is worth' })).toHaveCSS(
    'color',
    'rgb(255, 250, 242)',
  );
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const csvEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export spreadsheet', exact: true }).click();
    const csv = await csvEvent;
    expect(await csv.failure()).toBeNull();
    expect(await readFile((await csv.path())!, 'utf8')).toMatch(/DOCS SMART LENA/i);
    const pdfEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download PDF report', exact: true }).click();
    const pdf = await pdfEvent;
    expect(await pdf.failure()).toBeNull();
    expect((await PDFDocument.load(await readFile((await pdf.path())!))).getPageCount()).toBeGreaterThan(0);
    const overflow = await page.evaluate(() => ({
      width: innerWidth,
      actual: document.documentElement.scrollWidth,
      offenders: [...document.querySelectorAll('main *')]
        .filter((el) => el.getBoundingClientRect().right > innerWidth)
        .slice(0, 12)
        .map((el) => ({ tag: el.tagName, class: el.className, right: el.getBoundingClientRect().right })),
    }));
    expect(overflow.actual, JSON.stringify(overflow)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: test.info().outputPath(`reports-${width}.png`), fullPage: true });
  }
});

test('unreadable paper cannot invent a horse or approve a document', async ({ page }) => {
  await bootstrapWorkspace(page);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await drawer.locator('input[type="file"]').setInputFiles({
    name: 'registration-unreadable.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(''),
  });
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  await expect(page).toHaveURL(/\/documents/);
  const result = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const state = useXbarStore.getState();
    return { horses: state.horses.length, documents: state.documents.map((d: { state: string }) => d.state) };
  });
  expect(result).toEqual({ horses: 0, documents: ['Needs Review'] });
});

test('a multi-file batch upload creates one horse per registration paper', async ({ page }) => {
  test.setTimeout(120_000);
  await bootstrapWorkspace(page);

  const paper = (name: string, reg: string, color: string) =>
    [
      'AMERICAN QUARTER HORSE ASSOCIATION CERTIFICATE OF REGISTRATION',
      `Registered Name: ${name}`,
      `Registration Number: ${reg}`,
      `Sex: Mare Color: ${color}`,
    ].join('\n');

  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await expect(drawer).toBeVisible();
  await drawer.locator('input[type="file"]').setInputFiles([
    { name: 'reg-daisy.txt', mimeType: 'text/plain', buffer: Buffer.from(paper('DESERT DAISY', '7001111', 'Bay')) },
    { name: 'reg-belle.txt', mimeType: 'text/plain', buffer: Buffer.from(paper('CANYON BELLE', '7002222', 'Gray')) },
  ]);
  await expect(drawer.getByText('2 files selected — click to change')).toBeVisible();
  await expect(drawer.getByRole('checkbox')).toBeChecked();
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  // Batch creates multiple horses, so it returns to the documents workspace.
  await expect(page).toHaveURL(/\/documents/, { timeout: 60_000 });

  // Both papers produced their own horse record in the roster.
  await page.getByRole('link', { name: 'Horses', exact: true }).click();
  const names = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    return useXbarStore
      .getState()
      .horses.map((horse: { name: string }) => horse.name)
      .sort();
  });
  expect(names).toEqual(['CANYON BELLE', 'DESERT DAISY']);
});

test('a Needs-Review document can spawn a new horse from the review stage', async ({ page }) => {
  test.setTimeout(120_000);
  await bootstrapWorkspace(page);

  const registration = [
    'AMERICAN QUARTER HORSE ASSOCIATION CERTIFICATE OF REGISTRATION',
    'Registered Name: RUSTIC ROYAL LADY',
    'Registration Number: 6612345',
    'Sex: Filly Color: Buckskin',
    'Sire: ROYAL BLUE BOON AQHA 3310099',
    'Dam: RUSTIC PEPPY AQHA 3410088',
  ].join('\n');
  const buffer = Buffer.from(registration, 'utf8');

  // Upload with profile-creation turned OFF, so the document lands in the
  // review queue unattached — the exact state the review-stage action targets.
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await expect(drawer).toBeVisible();
  await drawer
    .locator('input[type="file"]')
    .setInputFiles({ name: 'registration-rustic-royal-lady.txt', mimeType: 'text/plain', buffer });
  await expect(drawer.getByText('1 file selected — click to change')).toBeVisible();
  await drawer.getByRole('checkbox').uncheck();
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  await expect(page).toHaveURL(/\/documents/, { timeout: 60_000 });

  // The review stage is the default view; the unattached document offers a
  // "New horse" action that creates the record its paper describes.
  await page.getByRole('button', { name: 'New horse' }).click();
  await expect(page).toHaveURL(/\/horses\//, { timeout: 30_000 });
  await expect(page.locator('.xs-objhead__name')).toHaveText(/rustic royal lady/i);
  const identity = page.locator('.xs-kv');
  await expect(identity).toContainText('Buckskin');
  await expect(identity).toContainText('ROYAL BLUE BOON (3310099)');
  await expect(identity).toContainText('RUSTIC PEPPY (3410088)');
});

test('review-stage "New horse" attaches to an existing match instead of duplicating', async ({ page }) => {
  test.setTimeout(120_000);
  await bootstrapWorkspace(page);

  const registration = [
    'AMERICAN QUARTER HORSE ASSOCIATION CERTIFICATE OF REGISTRATION',
    'Registered Name: SILVER CANYON KING',
    'Registration Number: 8809900',
    'Sex: Stud Color: Gray',
  ].join('\n');

  // Upload the paper BEFORE any horse exists, so it sits in review unmatched
  // (auto-match links to a horse only at upload time).
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await expect(drawer).toBeVisible();
  await drawer
    .locator('input[type="file"]')
    .setInputFiles({ name: 'reg-silver-canyon-king.txt', mimeType: 'text/plain', buffer: Buffer.from(registration) });
  await expect(drawer.getByText('1 file selected — click to change')).toBeVisible();
  await drawer.getByRole('checkbox').uncheck();
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  await expect(page).toHaveURL(/\/documents/, { timeout: 60_000 });

  // Now create that horse by another route, leaving the earlier document stale
  // and still unlinked.
  await seedHorse(page, 'Silver Canyon King');

  // Back in review, "New horse" must recognise the now-existing match and
  // attach to it rather than mint a second record. (Client-side nav via
  // pushState — reliable against the profile page's layout.)
  await page.evaluate(() => {
    window.history.pushState({}, '', '/app/documents');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.getByRole('button', { name: 'New horse' }).click();
  await expect(page).toHaveURL(/\/horses\//, { timeout: 30_000 });

  // The roster still holds exactly one Silver Canyon King.
  const saved = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const state = useXbarStore.getState();
    return {
      horses: state.horses.length,
      document: state.documents[0].state,
      linked: state.documents[0].horseId === state.horses[0].id,
      facts: state.horses[0].documentFacts.length,
    };
  });
  expect(saved).toEqual({ horses: 1, document: 'Needs Review', linked: true, facts: 0 });
});

test('panel sheen overlays stay inside their cards (no sidebar wash)', async ({ page }) => {
  await bootstrapWorkspace(page);
  // Full reloads of pages built on .panel components used to let the
  // decorative ::after gradient anchor to the viewport, washing out the
  // sidebar. The host must establish its own positioning context.
  // Client-side navigation (pushState drives React Router) — full reloads
  // race IndexedDB hydration in the dev server and land on /setup.
  await page.evaluate(() => {
    window.history.pushState({}, '', '/app/medical');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  const panel = page.locator('.panel').first();
  await expect(panel).toBeVisible({ timeout: 15_000 });
  const check = await page.evaluate(() => {
    const results: string[] = [];
    for (const sel of ['.panel', '.metric-card', '.horse-card', '.table-shell']) {
      for (const el of Array.from(document.querySelectorAll(sel))) {
        if (getComputedStyle(el).position === 'static') results.push(sel);
      }
    }
    return results;
  });
  expect(check, 'sheen hosts must not be position:static').toEqual([]);
});

test('a damaged PDF in a batch reports failure without losing the readable registration', async ({ page }) => {
  await bootstrapWorkspace(page);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await drawer.locator('input[type="file"]').setInputFiles([
    {
      name: 'damaged-registration.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.7\ntruncated and unreadable'),
    },
    {
      name: 'registration-batch-survivor.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        'AMERICAN QUARTER HORSE ASSOCIATION CERTIFICATE OF REGISTRATION\nRegistered Name: BATCH SURVIVOR\nRegistration Number: 7003333\nSex: Mare Color: Bay',
      ),
    },
  ]);
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  await expect(page).toHaveURL(/\/documents|\/horses\//, { timeout: 30_000 });
  const result = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const state = useXbarStore.getState();
    return {
      horses: state.horses.map((horse: { name: string }) => horse.name),
      documents: state.documents.map((document: { title: string; processingNote?: string; state: string }) => ({
        title: document.title,
        processingNote: document.processingNote,
        state: document.state,
      })),
    };
  });
  expect(result.horses).toEqual(['BATCH SURVIVOR']);
  expect(result.documents).toHaveLength(2);
  expect(
    result.documents.some((document: { processingNote?: string }) =>
      document.processingNote?.includes('This file could not be read.'),
    ),
  ).toBe(true);
  await page
    .getByRole('link', { name: /^Documents/ })
    .first()
    .click();
  await page.getByRole('tab', { name: /Review/ }).click();
  const row = page.getByRole('group', { name: 'damaged-registration review actions' });
  await expect(row).toBeVisible();
  await expect(row).not.toContainText('match confidence');
  await expect(row).toContainText('Enter the details by hand below, or upload a clearer scan');
});

test('OCR identity: pixels naming a new subject cannot attach its paper to an existing sire', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await bootstrapWorkspace(page);
  await seedHorse(page, 'SHINING SPARK');
  const scan = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1800;
    canvas.height = 800;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'black';
    ctx.font = 'bold 64px Arial';
    ctx.fillText('Registered Name: BLUE MOON', 60, 150);
    ctx.fillText('Registration Number: 1234567', 60, 300);
    ctx.fillText('Sex: Mare Color: Palomino', 60, 450);
    ctx.fillText('Sire: SHINING SPARK 3344556', 60, 600);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await drawer
    .locator('input[type="file"]')
    .setInputFiles({ name: 'scan-subject.png', mimeType: 'image/png', buffer: Buffer.from(scan, 'base64') });
  await drawer.getByRole('checkbox').uncheck();
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  await expect(page).toHaveURL(/\/documents/, { timeout: 120_000 });
  const row = page.getByRole('group', { name: 'scan-subject review actions' });
  await expect(row.locator('select')).toHaveValue('');
  await expect(row).toContainText('BLUE MOON');
  await row.getByRole('button', { name: 'New horse' }).click();
  await expect(page.locator('.xs-objhead__name')).toHaveText('BLUE MOON');
  await expect(page.locator('.xs-kv')).toContainText('1234567');
  await expect(page.locator('.xs-kv')).toContainText('SHINING SPARK (3344556)');

  const readState = (target: Page) =>
    target.evaluate(async () => {
      const modulePath = '/src/store/useXbarStore.ts';
      const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
      const { horses, documents } = useXbarStore.getState();
      return {
        names: horses.map((horse: { name: string }) => horse.name).sort(),
        documentHorse: horses.find((horse: { id: string }) => horse.id === documents[0]?.horseId)?.name,
        documentState: documents[0]?.state,
        subject: documents[0]?.entities.horseName,
      };
    });
  const expected = {
    names: ['BLUE MOON', 'SHINING SPARK'],
    documentHorse: 'BLUE MOON',
    documentState: 'Needs Review',
    subject: 'BLUE MOON',
  };
  await expect.poll(() => readState(page)).toEqual(expected);
  // A new page reloads persisted state without the first page's clean-start script.
  const restored = await context.newPage();
  await restored.goto('/app/documents');
  await expect.poll(() => readState(restored)).toEqual(expected);
  await restored.close();
});

test('OCR identity: conflicting review action refuses and a retry uses the corrected current herd', async ({
  page,
}) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'BLUE MOON');
  const setRegistration = async (value: string) => {
    await page.getByRole('button', { name: 'Edit details' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Horse' });
    await edit.getByLabel('Registration number').fill(value);
    await edit.getByRole('button', { name: 'Save changes' }).click();
  };
  await setRegistration('7654321');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await drawer.locator('input[type="file"]').setInputFiles({
    name: 'scan-conflict.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Registered Name: BLUE MOON\nRegistration Number: 1234567'),
  });
  await drawer.getByRole('checkbox').uncheck();
  // Cancelling before submission does not keep the selected file for a later upload.
  await drawer.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  await expect(drawer.locator('input[type="file"]')).toHaveValue('');
  await drawer.locator('input[type="file"]').setInputFiles({
    name: 'scan-conflict.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Registered Name: BLUE MOON\nRegistration Number: 1234567'),
  });
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  await expect(page).toHaveURL(/\/documents/);
  const row = page.getByRole('group', { name: 'scan-conflict review actions' });
  await expect(row.locator('select')).toHaveValue('');
  await row.getByRole('button', { name: 'New horse' }).click();
  await expect(
    page.getByText('This paper has conflicting or ambiguous horse identity.', { exact: false }),
  ).toBeVisible();
  await expect(row.locator('select')).toHaveValue('');
  await expect(page).toHaveURL(/\/documents/);

  // The review retry re-reads the herd rather than blindly choosing its first name match.
  await seedHorse(page, 'BLUE MOON');
  await setRegistration('1234567');
  // The review-count badge makes this link's accessible name 'Documents 1'.
  // Keep the navigation target exact while allowing its live count.
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: /^Documents(?:\s+\d+)?$/ })
    .click();
  await row.getByRole('button', { name: 'New horse' }).click();
  await expect(page).toHaveURL(/\/horses\//);
  await expect(page.locator('.xs-kv')).toContainText('1234567');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const { horses, documents } = useXbarStore.getState();
    return {
      count: horses.length,
      linkedRegistration: horses.find((horse: { id: string }) => horse.id === documents[0].horseId)?.registrationNumber,
      state: documents[0].state,
    };
  });
  expect(result).toEqual({ count: 2, linkedRegistration: '1234567', state: 'Needs Review' });
});

test('packet repair guidance targets the selected horse and retains buyer inputs through a repair', async ({
  page,
}) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Packet Repair Horse');
  await page.getByRole('link', { name: 'Sale Packets', exact: true }).click();
  const row = page.locator('.xs-mrow').filter({ hasText: 'Packet Repair Horse' });
  await row.getByText(/What needs fixing/).click();
  await expect(row.getByRole('list', { name: 'Packet requirements for Packet Repair Horse' })).toContainText(
    'Ownership',
  );
  await page.screenshot({ path: 'test-results/packet-remediation-studio.png', fullPage: true });
  await row.getByRole('button', { name: 'Build packet' }).click();
  const wizard = page.getByRole('dialog', { name: 'Sale packet generator' });
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await expect(wizard.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await page.screenshot({ path: 'test-results/packet-remediation-gate.png', fullPage: true });
  await wizard.getByRole('button', { name: 'Review ownership requirements' }).first().click();
  await expect(page).toHaveURL(/\/ownership\?horse=/);
  await expect(page.getByRole('button', { name: 'Return to sale packet' })).toBeVisible();
  // A local synthetic review fixture allows us to test recovery without using
  // any production documents, permissions, or cloud writes.
  await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const reviewPath = '/src/lib/ownershipDocumentReview.ts';
    const { ownershipDocumentReviewKey } = await import(/* @vite-ignore */ reviewPath);
    const state = useXbarStore.getState();
    const horse = state.horses[0];
    const now = new Date().toISOString();
    const specs = [
      ['bill_of_sale', 'Bill of sale', 'Bill of Sale', 'Bill of sale. Buyer signature.'],
      ['registration_certificate', 'Registration certificate', 'Registration', 'Certificate of registration.'],
      ['transfer_form', 'Signed transfer form', 'Transfer Packet', 'Transfer of ownership. Buyer signature.'],
      ['signature_page', 'Signature page', 'Ownership Memo', 'Ownership memo. Seller signature.'],
    ];
    const documents = specs.map(([kind, label, type, text]) => ({
      id: `packet-proof-${kind}`,
      horseId: horse.id,
      title: label,
      type,
      state: 'Ready',
      source: 'Manual Upload',
      uploadedAt: now,
      uploadedBy: 'Synthetic reviewer',
      confidence: 1,
      duplicateRisk: 'Low',
      entities: { horseName: horse.name },
      extractedTextPreview: `${text}\nRegistered Name: ${horse.name}`,
      tags: [],
      localFileKey: `synthetic-${kind}`,
    }));
    useXbarStore.setState({
      horses: [{ ...horse, sale: { ...horse.sale, askPrice: 12000 } }],
      documents,
      ownershipRecords: [
        {
          id: 'packet-ownership',
          horseId: horse.id,
          legalOwner: 'Synthetic Ranch',
          transferStatus: 'Clear',
          pendingDocuments: [],
          confidence: 100,
          complianceDeadline: '',
          auditTrail: [],
          proofRequirements: specs.map(([kind, label]) => ({
            id: `proof-${kind}`,
            kind,
            label,
            status: 'verified',
            documentId: `packet-proof-${kind}`,
            verifiedBy: 'Synthetic reviewer',
            verifiedAt: now,
            reviewAttestedAt: now,
            reviewedSourceKey: ownershipDocumentReviewKey(
              documents.find((document) => document.id === `packet-proof-${kind}`),
            ),
          })),
        },
      ],
    });
  });
  await page.getByRole('button', { name: 'Return to sale packet' }).click();
  await expect(wizard).toBeVisible();
  await wizard.getByRole('checkbox', { name: /No current Coggins/ }).check();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await wizard.getByRole('checkbox', { name: 'Include Signature page' }).uncheck();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await wizard.getByRole('textbox', { name: 'Buyer name' }).fill('Synthetic Buyer');
  await wizard.getByRole('textbox', { name: 'Buyer email' }).fill('buyer@example.test');
  await wizard.getByRole('textbox', { name: 'Watermark' }).fill('Synthetic review copy');
  await wizard.getByRole('button', { name: 'Back' }).click();
  await wizard.getByRole('button', { name: 'Back' }).click();
  await wizard.getByRole('button', { name: 'Upload Coggins' }).click();
  await expect(page).toHaveURL(/\/documents\?horse=.*stage=Upload/);
  await page.getByRole('button', { name: 'Return to sale packet' }).click();
  await expect(wizard).toBeVisible();
  await expect(wizard.getByRole('checkbox', { name: /No current Coggins/ })).not.toBeChecked();
  await wizard.getByRole('checkbox', { name: /No current Coggins/ }).check();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await expect(wizard.getByRole('checkbox', { name: 'Include Signature page' })).not.toBeChecked();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await expect(wizard.getByRole('textbox', { name: 'Buyer name' })).toHaveValue('Synthetic Buyer');
  await expect(wizard.getByRole('textbox', { name: 'Buyer email' })).toHaveValue('buyer@example.test');
  await expect(wizard.getByRole('textbox', { name: 'Watermark' })).toHaveValue('Synthetic review copy');
  await page.screenshot({ path: 'test-results/packet-remediation-restored-buyer.png', fullPage: true });
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await expect(wizard.getByRole('alert')).toContainText('Professional');
  await expect(wizard.getByRole('button', { name: 'Review plan and usage' })).toBeVisible();
  await wizard.getByRole('button', { name: 'Generate sale packet' }).click();
  await expect(wizard).toBeVisible();
  const builds = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    return useXbarStore.getState().salePacketBuilds.length;
  });
  expect(builds).toBe(0);
});

test('ownership repair offers a replacement upload for an approved but ineligible original', async ({ page }) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Source Repair Horse');
  const horseId = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const horse = useXbarStore.getState().horses[0];
    useXbarStore.setState({
      documents: [
        {
          id: 'wrong-approved-original',
          horseId: horse.id,
          title: 'Wrong original',
          type: 'Registration',
          state: 'Ready',
          source: 'Manual Upload',
          uploadedAt: new Date().toISOString(),
          uploadedBy: 'Synthetic reviewer',
          confidence: 1,
          duplicateRisk: 'Low',
          entities: { horseName: horse.name },
          extractedTextPreview: 'A grocery receipt renamed registration.pdf',
          localFileKey: 'synthetic-wrong-original',
          summary: 'Synthetic approved source that is not a registration certificate',
        },
      ],
    });
    return horse.id as string;
  });
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: /^Ownership(?:\s+\d+)?$/ })
    .click();
  await page
    .getByRole('row')
    .filter({ hasText: /source repair horse/i })
    .getByRole('button', { name: 'Review sources', exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/ownership\\?horse=${encodeURIComponent(horseId)}`));
  const requirement = page.locator('.ownership-proof-row').filter({
    has: page.getByText('Registration certificate', { exact: true }),
  });
  await expect(
    requirement.getByRole('combobox', { name: 'Link document for Registration certificate' }),
  ).toBeDisabled();
  await expect(requirement.locator('details')).not.toHaveAttribute('open');
  await requirement.getByText('Why can’t I use these files?', { exact: true }).click();
  await expect(requirement).toContainText('The document type or readable contents do not match this requirement.');
  await requirement.getByRole('button', { name: 'Upload registration certificate', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/documents\\?horse=${encodeURIComponent(horseId)}&stage=Upload`));
  await expect(page.getByRole('tab', { name: /Upload/ })).toHaveAttribute('aria-selected', 'true');
});

test('ownership packet repair starts the requested horse record without opening another horse', async ({ page }) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Existing Ownership Horse');
  await seedHorse(page, 'Missing Ownership Horse');
  const before = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const state = useXbarStore.getState();
    const target = state.horses.find((horse: { name: string }) => horse.name === 'MISSING OWNERSHIP HORSE');
    const retained = state.ownershipRecords.filter((record: { horseId: string }) => record.horseId !== target.id);
    useXbarStore.setState({ ownershipRecords: retained });
    return { targetId: target.id as string, existing: JSON.stringify(retained[0]) };
  });
  await page.getByRole('link', { name: 'Sale Packets', exact: true }).click();
  await page
    .locator('.xs-mrow')
    .filter({ hasText: 'Missing Ownership Horse' })
    .getByRole('button', { name: 'Build packet' })
    .click();
  const wizard = page.getByRole('dialog', { name: 'Sale packet generator' });
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await wizard.getByRole('button', { name: 'Review ownership requirements' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/ownership\\?horse=${encodeURIComponent(before.targetId)}`));
  const workspace = page.locator('#ownership-record-workspace');
  await expect(workspace.getByText(/^Missing Ownership Horse has no ownership record$/i)).toBeVisible();
  await expect(workspace.getByRole('heading', { name: /^Existing Ownership Horse$/i })).toHaveCount(0);
  await workspace.getByRole('button', { name: 'Start ownership record', exact: true }).click();
  await expect(workspace.getByRole('heading', { name: /^Missing Ownership Horse$/i })).toBeVisible();
  await expect(workspace.getByRole('combobox', { name: 'Link document for Registration certificate' })).toBeVisible();
  const after = await page.evaluate(async (targetId) => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const records = useXbarStore.getState().ownershipRecords;
    return {
      targetCount: records.filter((record: { horseId: string }) => record.horseId === targetId).length,
      existing: JSON.stringify(records.find((record: { horseId: string }) => record.horseId !== targetId)),
    };
  }, before.targetId);
  expect(after).toEqual({ targetCount: 1, existing: before.existing });
});

test('renamed batch duplicates require comparison acknowledgment and keeping a copy preserves both files', async ({
  page,
}) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Duplicate Review Horse');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  const buffer = Buffer.from(
    'CERTIFICATE OF REGISTRATION\nRegistered Name: Duplicate Review Horse\nOwner: Synthetic Ranch',
  );
  await drawer.locator('input[type="file"]').setInputFiles([
    { name: 'original-paper.txt', mimeType: 'text/plain', buffer },
    { name: 'renamed-copy.txt', mimeType: 'text/plain', buffer },
  ]);
  await drawer.locator('select').first().selectOption('');
  await drawer.getByRole('checkbox').uncheck();
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  await expect(page).toHaveURL(/\/documents\?stage=Review/);
  const copy = page.getByRole('group', { name: 'renamed-copy review actions' });
  await expect(copy).toContainText('Identical file bytes');
  await copy.getByRole('button', { name: 'Review duplicate', exact: true }).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Review possible duplicate' });
  const keep = confirmation.getByRole('button', { name: 'Keep copy and approve', exact: true });
  await expect(keep).toBeDisabled();
  await expect(confirmation.getByRole('button', { name: 'Open new file' })).toBeVisible();
  await expect(confirmation.getByRole('button', { name: 'Open existing file' })).toBeVisible();
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(copy).toBeVisible();
  await copy.getByRole('button', { name: 'Review duplicate', exact: true }).click();
  await expect(keep).toBeDisabled();
  await confirmation
    .getByRole('checkbox', { name: 'I compared the files and want to keep this copy attached to the selected horse.' })
    .check();
  await keep.click();
  await expect(confirmation).not.toBeVisible();
  const result = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    return useXbarStore
      .getState()
      .documents.map(
        (document: { title: string; state: string; localFileKey?: string; duplicateReviewedAt?: string }) => ({
          title: document.title,
          state: document.state,
          stored: Boolean(document.localFileKey),
          reviewed: Boolean(document.duplicateReviewedAt),
        }),
      );
  });
  expect(result).toHaveLength(2);
  expect(result).toContainEqual({ title: 'original-paper', state: 'Matched', stored: true, reviewed: false });
  expect(result).toContainEqual({ title: 'renamed-copy', state: 'Ready', stored: true, reviewed: true });
});

test('complementary source papers create one durable horse record without copying facts between originals', async ({
  page,
  context,
}) => {
  await bootstrapWorkspace(page);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await drawer.locator('input[type="file"]').setInputFiles([
    {
      name: 'registered-source.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        'CERTIFICATE OF REGISTRATION\nRegistered Name: BLUE MOON\nRegistration Number: 7654321\nSire: SHINING SPARK',
      ),
    },
    {
      name: 'sale-source.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('BILL OF SALE\nRegistered Name: BLUE MOON\nSex: Mare\nColor: Bay\nOwner: Synthetic Ranch'),
    },
  ]);
  await drawer.getByRole('checkbox').check();
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  await expect(page).toHaveURL(/\/horses\//);
  const read = (target: Page) =>
    target.evaluate(async () => {
      const modulePath = '/src/store/useXbarStore.ts';
      const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
      const state = useXbarStore.getState();
      return {
        count: state.horses.length,
        horse: {
          id: state.horses[0].id,
          name: state.horses[0].name,
          registration: state.horses[0].registrationNumber,
          sire: state.horses[0].bloodline.sire,
          color: state.horses[0].color,
          owner: state.horses[0].owner,
          sourceCount: state.horses[0].documents.length,
        },
        documents: state.documents.map(
          (document: {
            title: string;
            horseId?: string;
            localFileKey?: string;
            entities: { registrationNumber?: string; color?: string };
          }) => ({
            title: document.title,
            horseId: document.horseId,
            stored: Boolean(document.localFileKey),
            registration: document.entities.registrationNumber ?? '',
            color: document.entities.color ?? '',
          }),
        ),
      };
    });
  const saved = await read(page);
  expect(saved.count).toBe(1);
  expect(saved.horse).toMatchObject({
    name: 'BLUE MOON',
    registration: '7654321',
    sire: 'SHINING SPARK',
    color: 'Bay',
    owner: 'Synthetic Ranch',
    sourceCount: 2,
  });
  expect(saved.documents).toEqual([
    { title: 'registered-source', horseId: saved.horse.id, stored: true, registration: '7654321', color: '' },
    { title: 'sale-source', horseId: saved.horse.id, stored: true, registration: '', color: 'Bay' },
  ]);
  const restored = await context.newPage();
  await restored.goto(`/app/horses/${saved.horse.id}`);
  await expect.poll(() => read(restored)).toEqual(saved);
  await restored.close();
});

test('archived library keeps the actual original readable after archive and reload without exposing unsafe recovery controls', async ({
  page,
  context,
}) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Library Horse');
  const libraryHorseId = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const upload = page.getByRole('dialog', { name: 'Upload Document' });
  const disclosure =
    'When cloud storage is available, original files are uploaded to your workspace. Text is extracted on this device.';
  await expect(upload.getByText(disclosure, { exact: true })).toBeVisible();
  const original = 'Care notes for manual review. Original scan retained.';
  await upload
    .locator('input[type="file"]')
    .setInputFiles({ name: 'library-original.txt', mimeType: 'text/plain', buffer: Buffer.from(original) });
  await upload.getByRole('checkbox').uncheck();
  await upload.getByRole('button', { name: 'Upload for review' }).click();
  await expect(page).toHaveURL(/\/documents/);
  const review = page.getByRole('group', { name: 'library-original review actions' });
  await expect(review).toBeVisible();
  await review.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(review).not.toBeVisible();
  await page.getByRole('tab', { name: /Upload/ }).click();
  await expect(page.getByText(disclosure, { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: /^Library/ }).click();
  await expect(page.getByRole('button', { name: /^Active \(0\)/ })).toBeVisible();
  await page.getByRole('button', { name: /^Archived \(1\)/ }).click();
  const row = page.getByRole('row', { name: 'library-original library actions' });
  await expect(row).toContainText('Archived');
  await expect(row.getByRole('button', { name: 'Restore', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Move', exact: true })).toHaveCount(0);
  await expect(
    page.getByText('Archived originals stay here. Restore and move controls aren’t available yet.'),
  ).toBeVisible();
  const opened = context.waitForEvent('page');
  await row.getByRole('button', { name: 'Open file', exact: true }).click();
  const originalTab = await opened;
  await expect(originalTab).toHaveURL(/^blob:/);
  await expect(originalTab.locator('body')).toHaveText(original);
  await originalTab.close();

  const reloaded = await context.newPage();
  await reloaded.goto(`/app/documents?stage=Library&horse=${libraryHorseId}&from=profile`);
  await expect(reloaded.getByRole('tab', { name: 'Library (1)', exact: true })).toBeVisible();
  await expect(reloaded.getByRole('button', { name: 'Back to horse', exact: true })).toBeVisible();
  await reloaded.getByRole('button', { name: /^Archived \(1\)/ }).click();
  const retained = reloaded.getByRole('row', { name: 'library-original library actions' });
  await expect(retained).toContainText('On this device');
  const reopened = context.waitForEvent('page');
  await retained.getByRole('button', { name: 'Open file', exact: true }).click();
  const retainedTab = await reopened;
  await expect(retainedTab).toHaveURL(/^blob:/);
  await expect(retainedTab.locator('body')).toHaveText(original);
  await retainedTab.close();
  await reloaded.getByRole('button', { name: 'Back to horse', exact: true }).click();
  await expect(reloaded).toHaveURL(new RegExp(`/horses/${libraryHorseId}$`));
  await reloaded.close();
});

for (const conflict of ['cross-file', 'single-file'] as const) {
  for (const surface of ['drawer', 'documents'] as const) {
    test(`mixed valid and ${conflict} identity conflicts prioritize review from the ${surface}`, async ({ page }) => {
      await bootstrapWorkspace(page);
      const sourceText = (name: string, registration: string) =>
        `CERTIFICATE OF REGISTRATION\nRegistered Name: ${name}\nRegistration Number: ${registration}`;
      const sources =
        conflict === 'cross-file'
          ? [
              ['good-source.txt', sourceText('GOOD HORSE', '9990001')],
              ['conflict-one.txt', sourceText('CONFLICT HORSE', '9990002')],
              ['conflict-two.txt', sourceText('CONFLICT HORSE', '9990003')],
            ]
          : [
              ['good-source.txt', sourceText('GOOD HORSE', '9990001')],
              [
                'conflicting-subjects.txt',
                `${sourceText('BLUE MOON', '1234567')}\nRegistered Name: RED SUN\nRegistration Number: 7654321`,
              ],
            ];
      const files = sources.map(([name, text]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) }));
      if (surface === 'drawer') {
        await page.getByRole('button', { name: 'Create', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Upload Document' }).click();
        const upload = page.getByRole('dialog', { name: 'Upload Document' });
        await upload.locator('input[type="file"]').setInputFiles(files);
        await upload.getByRole('checkbox').check();
        await upload.getByRole('button', { name: 'Upload for review' }).click();
      } else {
        await page.evaluate(() => {
          window.history.pushState({}, '', '/app/documents?stage=Upload');
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        await page.locator('#documents-intake input[type="file"]').setInputFiles(files);
        await page.getByRole('button', { name: 'Review only', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Create horse profiles', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Add docs', exact: true }).click();
      }
      await expect(page).toHaveURL(/\/app\/documents(?:\?|$)/);
      await expect(page.getByRole('tab', { name: /^3\. Review/ })).toHaveAttribute('aria-selected', 'true');
      const heldNames = conflict === 'cross-file' ? ['conflict-one', 'conflict-two'] : ['conflicting-subjects'];
      for (const name of heldNames) {
        await expect(page.getByRole('group', { name: `${name} review actions` })).toBeVisible();
      }
      const saved = await page.evaluate(async () => {
        const modulePath = '/src/store/useXbarStore.ts';
        const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
        const state = useXbarStore.getState();
        return {
          horseNames: state.horses.map((horse: { name: string }) => horse.name),
          documentCount: state.documents.length,
          held: state.documents
            .filter(
              (document: { horseId?: string; state: string }) => !document.horseId && document.state === 'Needs Review',
            )
            .map((document: { horseId?: string; state: string }) => ({
              horseId: document.horseId ?? '',
              state: document.state,
            })),
          originalsRetained: state.documents.every((document: { localFileKey?: string }) =>
            Boolean(document.localFileKey),
          ),
        };
      });
      expect(saved).toEqual({
        horseNames: ['GOOD HORSE'],
        documentCount: files.length,
        held: heldNames.map(() => ({ horseId: '', state: 'Needs Review' })),
        originalsRetained: true,
      });
    });
  }
}

test('unknown microchip text allows facts and approval while preserving the recorded identifier', async ({ page }) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Chip Review Horse');
  const horseId = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const horse = useXbarStore.getState().horses[0];
    useXbarStore.setState({ horses: [{ ...horse, color: '', microchipId: '982000123456789' }] });
    return horse.id as string;
  });
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await drawer.locator('input[type="file"]').setInputFiles({
    name: 'unknown-chip-source.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      'CERTIFICATE OF REGISTRATION\nRegistered Name: CHIP REVIEW HORSE\nColor: Bay\nMicrochip: UNKNOWN\nSire: UNKNOWN\nDam: Pending',
    ),
  });
  await drawer.locator('select').first().selectOption(horseId);
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  await expect(page).toHaveURL(/\/app\/documents(?:\?|$)/);
  await expect(page.getByRole('tab', { name: /^3\. Review/ })).toHaveAttribute('aria-selected', 'true');
  const actions = page.getByRole('group', { name: 'unknown-chip-source review actions' });
  await actions.getByRole('button', { name: 'Apply facts', exact: true }).click();
  await expect(page.getByText('Facts applied to record', { exact: true })).toBeVisible();
  await actions.getByRole('button', { name: 'Approve', exact: true }).click();
  const saved = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const state = useXbarStore.getState();
    return {
      color: state.horses[0].color,
      chip: state.horses[0].microchipId,
      sire: state.horses[0].bloodline.sire,
      dam: state.horses[0].bloodline.dam,
      documentState: state.documents[0].state,
      sourceRetained: Boolean(state.documents[0].localFileKey),
    };
  });
  expect(saved).toEqual({
    color: 'Bay',
    chip: '982000123456789',
    sire: '',
    dam: '',
    documentState: 'Ready',
    sourceRetained: true,
  });
});

test('a second chip in a source list blocks facts and approval without altering the horse', async ({ page }) => {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Chip List Horse');
  const horseId = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const horse = useXbarStore.getState().horses[0];
    useXbarStore.setState({ horses: [{ ...horse, color: '', microchipId: '900123456789012' }] });
    return horse.id as string;
  });
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const drawer = page.getByRole('dialog', { name: 'Upload Document' });
  await drawer.locator('input[type="file"]').setInputFiles({
    name: 'chip-list-source.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      'CERTIFICATE OF REGISTRATION\nRegistered Name: CHIP LIST HORSE\nColor: Bay\nMicrochip scanned: 900123456789012, 900123456789099',
    ),
  });
  await drawer.locator('select').first().selectOption(horseId);
  await drawer.getByRole('button', { name: 'Upload for review' }).click();
  const actions = page.getByRole('group', { name: 'chip-list-source review actions' });
  await expect(actions).toBeVisible();
  const initialState = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    return useXbarStore.getState().documents[0].state;
  });
  // No tentative attachment is safe when a source identifies two horses.
  expect(initialState).toBe('Needs Review');
  await expect(actions.locator('select')).toHaveValue('');
  await actions.locator('select').selectOption(horseId);
  await actions.getByRole('button', { name: 'Apply facts', exact: true }).click();
  await expect(
    page.getByText('The source microchip conflicts with this horse. Review the original and correct the record.', {
      exact: true,
    }),
  ).toBeVisible();
  await actions.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByText('Approval blocked', { exact: true })).toBeVisible();
  await expect(actions).toBeVisible();
  const saved = await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const state = useXbarStore.getState();
    return { color: state.horses[0].color, chip: state.horses[0].microchipId, documentState: state.documents[0].state };
  });
  expect(saved).toEqual({ color: '', chip: '900123456789012', documentState: initialState });
});

async function readyLocalPacketWizard(page: Page, logo = '') {
  await bootstrapWorkspace(page);
  await seedHorse(page, 'Branded Packet Horse');
  await page.evaluate(async (logo) => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const reviewPath = '/src/lib/ownershipDocumentReview.ts';
    const { ownershipDocumentReviewKey } = await import(/* @vite-ignore */ reviewPath);
    const state = useXbarStore.getState();
    const horse = state.horses[0];
    const now = new Date().toISOString();
    const specs = [
      ['bill_of_sale', 'Bill of sale', 'Bill of Sale', 'Bill of sale. Buyer signature.'],
      ['registration_certificate', 'Registration certificate', 'Registration', 'Certificate of registration.'],
      ['transfer_form', 'Signed transfer form', 'Transfer Packet', 'Transfer of ownership. Buyer signature.'],
      ['signature_page', 'Signature page', 'Ownership Memo', 'Ownership memo. Seller signature.'],
    ];
    const documents = specs.map(([kind, label, type, text]) => ({
      id: `packet-proof-${kind}`,
      horseId: horse.id,
      title: label,
      type,
      state: 'Ready',
      source: 'Manual Upload',
      uploadedAt: now,
      uploadedBy: 'Synthetic reviewer',
      confidence: 1,
      duplicateRisk: 'Low',
      entities: { horseName: horse.name },
      extractedTextPreview: `${text}\nRegistered Name: ${horse.name}`,
      tags: [],
      localFileKey: `synthetic-${kind}`,
    }));
    useXbarStore.setState({
      workspaceProfile: { ...state.workspaceProfile, packetLogoDataUrl: logo },
      horses: [{ ...horse, sale: { ...horse.sale, askPrice: 12000 } }],
      documents,
      ownershipRecords: [
        {
          id: 'packet-ownership',
          horseId: horse.id,
          legalOwner: 'Synthetic Ranch',
          transferStatus: 'Clear',
          pendingDocuments: [],
          confidence: 100,
          complianceDeadline: '',
          auditTrail: [],
          proofRequirements: specs.map(([kind, label]) => ({
            id: `proof-${kind}`,
            kind,
            label,
            status: 'verified',
            documentId: `packet-proof-${kind}`,
            verifiedBy: 'Synthetic reviewer',
            verifiedAt: now,
            reviewAttestedAt: now,
            reviewedSourceKey: ownershipDocumentReviewKey(
              documents.find((document) => document.id === `packet-proof-${kind}`),
            ),
          })),
        },
      ],
    });
    useXbarStore.getState().applySubscriptionTier('Professional');
  }, logo);
  await page.getByRole('link', { name: 'Sale Packets', exact: true }).click();
  await page
    .locator('.xs-mrow')
    .filter({ hasText: 'Branded Packet Horse' })
    .getByRole('button', { name: 'Build packet' })
    .click();
  const wizard = page.getByRole('dialog', { name: 'Sale packet generator' });
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await wizard.getByRole('checkbox', { name: /No current Coggins/ }).check();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  return wizard;
}
async function packetPersistenceCounts(page: Page) {
  return page.evaluate(async () => {
    const storePath = '/src/store/useXbarStore.ts';
    const vaultPath = '/src/lib/localFileVault.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ storePath);
    const { listLocalFiles } = await import(/* @vite-ignore */ vaultPath);
    return { builds: useXbarStore.getState().salePacketBuilds.length, files: (await listLocalFiles()).length };
  });
}

test('invalid restored ranch raster fails before any local packet record or file is saved', async ({ page }) => {
  const logo =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAACElEQVR4nAMAAAAAAUgGidIAAAAASUVORK5CYII=';
  const wizard = await readyLocalPacketWizard(page, logo);
  const before = await packetPersistenceCounts(page);
  await wizard.getByRole('button', { name: 'Generate sale packet' }).click();
  await expect(wizard.getByRole('alert')).toContainText('logo could not be decoded');
  expect(await packetPersistenceCounts(page)).toEqual(before);
});

test('a workspace round trip during raster validation cannot persist an old packet', async ({ page }) => {
  await page.route('**/api/_lib/packet-branding-raster.js*', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: 'export async function validatePacketLogoRaster() { await new Promise(resolve => { window.releasePacketLogo = resolve; }); return null; }',
    }),
  );
  const wizard = await readyLocalPacketWizard(page);
  const before = await packetPersistenceCounts(page);
  await wizard.getByRole('button', { name: 'Generate sale packet' }).click();
  await expect
    .poll(() =>
      page.evaluate(() => typeof (window as typeof window & { releasePacketLogo?: () => void }).releasePacketLogo),
    )
    .toBe('function');
  await page.evaluate(async () => {
    const cloudPath = '/src/store/useCloudStore.ts';
    const { useCloudStore } = await import(/* @vite-ignore */ cloudPath);
    useCloudStore.setState({ workspaceId: 'other-ranch' });
    useCloudStore.setState({ workspaceId: null });
    (window as typeof window & { releasePacketLogo?: () => void }).releasePacketLogo?.();
  });
  await expect(wizard.getByRole('alert')).toContainText('changed');
  await expect(wizard.getByRole('button', { name: 'Retry sale packet' })).toBeEnabled();
  expect(await packetPersistenceCounts(page)).toEqual(before);
});

test('mobile setup error stays recoverable through Back and first-horse reload', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('xbar-command-center-entry', 'true'));
  await page.goto('/app/setup');
  await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
  const error = page.locator('.clean-form-error[role="alert"]');
  await expect(error).toContainText('Business name and ranch name are required');
  await expect(error).toBeFocused();
  await expect(error).toBeInViewport();
  await page.getByPlaceholder('XBAR LLC').fill('Patient Rider LLC');
  await page.getByPlaceholder('Primary Ranch').fill('Patient Ranch');
  await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/app/horses');
  await expect(page).toHaveURL(/\/app\/horses$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/app$/);
  await page.getByRole('button', { name: 'Add your first horse', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Add a horse', exact: true })).toBeVisible();
  await page.getByLabel('Registered name', { exact: true }).fill('Patient First Horse');
  await page.getByLabel('Barn name', { exact: true }).fill('Patient');
  await expect(page.getByLabel('Legal owner', { exact: true })).toHaveValue('Patient Ranch');
  await expect(page.getByLabel('Owner entity', { exact: true })).toHaveValue('Patient Rider LLC');
  await page.getByRole('button', { name: 'Create horse record', exact: true }).click();
  await expect(page).toHaveURL(/\/horses\/[^/]+$/);
  const saved = await page.evaluate(async () => {
    const path = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ path);
    const horses = useXbarStore.getState().horses;
    return { id: horses[0]?.id, name: horses[0]?.name, count: horses.length };
  });
  expect(saved).toMatchObject({ name: 'PATIENT FIRST HORSE', count: 1 });
  expect(saved.id).toBeTruthy();
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const path = '/src/store/useXbarStore.ts';
        const { useXbarStore } = await import(/* @vite-ignore */ path);
        const horses = useXbarStore.getState().horses;
        return { id: horses[0]?.id, name: horses[0]?.name, count: horses.length };
      }),
    )
    .toEqual(saved);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('paperwork review holds mixed PDFs and wrong chips, flags duplicates and saves a checked date', async ({
  page,
  context,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await bootstrapWorkspace(page);
  await seedHorse(page, 'DESERT DAISY');
  await seedHorse(page, 'DESERT DAISY II');
  await page.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const state = useXbarStore.getState();
    for (const horse of state.horses) {
      const first = horse.name === 'DESERT DAISY';
      const update = state.updateHorse(horse.id, {
        registrationNumber: first ? '7001111' : '7002222',
        microchipId: first ? '985000000000001' : '985000000000002',
      });
      if (!update.ok) throw new Error(update.message);
    }
  });
  const pdf = async (name: string, sources: string[]) => {
    const file = await PDFDocument.create();
    for (const source of sources) file.addPage().drawText(source, { x: 40, y: 760, size: 15, lineHeight: 22 });
    return { name: name + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await file.save()) };
  };
  const regA =
    'CERTIFICATE OF REGISTRATION\nRegistered Name: DESERT DAISY\nRegistration Number: 7001111\nMicrochip: 985000000000001\nDam: MERCY';
  const regB =
    'CERTIFICATE OF REGISTRATION\nRegistered Name: DESERT DAISY II\nRegistration Number: 7002222\nMicrochip: 985000000000002';
  const registration = await pdf('registration', [regA]);
  const batch = [
    registration,
    { ...registration, name: 'renamed-copy.pdf' },
    await pdf('mixed', [regA, regB]),
    await pdf('wrong-chip', [regA.replace('985000000000001', '985000000000002')]),
    await pdf('coggins', [
      'Equine Infectious Anemia Test Chart\nHorse Name: DESERT DAISY\nRegistration Number: 7001111\nDate blood drawn: unclear\nTest Date: 12/17/2026\nIssued: 12/18/2026',
    ]),
    await pdf('health', [
      'Certificate of Veterinary Inspection\nHorse Name: DESERT DAISY II\nRegistration Number: 7002222\nExam Date: 12/12/2026',
    ]),
  ];
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Upload Document' }).click();
  const upload = page.getByRole('dialog', { name: 'Upload Document' });
  await upload.locator('input[type="file"]').setInputFiles(batch);
  await upload.getByRole('checkbox').uncheck();
  await upload.getByRole('button', { name: 'Upload for review' }).click();
  const row = (name: string) => page.getByRole('group', { name: name + ' review actions', exact: true });
  await expect(row('registration')).toBeVisible({ timeout: 30000 });
  await expect(row('mixed').locator('select')).toHaveValue('');
  await expect(row('wrong-chip').locator('select')).toHaveValue('');
  await expect(row('renamed-copy')).toContainText('Identical file bytes');
  await row('mixed').locator('summary').click();
  await expect(row('mixed')).toContainText('Page 2');
  await expect(row('mixed')).toContainText('7002222');
  await expect(row('mixed')).toContainText('Conflicting horse identities');
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15000 });
  await row('mixed').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('mixed-horse-review.png') });
  await row('mixed').locator('summary').click();
  await row('coggins').locator('summary').click();
  const date = row('coggins').getByLabel('Collection date');
  await expect(date).toHaveValue('');
  await expect(row('coggins').getByLabel('Issue date')).toHaveValue('2026-12-18');
  await date.fill('2026-12-15');
  await expect(row('coggins')).toContainText('Seller correction');
  await date.evaluate((field) => field.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.screenshot({ path: testInfo.outputPath('coggins-correction.png') });
  await row('coggins').getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(row('coggins')).toHaveCount(0);
  await row('health').getByRole('button', { name: 'Approve', exact: true }).click();
  await row('registration').getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(row('registration')).toHaveCount(0);
  const restored = await context.newPage();
  await restored.goto('/app/documents?stage=Review');
  await expect(restored.getByRole('group', { name: 'mixed review actions' })).toBeVisible();
  const saved = await restored.evaluate(async () => {
    const modulePath = '/src/store/useXbarStore.ts';
    const { useXbarStore } = await import(/* @vite-ignore */ modulePath);
    const state = useXbarStore.getState();
    return Object.fromEntries(
      state.documents.map(
        (document: {
          title: string;
          horseId?: string;
          state: string;
          localFileKey?: string;
          entities: { collectionDate?: string };
          type: string;
        }) => [
          document.title,
          [
            state.horses.find((horse: { id: string }) => horse.id === document.horseId)?.name ?? '',
            document.state,
            document.entities.collectionDate ?? '',
            Boolean(document.localFileKey),
            document.type,
          ],
        ],
      ),
    );
  });
  expect(saved).toMatchObject({
    registration: ['DESERT DAISY', 'Ready', '', true, 'Registration'],
    mixed: ['', 'Needs Review', '', true, 'Registration'],
    'wrong-chip': ['', 'Needs Review', '', true, 'Registration'],
    coggins: ['DESERT DAISY', 'Ready', '2026-12-15', true, 'Coggins'],
    health: ['DESERT DAISY II', 'Ready', '', true, 'Vet Record'],
  });
  await restored.close();
});
