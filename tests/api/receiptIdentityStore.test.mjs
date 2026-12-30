import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (/\/cloudWorkspace(?:\.ts|\.js)?$/.test(specifier)) {
      const original = next(specifier, context).url;
      const source = `export * from ${JSON.stringify(`${original}?receipt-original`)};
        export const uploadDocumentAssetToCloud = (...args) => globalThis.__receiptUpload(...args);`;
      return { url: `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

const { createEmptyWorkspaceState } = await import('../../src/store/xbarStoreHelpers.ts');
const { useXbarStore } = await import('../../src/store/useXbarStore.ts');
const { useCloudStore } = await import('../../src/store/useCloudStore.ts');
const { installFakeIndexedDb } = await import('../helpers/fakeIndexedDb.ts');
const { listLocalFiles, readLocalFile } = await import('../../src/lib/localFileVault.ts');
await new Promise((done) => setImmediate(done));
useXbarStore.persist.setOptions({ storage: { getItem: () => null, setItem() {}, removeItem() {} } });

const input = () => ({
  title: 'Synthetic feed receipt',
  category: 'Feed',
  vendor: 'Synthetic supplier',
  amount: 25,
  receiptDate: '2026-11-07',
  uploadedBy: 'Synthetic',
  notes: '',
  file: new File(['receipt bytes'], 'receipt.txt', { type: 'text/plain' }),
});
const identity = (userId = 'user-a', workspaceId = 'workspace-a') => {
  useCloudStore.setState({
    session: userId ? { user: { id: userId } } : null,
    workspaceId,
    workspaceRole: 'Admin',
    workspaceReady: true,
    autosaveReady: true,
    autosaveUnlocked: true,
  });
};
beforeEach((context) => {
  // Successful cloud writes require an installed workspace, including its
  // browser-local ownership marker. Keep the fake scoped to this test.
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  globalThis.__receiptOwner = 'workspace-a';
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: { getItem: (key) => (key === 'xbar-records-owner' ? globalThis.__receiptOwner : null) } },
  });
  context.after(() => {
    delete globalThis.__receiptOwner;
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
    else delete globalThis.window;
  });
  identity();
  useXbarStore.setState({ ...createEmptyWorkspaceState(), currentRole: 'Admin' });
  globalThis.__receiptUpload = async () => ({ storagePath: 'workspace-a/original.txt' });
});

for (const [name, change] of [
  ['sync locked', () => useCloudStore.setState({ autosaveUnlocked: false })],
  ['workspace switch', () => identity('user-a', 'workspace-b')],
  ['account switch', () => identity('user-b', 'workspace-a')],
  ['sign out', () => identity('', null)],
  ['role loss', () => useXbarStore.setState({ currentRole: 'Medical Lead' })],
  ['server role loss', () => useCloudStore.setState({ workspaceRole: 'Viewer' })],
])
  test(`receipt ${name} during cloud upload cannot modify replacement records`, async () => {
    globalThis.__receiptUpload = async () => {
      change();
      return { storagePath: 'workspace-a/original.txt' };
    };
    const before = useXbarStore.getState().subscription.usage.storageUsedGb;
    const result = await useXbarStore.getState().addExpenseReceipt(input());
    assert.equal(result.ok, false);
    assert.equal(useXbarStore.getState().expenseReceipts.length, 0);
    assert.equal(useXbarStore.getState().subscription.usage.storageUsedGb, before);
  });

test('a removed horse cannot receive a receipt from an already running upload', async () => {
  useXbarStore.setState({ horses: [{ id: 'horse-a' }] });
  globalThis.__receiptUpload = async () => {
    useXbarStore.setState({ horses: [] });
    return { storagePath: 'workspace-a/original.txt' };
  };
  assert.equal((await useXbarStore.getState().addExpenseReceipt({ ...input(), horseId: 'horse-a' })).ok, false);
  assert.equal(useXbarStore.getState().expenseReceipts.length, 0);
});

test('records belonging to another workspace refuse a receipt before upload', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let calls = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: { getItem: () => 'workspace-b' } },
  });
  globalThis.__receiptUpload = async () => {
    calls++;
    return { storagePath: 'workspace-a/original.txt' };
  };
  try {
    assert.equal((await useXbarStore.getState().addExpenseReceipt(input())).ok, false);
    assert.equal(calls, 0);
    assert.equal(useXbarStore.getState().expenseReceipts.length, 0);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  }
});

test('receipt passes its original identity into the cloud storage authorization fence', async () => {
  let uploaded;
  globalThis.__receiptUpload = async (params) => {
    uploaded = params;
    return { storagePath: 'workspace-a/original.txt' };
  };
  assert.equal((await useXbarStore.getState().addExpenseReceipt(input())).ok, true);
  assert.deepEqual(uploaded.expectedIdentity, { userId: 'user-a', workspaceId: 'workspace-a' });
  assert.equal(useXbarStore.getState().expenseReceipts.length, 1);
  assert.equal(useXbarStore.getState().expenseReceipts[0].storagePath, 'workspace-a/original.txt');
});

test('a refused cloud upload after switching workspace never files the receipt in the new local vault', async () => {
  const restore = installFakeIndexedDb();
  try {
    globalThis.__receiptUpload = async () => {
      identity('user-a', 'workspace-b');
      return null;
    };
    assert.equal((await useXbarStore.getState().addExpenseReceipt(input())).ok, false);
    assert.equal((await listLocalFiles()).length, 0);
    assert.equal(useXbarStore.getState().expenseReceipts.length, 0);
  } finally {
    restore();
  }
});

test('workspace change during device persistence retains original-owner bytes without committing into the new workspace', async () => {
  const restore = installFakeIndexedDb({
    failWrites: () => {
      identity('user-a', 'workspace-b');
      return false;
    },
  });
  try {
    globalThis.__receiptUpload = async () => null;
    assert.equal((await useXbarStore.getState().addExpenseReceipt(input())).ok, false);
    const files = await listLocalFiles();
    assert.equal(files.length, 1);
    assert.equal(files[0].workspaceId, 'workspace-a');
    assert.equal(await (await readLocalFile(files[0].key)).blob.text(), 'receipt bytes');
    assert.equal(useXbarStore.getState().expenseReceipts.length, 0);
  } finally {
    restore();
  }
});

test('unchanged local identity keeps the original receipt readable and records exactly once', async () => {
  const restore = installFakeIndexedDb();
  try {
    identity('', null);
    globalThis.__receiptOwner = 'local';
    globalThis.__receiptUpload = async () => null;
    assert.equal((await useXbarStore.getState().addExpenseReceipt(input())).ok, true);
    const [receipt] = useXbarStore.getState().expenseReceipts;
    assert.equal(useXbarStore.getState().expenseReceipts.length, 1);
    const file = await readLocalFile(receipt.localFileKey);
    assert.equal(file.workspaceId, 'local');
    assert.equal(await file.blob.text(), 'receipt bytes');
  } finally {
    restore();
  }
});

test('unsettled cloud records block bills and receipts before upload', async () => {
  let uploads = 0;
  globalThis.__receiptUpload = async () => {
    uploads++;
    return null;
  };
  const bill = { ...input(), receiptDate: '2020-01-01', billDueOn: '2020-01-02' };
  for (const key of ['workspaceReady', 'autosaveReady', 'autosaveUnlocked']) {
    useCloudStore.setState({ [key]: false });
    assert.equal((await useXbarStore.getState().addExpenseReceipt(bill)).ok, false);
    identity();
  }
  globalThis.__receiptOwner = '';
  assert.equal((await useXbarStore.getState().addExpenseReceipt(bill)).ok, false);
  assert.equal((await useXbarStore.getState().addExpenseReceipt(input())).ok, false);
  assert.equal(uploads, 0);
});

test('duplicate bills or a matching receipt need a separate purchase confirmation', async () => {
  const bill = { ...input(), file: null, receiptDate: '2020-01-01', billDueOn: '2020-01-02' };
  const add = useXbarStore.getState().addExpenseReceipt;
  const results = await Promise.all([add(bill), add(bill)]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  const first = useXbarStore.getState().expenseReceipts[0];
  const match = await add({ ...bill, billDueOn: undefined, vendor: '  SYNTHETIC Supplier ' });
  assert.equal(match.ok, false);
  assert.equal(match.matchingReceiptId, first.id);
  assert.equal((await add({ ...bill, distinctFromReceiptId: first.id })).ok, true);
  assert.equal((await add({ ...bill, distinctFromReceiptId: first.id })).ok, false);
  assert.equal(useXbarStore.getState().expenseReceipts.length, 2);
});
