import { expect, test, type Page, type Route } from '@playwright/test';
import type { DocumentRecord } from '../../src/types/xbar.js';

// Production store, IndexedDB, Supabase SDK and HTTP serialization. Auth and
// remote Storage/row responses are synthetic; no hosted integration is claimed.
const workspace = '11111111-1111-4111-8111-111111111111';
const original = 'Synthetic Coggins\nHorse: RED MOON\nCollection date: 2026-12-15\n';

async function openIsolatedPage(page: Page) {
  await page.route('**/t4-sandbox', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Synthetic reload test</title>' }),
  );
  await page.goto('/t4-sandbox');
}

async function connect(page: Page) {
  await page.evaluate(async (workspaceId) => {
    const moduleAt = (path: string) => import(/* @vite-ignore */ path);
    const { useXbarStore } = await moduleAt('/src/store/useXbarStore.ts');
    await useXbarStore.persist.rehydrate();
    const { useCloudStore } = await moduleAt('/src/store/useCloudStore.ts');
    const { rememberRecordsOwner } = await moduleAt('/src/lib/recordsOwner.ts');
    const { supabaseConfig } = await moduleAt('/src/lib/platformConfig.ts');
    const { getSupabaseClient } = await moduleAt('/src/lib/supabaseClient.ts');
    Object.assign(supabaseConfig, { url: location.origin, anonKey: 'synthetic', relationalSyncEnabled: true });
    const client = getSupabaseClient();
    const session = { user: { id: 'synthetic-user' }, access_token: 'synthetic-access' };
    client.auth.getSession = async () => ({ data: { session }, error: null });
    rememberRecordsOwner(workspaceId);
    useCloudStore.setState({
      status: 'signed-in',
      session,
      workspaceId,
      workspaceReady: true,
      workspaceRole: 'Admin',
      autosaveReady: true,
      autosaveUnlocked: true,
    });
    useXbarStore.setState({ currentRole: 'Admin' });
  }, workspace);
}

for (const landed of [false, true]) {
  test(`reloading ${landed ? 'after Storage receives bytes' : 'mid-transfer'} resumes the same original`, async ({
    page,
    browser,
  }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    let interrupted = false;
    const writes: string[] = [];
    const objects = new Map<string, Buffer>();
    const storage = async (route: Route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.split('/horse-documents/')[1];
      expect(request.headers().authorization).toBe('Bearer synthetic-access');
      if (request.method() === 'POST') {
        writes.push(path);
        expect(request.headers()['x-upsert']).toBe('false');
        if (landed || interrupted) {
          const data = await new Response(new Uint8Array(request.postDataBuffer()!), {
            headers: { 'Content-Type': request.headers()['content-type'] },
          }).formData();
          const file = data.get('') as File;
          objects.set(path, Buffer.from(await file.arrayBuffer()));
        }
        if (!interrupted) {
          interrupted = true;
          // Hold this request open. Reload destroys its JS context before
          // Storage can acknowledge it, whether or not the bytes were written.
          return;
        }
        return route.fulfill({ json: { Key: `horse-documents/${path}`, Id: 'synthetic' } });
      }
      return objects.has(path)
        ? route.fulfill({ body: objects.get(path), contentType: 'text/plain' })
        : route.fulfill({ status: 404, json: { statusCode: '404', error: 'not_found', message: 'Object not found' } });
    };
    await page.route('**/storage/v1/object/**', storage);
    await page.route('**/rest/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/workspaces')) return route.fulfill({ json: [{ id: workspace }] });
      if (path.endsWith('/xbar_workspace_storage_bytes')) return route.fulfill({ json: 0 });
      if (path.endsWith('/documents')) {
        const rows = await page.evaluate(async () => {
          const path = '/src/store/useXbarStore.ts';
          const { useXbarStore } = await import(/* @vite-ignore */ path);
          return useXbarStore.getState().documents.map((d: DocumentRecord) => ({ document_id: d.id, payload: d }));
        });
        return route.fulfill({ json: rows });
      }
      return route.abort();
    });
    await openIsolatedPage(page);
    await connect(page);
    await page.evaluate(async (text) => {
      const path = '/src/store/useXbarStore.ts';
      const { useXbarStore } = await import(/* @vite-ignore */ path);
      void useXbarStore.getState().createDocumentIntake({
        files: [new File([text], 'synthetic-coggins.txt', { type: 'text/plain' })],
        source: 'Manual Upload',
        uploadedBy: 'Synthetic QA',
      });
    }, original);
    await expect.poll(() => interrupted).toBe(true);
    await page.reload();
    await connect(page);
    const recovered = await page.evaluate(async () => {
      const moduleAt = (path: string) => import(/* @vite-ignore */ path);
      const { useXbarStore } = await moduleAt('/src/store/useXbarStore.ts');
      const { listLocalFiles } = await moduleAt('/src/lib/localFileVault.ts');
      const staged = await listLocalFiles();
      const result = await useXbarStore.getState().retryDocumentUpload(staged[0].key);
      const docs = useXbarStore.getState().documents;
      return {
        confirmed: result.cloudSaved,
        count: docs.length,
        path: docs[0]?.storagePath,
        sameId: docs[0]?.id === staged[0].pendingUpload.documentId,
        pending: (await listLocalFiles()).length,
      };
    });
    expect(recovered).toEqual({ confirmed: true, count: 1, path: writes[0], sameId: true, pending: 0 });
    expect(writes).toHaveLength(landed ? 1 : 2);
    expect(new Set(writes).size).toBe(1);
    expect(objects.size).toBe(1);
    const fresh = await browser.newContext();
    try {
      const viewer = await fresh.newPage();
      await viewer.route('**/storage/v1/object/**', storage);
      await openIsolatedPage(viewer);
      await connect(viewer);
      const downloaded = await viewer.evaluate(async (key) => {
        const path = '/src/lib/supabaseClient.ts';
        const { getSupabaseClient } = await import(/* @vite-ignore */ path);
        const { data, error } = await getSupabaseClient()
          .storage.from('horse-documents')
          .download(key, {}, { cache: 'no-store' });
        if (error) throw error;
        return Array.from(new Uint8Array(await data.arrayBuffer()));
      }, recovered.path);
      expect(downloaded).toEqual([...Buffer.from(original)]);
      await testInfo.attach('Synthetic Storage recovery', {
        contentType: 'application/json',
        body: JSON.stringify({
          landed,
          uniqueObjects: objects.size,
          savedRows: recovered.count,
          pending: recovered.pending,
          matchedBytes: downloaded.length,
        }),
      });
    } finally {
      await fresh.close();
    }
  });
}
