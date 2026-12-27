import { packetSandbox } from './fixtures/packetSandbox.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildServerSaleCredential } from '../../api/_lib/sale-credential.js';
import { approvedCopy, buyerPdf, packetOptions } from '../../api/_lib/approved-packet.js';
import { PDFDocument } from 'pdf-lib';

const privateText = 'HIDDEN-CONTACT-555';
const packetId = 'packet-123';
function fixture() {
  const horse = { name: 'Blue Moon', breed: 'Quarter Horse', registrationNumber: '001100', microchip: privateText };
  const documents = [
    {
      document_id: 'doc1',
      document_type: 'Coggins',
      title: privateText,
      extracted_data: { collectionDate: '2026-12-15', raw: privateText },
      horse_id: 'horse-a',
      state: 'Ready',
      payload: { summary: privateText },
      storage_path: 'w/original.pdf',
    },
  ];
  const seal = buildServerSaleCredential({
    packetId,
    horseId: 'horse-a',
    context: { horse, owner: { name: privateText } },
    documents,
    sealedAt: '2026-12-26',
  });
  return { packet_id: packetId, seal, documents, horse };
}
test('buyer receives only selected fields and rebuilt record copies, no source bytes, labels or hidden data', async () => {
  const data = fixture();
  const options = packetOptions(data);
  const copy = approvedCopy(options, ['breed'], [0]);
  assert.deepEqual(copy, {
    name: 'Blue Moon',
    fields: [{ label: 'Breed', value: 'Quarter Horse' }],
    records: [{ type: 'Coggins', dates: [{ label: 'Collected', value: '2026-12-15' }] }],
  });
  for (const denied of [privateText, '001100', 'doc1', 'horse-a', 'w/original.pdf'])
    assert(!JSON.stringify(copy).includes(denied));
  assert.throws(() => approvedCopy(options, ['microchip'], [0]));
  assert.throws(() => approvedCopy(options, [], [0, 0]));
  assert.throws(() => approvedCopy(options, [], [1]));
  assert.throws(() => approvedCopy(options, [], []));
  const pdf = await PDFDocument.load(await buyerPdf(copy));
  assert.equal(pdf.getPageCount(), 1);
  assert(!pdf.getTitle()?.includes(privateText));
  assert(!pdf.catalog.toString().includes('/EmbeddedFiles'));
});
test('review and evidence must still belong to this issued packet', () => {
  for (const change of [
    { state: 'Needs Review' },
    { horse_id: 'horse-b' },
    { needs_review: true },
    { duplicate_risk: 'Possible Duplicate' },
    { payload: { identityReviewRequired: true } },
    { document_id: 'another' },
    { storage_path: null },
    { extracted_data: { registrationNumber: '500' } },
  ]) {
    const data = fixture();
    Object.assign(data.documents[0], change);
    assert.throws(() => packetOptions(data), JSON.stringify(change));
  }
  const changed = fixture();
  changed.seal.payload += ' ';
  assert.throws(() => packetOptions(changed));
});

test('publishing keeps the buyer token on the intended app origin, including with stale domain settings', async () => {
  const { invoke, workspaceId } = packetSandbox();
  const seller = (body) => invoke({ workspaceId, ...body }, 'Bearer seller');
  const selection = { packetId: 'packet-a', records: [0], fields: [] };
  const preview = await seller({ ...selection, action: 'preview', output: 'page' });
  assert.equal(preview.status, 200);
  const keys = ['PUBLIC_APP_URL', 'VITE_PUBLIC_APP_URL', 'VERCEL_ENV', 'VERCEL_URL'];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const production = 'https://xbar-horse-management-app.vercel.app';
  try {
    for (const [settings, origin] of [
      [{}, production],
      [
        {
          VERCEL_ENV: 'production',
          PUBLIC_APP_URL: 'https://xbar.app',
          VITE_PUBLIC_APP_URL: 'https://WWW.XBAR.APP./app',
          VERCEL_URL: 'build-123.vercel.app',
        },
        production,
      ],
      [{ VERCEL_ENV: 'preview', VERCEL_URL: 'xbar-private-qa.vercel.app' }, 'https://xbar-private-qa.vercel.app'],
      [
        { PUBLIC_APP_URL: 'http://insecure.example', VITE_PUBLIC_APP_URL: 'https://qa.example/app' },
        'https://qa.example',
      ],
      [
        { PUBLIC_APP_URL: 'https://approved.example/app/', VITE_PUBLIC_APP_URL: 'https://other.example' },
        'https://approved.example',
      ],
    ]) {
      for (const key of keys) delete process.env[key];
      Object.assign(process.env, settings);
      const created = await seller({ ...selection, action: 'publish', approval: preview.body.approval });
      assert.equal(created.status, 201);
      const url = new URL(created.body.url);
      assert.equal(url.origin, origin);
      assert.equal(url.pathname, '/app/packet');
      assert.equal(url.search, '');
      assert.match(url.hash, /^#[A-Za-z0-9_-]{43}$/);
      const opened = await invoke({ action: 'open', token: url.hash.slice(1), output: 'page' });
      assert.deepEqual(opened.body.copy, preview.body.copy);
    }
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test('private buyer page, individual copies and full packet remain frozen, expire and revoke independently', async () => {
  const { invoke, rows, workspaceId, secret } = packetSandbox();
  const seller = (body) => invoke({ workspaceId, ...body }, 'Bearer seller');
  const select = { packetId: 'packet-a', records: [0], fields: ['breed'] };
  assert.equal(
    (await invoke({ workspaceId, action: 'options', packetId: select.packetId }, 'Bearer other-seller')).status,
    403,
  );
  const preview = await seller({ ...select, action: 'preview', output: 'page' });
  assert.equal(preview.status, 200);
  const publish = { ...select, action: 'publish', approval: preview.body.approval };
  const record = rows.documents.find((row) => row.document_id === 'coggins-a');
  record.extracted_data.collectionDate = '2026-12-14';
  assert.equal((await seller(publish)).status, 409);
  record.extracted_data.collectionDate = '2026-12-15';
  assert.equal((await seller({ ...publish, fields: ['registrationNumber'] })).status, 409);
  assert.equal((await seller({ ...publish, packetId: 'packet-b' })).status, 409);
  assert.equal(rows.private_packet_shares.length, 0);
  const first = await seller(publish);
  assert.equal(first.status, 201);
  const token = new URL(first.body.url).hash.slice(1);
  assert(!JSON.stringify(rows).includes(token));
  const open = (output, key = token) => invoke({ action: 'open', token: key, output });
  record.extracted_data.collectionDate = '2026-12-01';
  const page = await open('page');
  assert.deepEqual(page.body.copy, preview.body.copy);
  assert(!JSON.stringify(page.body).includes(secret));
  for (const output of ['page', 0, 'pdf']) {
    const response = await open(output);
    assert.equal(response.status, 200);
    assert.match(response.headers['Cache-Control'], /no-store/);
    if (output !== 'page') assert.equal(response.body.subarray(0, 5).toString(), '%PDF-');
  }
  assert.equal((await open(1)).status, 404);
  const second = { ...select, packetId: 'packet-b', fields: [] };
  const secondPreview = await seller({ ...second, action: 'preview', output: 'page' });
  const b = await seller({ ...second, action: 'publish', approval: secondPreview.body.approval });
  assert.equal(b.status, 201);
  const tokenB = new URL(b.body.url).hash.slice(1);
  const revoke = { action: 'revoke', id: first.body.id };
  assert.equal((await invoke({ ...revoke, workspaceId }, 'Bearer other-seller')).status, 403);
  rows.workspace_subscription_profiles[0].billing_state = 'Inactive';
  assert.equal((await seller(publish)).status, 403);
  assert.equal((await seller(revoke)).status, 200);
  assert.equal((await seller(revoke)).status, 404);
  for (const output of ['page', 0, 'pdf']) {
    assert.equal((await open(output)).status, 404);
    assert.equal((await open(output, tokenB)).status, 200);
  }
  assert.equal((await open('page', tokenB)).body.copy.name, 'Blue Moons');
  assert.deepEqual((await open('page', tokenB)).body.copy.fields, []);
  rows.private_packet_shares[1].expires_at = '2020-01-01';
  assert.equal((await open('pdf', tokenB)).status, 404);
});

for (const tier of ['Professional', 'Ranch Ops']) {
  test(tier + ' packet access is rechecked after status changes, including after approval', async () => {
    const { invoke, rows, workspaceId } = packetSandbox();
    const select = { workspaceId, packetId: 'packet-a', records: [0], fields: [] };
    const profile = rows.workspace_subscription_profiles[0];
    profile.tier = tier;
    const seller = (request) => invoke(request, 'Bearer seller');
    const preview = { ...select, action: 'preview', output: 'page' };
    const approved = await seller(preview);
    assert.equal(approved.status, 200);
    const publish = { ...select, action: 'publish', approval: approved.body.approval };
    for (const [name, status] of [
      ['Free', 'Active'],
      [tier, 'Past Due'],
      [tier, 'Inactive'],
    ]) {
      profile.tier = name;
      profile.billing_state = status;
      for (const request of [{ workspaceId, packetId: 'packet-a', action: 'options' }, preview, publish]) {
        assert.equal((await seller(request)).status, 403);
      }
      assert.equal(rows.private_packet_shares.length, 0);
    }
    profile.tier = tier;
    profile.billing_state = 'Active';
    assert.equal((await seller(publish)).status, 201);
    assert.equal(rows.private_packet_shares.length, 1);
  });
}
