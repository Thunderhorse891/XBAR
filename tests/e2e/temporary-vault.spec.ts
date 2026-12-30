import { expect, test } from '@playwright/test';

test('a browser refusing blobs can reopen original bytes, preserve ownership and restore a safe copy', async ({
  page,
}) => {
  await page.goto('/app/setup');
  const key = await page.evaluate(async () => {
    const modulePath = '/src/lib/localFileVault.ts';
    const { storeLocalFile, localFilesMayBeTemporary } = await import(modulePath);
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (record, ...rest) {
      if (this.name === 'files' && record.blob instanceof Blob)
        throw new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError');
      return put.call(this, record, ...rest);
    };
    const source = new File([new Uint8Array([0, 1, 127, 128, 255])], 'test.bin', { type: 'application/octet-stream' });
    const id = await storeLocalFile(source, source.name, source.type, 'qa-only');
    if (!localFilesMayBeTemporary()) throw new Error('Temporary storage notice missing');
    return id;
  });
  await page.reload();
  const saved = await page.evaluate(async (id) => {
    const modulePath = '/src/lib/localFileVault.ts';
    const { readLocalFile, exportLocalFiles, importLocalFiles, listLocalFiles } = await import(modulePath);
    const file = await readLocalFile(id);
    const wrongOwner = await exportLocalFiles([id], 'other-workspace');
    const backup = await exportLocalFiles([id], 'qa-only');
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (record, ...rest) {
      if (this.name === 'files' && record.blob instanceof Blob)
        throw new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError');
      return add.call(this, record, ...rest);
    };
    const restore = await importLocalFiles(backup.files, { workspaceId: 'qa-only', freshKeys: true });
    const copy = await readLocalFile(restore.remapped[id]);
    return {
      bytes: [...new Uint8Array(await file.blob.arrayBuffer())],
      type: file.blob.type,
      workspace: file.workspaceId,
      leaked: wrongOwner.files.length,
      count: (await listLocalFiles()).length,
      safe: copy.generated === false && copy.key !== id,
      restored: [...new Uint8Array(await copy.blob.arrayBuffer())],
    };
  }, key);
  expect(saved).toEqual({
    bytes: [0, 1, 127, 128, 255],
    type: 'application/octet-stream',
    workspace: 'qa-only',
    leaked: 0,
    count: 2,
    safe: true,
    restored: [0, 1, 127, 128, 255],
  });
});

test('an unrelated storage error never triggers a second write or returns a key', async ({ page }) => {
  await page.goto('/app/setup');
  const attempts = await page.evaluate(async () => {
    const modulePath = '/src/lib/localFileVault.ts';
    const { storeLocalFile } = await import(modulePath);
    let count = 0;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (record, ...rest) {
      if (this.name !== 'files') return put.call(this, record, ...rest);
      count++;
      throw new DOMException('No storage available', 'QuotaExceededError');
    };
    try {
      await storeLocalFile(new Blob(['test']), 'qa.txt', 'text/plain', 'qa-only');
      throw new Error('Storage failure incorrectly acknowledged');
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'QuotaExceededError')) throw error;
    }
    return count;
  });
  expect(attempts).toBe(1);
});
