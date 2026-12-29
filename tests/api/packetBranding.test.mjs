import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { register } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import { deflateSync, inflateSync } from 'node:zlib';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';

process.env.SUPABASE_URL = 'https://packet-branding-test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-key';
register(new URL('./fixtures/billingLoader.mjs', import.meta.url));
const { __setBillingSupabase } = await import('./fixtures/billingSupabaseStub.mjs');
const { default: handler } = await import('../../api/sale-packets.js');
const { default: templateHandler } = await import('../../api/_lib/documents-generate-template.js');
const { loadHorseContext } = await import('../../api/_lib/horse-context.js');
const { createSectionedPdf } = await import('../../api/_lib/pdf.js');
const { buildServerSaleCredential, serverSealCode } = await import('../../api/_lib/sale-credential.js');
const { summarizeSealedPacket } = await import('../../api/_lib/buyer-verify.js');

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const OTHER_WORKSPACE = '22222222-2222-4222-8222-222222222222';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function png(width = 400, height = 100, color = 120, compressed = null) {
  const chunk = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    const header = Buffer.alloc(4),
      tail = Buffer.alloc(4);
    header.writeUInt32BE(data.length);
    tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([header, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height, color);
  for (let row = 0; row < height; row += 1) rows[row * (width * 3 + 1)] = 0;
  return `data:image/png;base64,${Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', compressed ?? deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64')}`;
}
const LOGO = png();
const PROFILE = {
  workspace_id: WORKSPACE,
  ranch_name: 'Silver Spur Ranch',
  business_name: 'Silver Spur LLC',
  default_owner_name: 'Taylor Seller',
  ranch_manager_name: 'Morgan Manager',
  operations_email: 'sales@silverspur.example',
  payload: { packetLogoDataUrl: LOGO, contactPhone: '+1 555 010 0200', website: 'https://silverspur.example' },
};

function install({
  profile = PROFILE,
  profileError = null,
  allow = true,
  documents = [],
  readErrors = {},
  role,
  attachmentBytes,
  packetReceipt = (row) => row,
  signingError = null,
  insertError = null,
  horseFields = {},
} = {}) {
  const reads = [],
    writes = [],
    uploads = [],
    removals = [],
    downloads = [];
  const tables = {
    workspaces: [{ id: WORKSPACE, owner_user_id: allow && !role ? USER : 'someone-else' }],
    workspace_memberships: role ? [{ workspace_id: WORKSPACE, user_id: USER, role, status: 'active' }] : [],
    workspace_subscription_profiles: [{ workspace_id: WORKSPACE, tier: 'Professional', billing_state: 'Active' }],
    horses: [
      { workspace_id: WORKSPACE, horse_id: 'horse-1', name: 'Copper', owner_name: 'Taylor Seller', ...horseFields },
    ],
    workspace_profiles: [profile, { ...PROFILE, workspace_id: OTHER_WORKSPACE, ranch_name: 'Foreign Ranch' }].filter(
      Boolean,
    ),
    documents,
    document_templates: [],
    ownership_records: [],
    sale_packets: [],
    audit_logs: [],
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: USER, email: 'seller@example.test' } }, error: null }) },
    from(table) {
      assert.ok(table in tables, `Unexpected table ${table}`);
      const filters = [];
      let returning = false,
        single = false,
        count = false,
        values = null;
      const query = {
        select(columns, options) {
          returning = Boolean(values);
          reads.push({ table, columns, filters });
          count = Boolean(options?.count);
          return this;
        },
        eq(key, value) {
          filters.push([key, value]);
          return this;
        },
        gte() {
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        maybeSingle() {
          single = true;
          return this;
        },
        upsert(row) {
          values = row;
          writes.push({ table, row });
          return this;
        },
        insert(row) {
          values = row;
          writes.push({ table, row });
          return this;
        },
        then(resolve, reject) {
          const rows = tables[table].filter((row) => filters.every(([key, value]) => row[key] === value));
          const error = readErrors[table] || (table === 'workspace_profiles' ? profileError : null);
          if (table === 'sale_packets' && values && returning && single) {
            return Promise.resolve({
              data: packetReceipt(values),
              error: insertError || error,
              status: insertError?.status ?? 201,
            }).then(resolve, reject);
          }
          return Promise.resolve({
            data: values ? null : error ? null : single ? (rows[0] ?? null) : rows,
            error,
            count: count ? rows.length : undefined,
          }).then(resolve, reject);
        },
      };
      return query;
    },
    rpc: async () => ({ data: 0, error: null }),
    storage: {
      from: (bucket) => ({
        remove: async (paths) => {
          removals.push(...paths);
          return { error: null };
        },
        upload: async (path, bytes) => {
          uploads.push({ bucket, path, bytes });
          return { data: { path }, error: null };
        },
        createSignedUrl: async () => ({
          data: { signedUrl: 'https://download.example.test/packet' },
          error: signingError,
        }),
        download: async (path) => {
          downloads.push(path);
          if (attachmentBytes) return { data: new Blob([attachmentBytes]), error: null };
          throw new Error('No attachments expected');
        },
      }),
    },
  };
  __setBillingSupabase(client);
  return { client, reads, writes, uploads, downloads, removals };
}

for (const [horseFields, expected] of [
  [{ payload: { foaledOn: '2019-04-03' } }, '2019-04-03'],
  [{ payload: { foaledOn: '2019-04-03', birthdate: '2018-01-01', foaled: '2017-01-01' } }, '2019-04-03'],
  [{ birthdate: '2020-02-02', payload: { foaledOn: '2019-04-03' } }, '2020-02-02'],
  [{ payload: { birthdate: '2018-01-01' } }, '2018-01-01'],
  [{ payload: { foaled: '2017-01-01' } }, '2017-01-01'],
  [{ payload: {} }, ''],
]) {
  test(`report birthdate preserves canonical and legacy horse facts: ${JSON.stringify(horseFields)}`, async () => {
    const f = install({ horseFields });
    const result = await loadHorseContext(f.client, WORKSPACE, 'horse-1');
    assert.equal(result.context.horse.birthdate, expected);
    assert.equal(f.writes.length, 0);
  });
}

for (const [label, override] of [
  ['seller-only record', { document_type: 'Breeding Contract' }],
  ['unknown type', { document_type: 'Unclassified' }],
  ['pending', { state: 'Needs Review' }],
  ['missing state', { state: undefined }],
  ['review flag', { needs_review: true }],
  ['mirror state', { payload: { state: 'Needs Review' } }],
  ['identity hold', { payload: { identityReviewRequired: true } }],
  ['processing hold', { payload: { processingNote: 'OCR requires review' } }],
  ['duplicate', { duplicate_risk: 'Possible Duplicate' }],
  ['mirror duplicate', { payload: { duplicateRisk: 'Possible Duplicate' } }],
  ['document mismatch', { payload: { id: 'other-document' } }],
  ['horse mismatch', { payload: { horseId: 'other-horse' } }],
  ['type mismatch', { payload: { type: 'Coggins' } }],
]) {
  test(`packet never downloads or seals a selected document with ${label}`, async () => {
    const bytes = await createSectionedPdf({ title: 'Synthetic attachment', sections: [] });
    const reviewed = {
      workspace_id: WORKSPACE,
      horse_id: 'horse-1',
      document_id: 'reviewed',
      title: 'Reviewed source',
      document_type: 'Registration',
      state: 'Ready',
      needs_review: false,
      storage_path: `${WORKSPACE}/horse-1/reviewed.pdf`,
      mime_type: 'application/pdf',
    };
    const unreviewed = {
      ...reviewed,
      document_id: 'unreviewed',
      title: 'Unreviewed source',
      storage_path: `${WORKSPACE}/horse-1/unreviewed.pdf`,
      ...override,
    };
    const fixture = install({ documents: [unreviewed, reviewed], attachmentBytes: bytes });
    const result = await call({ documentIds: ['unreviewed', 'reviewed'] });
    assert.equal(result.status, 200, result.body.message);
    assert.deepEqual(fixture.downloads, [reviewed.storage_path]);
    assert.deepEqual(result.body.includedDocumentIds, ['reviewed']);
    const saved = fixture.writes.find((write) => write.table === 'sale_packets').row;
    assert.deepEqual(saved.document_ids, ['reviewed']);
    const seal = JSON.parse(result.body.seal.payload);
    assert.ok(!JSON.stringify(seal.documents).includes('unreviewed'));
    const rendered = await inspectPdf(fixture.uploads[0].bytes);
    // Naming a private or unreviewed record on the cover would disclose it
    // even if the PDF never embeds the source bytes. Warn without publishing
    // the internal title. The seller still sees the omission in the response.
    assert.equal(result.body.unavailableDocuments.length, 1);
    assert.match(rendered.text, /One selected document is no longer available|A selected record is no longer eligible/);
    assert.doesNotMatch(rendered.text, /Unreviewed source/);
    assert.doesNotMatch(result.body.seal.payload, /Unreviewed source/);
    assert.match(rendered.text, /Reviewed source/);
    assert.match(rendered.text, /Synthetic attachment/);
  });
}
let counter = 0;
for (const key of [
  '__proto__.xbar_launch_probe',
  'constructor.prototype.xbar_launch_probe',
  'buyer.__proto__.xbar_launch_probe',
  'buyer..name',
  'unlisted.field',
])
  test(`template field override refuses ${key}`, async () => {
    const fixture = install();
    try {
      const result = await call(
        { templateId: 'bill-of-sale', output: 'html', fields: { [key]: 'polluted' } },
        templateHandler,
      );
      assert.equal(Object.prototype.xbar_launch_probe, undefined, 'a request mutated Object.prototype');
      assert.equal(result.status, 400);
      assert.equal(result.body.ok, false);
      assert.equal(fixture.writes.length, 0);
      assert.equal(fixture.uploads.length, 0);
    } finally {
      delete Object.prototype.xbar_launch_probe;
    }
  });
test('template field overrides preserve valid buyer and sale placeholders', async () => {
  install();
  const result = await call(
    { templateId: 'bill-of-sale', output: 'html', fields: { 'buyer.name': 'Synthetic Buyer', 'sale.price': '12500' } },
    templateHandler,
  );
  assert.equal(result.status, 200);
  assert.match(result.body.html, /Synthetic Buyer/);
  assert.match(result.body.html, /12500/);
});

test('generated template includes the stored OCR foaling date', async () => {
  const f = install({ horseFields: { payload: { foaledOn: '2019-04-03' } } });
  const result = await call({ templateId: 'bill-of-sale', output: 'html' }, templateHandler);
  assert.equal(result.status, 200);
  assert.match(result.body.html, /Foaled: 2019-04-03/);
  assert.equal(f.writes.length, 0);
});
for (const role of ['Ranch Manager', 'Sales Lead', 'Owner', 'Medical Lead', 'Admin']) {
  test(`a generated document awaits source review for ${role}`, async () => {
    const fixture = install({ role });
    const result = await call({ templateId: 'bill-of-sale', output: 'pdf' }, templateHandler);
    assert.equal(result.status, 200, result.body.message);
    const document = fixture.writes.find((write) => write.table === 'documents').row;
    assert.equal(document.state, 'Needs Review');
    assert.equal(document.needs_review, true);
    assert.equal(document.payload.state, 'Needs Review');
    assert.equal(document.payload.id, document.document_id, 'the review queue must receive a usable document record');
    assert.equal(document.payload.horseId, 'horse-1');
    assert.equal(document.payload.title, document.title);
    assert.equal(document.payload.storagePath, document.storage_path);
  });
}
async function call(body = {}, endpoint = handler) {
  const req = Readable.from([JSON.stringify({ workspaceId: WORKSPACE, horseId: 'horse-1', ...body })]);
  req.method = 'POST';
  req.url = '/api/sale-packets';
  req.headers = { authorization: 'Bearer synthetic', host: 'localhost', 'x-forwarded-for': `10.4.0.${++counter}` };
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      setHeader() {},
      end(payload) {
        resolve({ status: this.statusCode, body: JSON.parse(payload) });
      },
    };
    Promise.resolve(endpoint(req, res)).catch(reject);
  });
}

async function inspectPdf(bytes) {
  const pdf = await PDFDocument.load(bytes);
  const texts = [],
    images = [];
  for (const page of pdf.getPages()) {
    const contents = page.node.Contents();
    const streams = contents?.asArray ? contents.asArray().map((entry) => pdf.context.lookup(entry)) : [contents];
    for (const stream of streams.filter(Boolean)) {
      const operators = inflateSync(stream.getContents()).toString('latin1');
      let x = 0,
        y = 0,
        size = 0,
        strong = false;
      for (const line of operators.split('\n')) {
        const font = /^\/(\S+) ([\d.]+) Tf$/.exec(line.trim());
        if (font) {
          size = Number(font[2]);
          strong = font[1].includes('Bold');
        }
        const position = /^1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm$/.exec(line.trim());
        if (position) {
          x = Number(position[1]);
          y = Number(position[2]);
        }
        const show = /^<([0-9A-Fa-f]*)> Tj$/.exec(line.trim());
        if (show)
          texts.push({ text: new TextDecoder('windows-1252').decode(Buffer.from(show[1], 'hex')), x, y, size, strong });
      }
      for (const match of operators.matchAll(/([\d.]+) 0 0 ([\d.]+) 0 0 cm\s+1 0 0 1 0 0 cm\s+\/(\S+) Do/g)) {
        images.push({ width: Number(match[1]), height: Number(match[2]), name: match[3] });
      }
    }
  }
  return { pdf, texts, images, text: texts.map((item) => item.text).join('\n') };
}

test('cloud packet uses authorized stored branding, seals all details and ignores forged request overrides', async () => {
  const savedFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('Branding must not fetch external resources');
  };
  try {
    const fixture = install();
    const result = await call({
      profile: { ranchName: 'Forged Ranch' },
      branding: { displayName: 'Forged Ranch' },
      packetLogoDataUrl: 'https://evil.example/logo.png',
    });
    assert.equal(result.status, 200, result.body.message);
    const payload = JSON.parse(result.body.seal.payload);
    assert.equal(result.body.seal.version, 3);
    assert.deepEqual(payload.seller, {
      name: 'Taylor Seller',
      displayName: 'Silver Spur Ranch',
      email: 'sales@silverspur.example',
      phone: '+1 555 010 0200',
      website: 'https://silverspur.example/',
      logoDataUrl: LOGO,
      logoDigest: createHash('sha256')
        .update(Buffer.from(LOGO.split(',')[1], 'base64'))
        .digest('hex'),
    });
    assert.equal(fixture.uploads.length, 1);
    if (process.env.PACKET_BRANDING_REVIEW_PDF) {
      await writeFile(process.env.PACKET_BRANDING_REVIEW_PDF, fixture.uploads[0].bytes);
    }
    const parsed = await inspectPdf(fixture.uploads[0].bytes);
    for (const text of [
      'Silver Spur Ranch',
      'Taylor Seller',
      'sales@silverspur.example',
      '+1 555 010 0200',
      'https://silverspur.example',
      'Presented By',
      'XBAR Verification Seal',
      result.body.seal.sealCode,
    ])
      assert.ok(parsed.text.includes(text), `PDF missing ${text}`);
    assert.ok(parsed.text.includes('/app/verify/'));
    assert.ok(!parsed.text.includes('Forged Ranch'));
    assert.equal(parsed.images.length, 1, 'customer logo must be embedded once on cover');
    assert.ok(parsed.images[0].width <= 180 && parsed.images[0].height <= 72);
    assert.equal(parsed.images[0].width / parsed.images[0].height, 4);
    const profileRead = fixture.reads.find((read) => read.table === 'workspace_profiles');
    assert.match(profileRead.columns, /payload/);
    assert.deepEqual(profileRead.filters, [['workspace_id', WORKSPACE]]);
    assert.equal(
      fixture.writes.find((write) => write.table === 'sale_packets').row.payload.seal.payload,
      result.body.seal.payload,
    );
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test('profile read failures fail packet creation before upload and do not change template callers', async () => {
  const fixture = install({ profileError: { message: 'database offline' } });
  const result = await call();
  assert.equal(result.status, 500);
  assert.match(result.body.message, /profile|branding/i);
  assert.equal(fixture.uploads.length, 0);
  assert.ok(!fixture.writes.some((write) => write.table === 'sale_packets'));
  await assert.doesNotReject(loadHorseContext(fixture.client, WORKSPACE, 'horse-1'));
});

test('unauthorized workspace access never reads profile branding or stores a packet', async () => {
  const fixture = install({ allow: false });
  const result = await call();
  assert.equal(result.status, 403);
  assert.equal(fixture.uploads.length, 0);
  assert.ok(!fixture.reads.some((read) => read.table === 'workspace_profiles'));
});

test('legacy and removed logos yield a usable unbranded packet without fabricated identity', async () => {
  for (const profile of [
    null,
    { ...PROFILE, payload: {} },
    {
      ...PROFILE,
      ranch_name: 'Main Ranch',
      business_name: 'My Ranch LLC',
      default_owner_name: 'Operations Lead',
      ranch_manager_name: '',
      operations_email: 'owner@ranch.local',
      payload: { packetLogoDataUrl: '' },
    },
  ]) {
    const fixture = install({ profile });
    const result = await call();
    assert.equal(result.status, 200, result.body.message);
    const parsed = await inspectPdf(fixture.uploads[0].bytes);
    assert.equal(parsed.images.length, 0);
    assert.match(parsed.text, /XBAR Verification Seal/);
    for (const fake of ['Main Ranch', 'My Ranch LLC', 'Operations Lead', 'owner@ranch.local'])
      assert.ok(!parsed.text.includes(fake));
  }
});

test('invalid stored logos fail explicitly without external fetch or packet upload', async () => {
  const savedFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('External logo fetch attempted');
  };
  try {
    for (const logo of [
      'https://example.test/logo.png',
      'data:image/svg+xml;base64,PHN2Zy8+',
      'data:image/png;base64,bm90IHBuZw==',
      png(2049, 1),
      `data:image/png;base64,${Buffer.alloc(256 * 1024 + 1).toString('base64')}`,
    ]) {
      const fixture = install({ profile: { ...PROFILE, payload: { ...PROFILE.payload, packetLogoDataUrl: logo } } });
      const result = await call();
      assert.equal(result.status, 500, `Invalid logo accepted: ${logo.slice(0, 40)}`);
      assert.match(result.body.message, /logo/i);
      assert.ok(!result.body.message.includes('External logo fetch attempted'));
      assert.equal(fixture.uploads.length, 0);
    }
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test('customer logo stays bounded, preserves aspect ratio, and long identity cannot run off the PDF', async () => {
  for (const [width, height] of [
    [400, 100],
    [100, 400],
  ]) {
    const bytes = await createSectionedPdf({
      title: 'Sale Packet: Copper',
      customerLogoDataUrl: png(width, height),
      letterhead: 'A Very Long Ranch Name '.repeat(30),
      sections: [
        {
          heading: 'Presented By',
          lines: [
            'Email: ' + 'contact'.repeat(70) + '@ranch.example',
            'Website: https://ranch.example/' + 'long-path/'.repeat(80),
          ],
        },
      ],
    });
    const { pdf, texts, images } = await inspectPdf(bytes);
    assert.equal(images.length, 1);
    assert.ok(images[0].width <= 180 && images[0].height <= 72);
    assert.equal(images[0].width / images[0].height, width / height);
    const regular = await pdf.embedFont(StandardFonts.Helvetica),
      bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    for (const item of texts) {
      assert.ok(item.x >= 56 && item.y >= 28 && item.y + item.size <= 736, JSON.stringify(item));
      assert.ok(item.x + (item.strong ? bold : regular).widthOfTextAtSize(item.text, item.size) <= 557, item.text);
    }
    const resources = pdf.getPages()[0].node.Resources().lookup(PDFName.of('XObject'));
    assert.ok(resources, 'logo must be an actual PDF image');
  }
});

function sealInput(branding) {
  return {
    packetId: 'packet-brand',
    horseId: 'horse-1',
    context: { horse: { name: 'Copper' }, workspace: {} },
    documents: [],
    sealedAt: '2026-10-03T12:00:00.000Z',
    packetBranding: branding,
  };
}

test('every customer branding field changes the v3 seal and public verification uses its snapshot', async () => {
  const { normalizePacketBranding } = await import('../../api/_lib/packet-branding.js');
  const source = {
    ranchName: 'Silver Spur Ranch',
    businessName: 'Silver Spur LLC',
    defaultOwnerName: 'Taylor Seller',
    operationsEmail: 'sales@silverspur.example',
    contactPhone: '+1 555 010 0200',
    website: 'https://silverspur.example',
    packetLogoDataUrl: LOGO,
  };
  const seal = buildServerSaleCredential(sealInput(normalizePacketBranding(source)));
  for (const [field, value] of Object.entries({
    ranchName: 'Other Ranch',
    businessName: 'Other LLC',
    defaultOwnerName: 'Other Seller',
    operationsEmail: 'other@example.test',
    contactPhone: '555-1000',
    website: 'https://other.example',
    packetLogoDataUrl: png(400, 100, 80),
  })) {
    const changed = buildServerSaleCredential(sealInput(normalizePacketBranding({ ...source, [field]: value })));
    assert.notEqual(changed.digest, seal.digest, field);
  }
  const summary = summarizeSealedPacket({
    packet_id: 'packet-brand',
    payload: { seal, seller: { name: 'LIVE OR FORGED' } },
  });
  assert.equal(summary.anchored, true);
  assert.equal(summary.facts.sellerName, source.defaultOwnerName);
  assert.equal(summary.facts.sellerDisplayName, source.ranchName);
  assert.equal(summary.facts.sellerEmail, source.operationsEmail);
  assert.equal(summary.facts.sellerPhone, source.contactPhone);
  assert.equal(summary.facts.sellerWebsite, `${source.website}/`);
  assert.equal(summary.facts.sellerLogoDataUrl, LOGO);
  const forged = structuredClone(seal);
  forged.payload = forged.payload.replace('Taylor Seller', 'Forged Seller');
  assert.equal(
    summarizeSealedPacket({ payload: { seal: forged } }).anchored,
    false,
    'modified payload cannot pass its old digest',
  );
});

test('historical v1/v2 seals verify exact stored bytes without rebuilding as v3', () => {
  for (const version of [1, 2]) {
    const payload = JSON.stringify({
      version,
      packetId: 'old-packet',
      horse: { name: 'Historical Horse' },
      workspace: { businessName: 'Historic LLC', ranchName: 'Historic Ranch' },
      sealedAt: '2025-01-01',
    });
    const digest = createHash('sha256').update(payload).digest('hex');
    const seal = {
      version,
      anchor: 'server',
      payload,
      digest,
      sealCode: serverSealCode(digest),
      sealedAt: '2025-01-01',
    };
    const summary = summarizeSealedPacket({ packet_id: 'old-packet', payload: { seal } });
    assert.equal(summary.anchored, true);
    assert.equal(summary.facts.sellerBusinessName, 'Historic LLC');
    assert.equal(summary.facts.sellerRanchName, 'Historic Ranch');
    assert.equal(summary.facts.sellerName, '');
    assert.equal(summary.facts.sellerLogoDataUrl, '');
  }
});

test('JPEG customer logos embed at their actual aspect ratio and remain separate from XBAR artwork', async () => {
  const jpeg = await readFile(new URL('../../public/brand/og-card.jpg', import.meta.url));
  const logo = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  const { validatePacketLogo } = await import('../../api/_lib/packet-branding.js');
  const dimensions = validatePacketLogo(logo);
  const branding = {
    logo: await readFile(new URL('../../public/brand/xbar-report-horse.png', import.meta.url)),
    mark: await readFile(new URL('../../public/brand/xbar-original-lockup-480.png', import.meta.url)),
    watermark: await readFile(new URL('../../public/brand/xbar-report-watermark.png', import.meta.url)),
  };
  const bytes = await createSectionedPdf({ title: 'Seller Packet', customerLogoDataUrl: logo, branding, sections: [] });
  const parsed = await inspectPdf(bytes);
  assert.ok(parsed.text.includes('XBAR'), 'customer artwork cannot replace the XBAR identity label');
  // Customer image follows the XBAR page watermark and header artwork.
  const image = parsed.images[2];
  assert.ok(image && image.width <= 180 && image.height <= 72);
  assert.ok(Math.abs(image.width / image.height - dimensions.width / dimensions.height) < 0.00001);
  assert.equal(parsed.images.length, 4, 'customer, XBAR header, watermark, and footer are all present');
});

test('public seal integrity refuses mismatched code, packet identity, and malformed logo snapshots', () => {
  const legacyPayload = JSON.stringify({ version: 2, packetId: 'packet-one', horse: {}, workspace: {} });
  const digest = createHash('sha256').update(legacyPayload).digest('hex');
  const seal = { version: 2, anchor: 'server', payload: legacyPayload, digest, sealCode: serverSealCode(digest) };
  assert.equal(summarizeSealedPacket({ packet_id: 'packet-two', payload: { seal } }).anchored, false);
  assert.equal(
    summarizeSealedPacket({ payload: { seal: { ...seal, sealCode: 'SEAL-0000-0000-0000' } } }).anchored,
    false,
  );
  for (const logo of ['https://remote.example/logo.png', 'data:image/svg+xml;base64,PHN2Zy8+']) {
    const payload = JSON.stringify({
      version: 3,
      packetId: 'packet-one',
      seller: { logoDataUrl: logo, logoDigest: '' },
    });
    const nextDigest = createHash('sha256').update(payload).digest('hex');
    assert.equal(
      summarizeSealedPacket({
        payload: { seal: { ...seal, version: 3, payload, digest: nextDigest, sealCode: serverSealCode(nextDigest) } },
      }).anchored,
      false,
    );
  }
});

test('a CRC-valid PNG with an empty compressed raster is refused rather than replaced by blank pixels', async () => {
  const dataUrl = png(400, 100, 120, deflateSync(Buffer.alloc(0)));
  await assert.rejects(createSectionedPdf({ title: 'Packet', sections: [], customerLogoDataUrl: dataUrl }), /logo/i);
});

test('a JPEG truncated after SOS cannot silently become a padded logo', async () => {
  const jpeg = await readFile(new URL('../../public/brand/og-card.jpg', import.meta.url));
  let offset = 2;
  while (offset < jpeg.length - 2) {
    const marker = jpeg[offset + 1];
    offset += 2 + jpeg.readUInt16BE(offset + 2);
    if (marker === 0xda) break;
  }
  for (const keptScanBytes of [1, 4, 50]) {
    const broken = Buffer.concat([jpeg.subarray(0, offset + keptScanBytes), Buffer.from([255, 217])]);
    await assert.rejects(
      createSectionedPdf({
        title: 'Packet',
        sections: [],
        customerLogoDataUrl: `data:image/jpeg;base64,${broken.toString('base64')}`,
      }),
      /logo/i,
    );
  }
});

test('alpha-channel and interlaced palette PNGs retain supported export behavior', async () => {
  const fixtures = [
    // 5x9 RGBA PNG with partial alpha.
    'iVBORw0KGgoAAAANSUhEUgAAAAUAAAAJCAYAAAD6reaeAAAAFUlEQVR4nGM0qvjQwIAGmNAFBqkgAI6xAixn7gF8AAAAAElFTkSuQmCC',
    // 9x5 Adam7 palette PNG with transparent background.
    'iVBORw0KGgoAAAANSUhEUgAAAAkAAAAFAgMAAAGdOh5uAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAJUExURQAAAP8AAP///2cZZB4AAAABdFJOUwBA5thmAAAAAWJLR0QCZgt8ZAAAAAd0SU1FB+oKAxQBDsaCMuEAAAATSURBVAjXY2CAA1EQEQpihIIxAAiMAT8kRtBdAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEwLTAzVDIwOjAxOjE0KzAwOjAwBIs42AAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMC0wM1QyMDowMToxNCswMDowMHXWgGQAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTAtMDNUMjA6MDE6MTQrMDA6MDAiw6G7AAAAAElFTkSuQmCC',
  ];
  for (const base64 of fixtures) {
    const bytes = await createSectionedPdf({
      title: 'Packet',
      sections: [],
      customerLogoDataUrl: `data:image/png;base64,${base64}`,
    });
    const parsed = await inspectPdf(bytes);
    assert.equal(parsed.images.length, 1);
  }
});

test('PNG raster decompression refuses excess pixels and illegal row filters', async () => {
  const extra = deflateSync(Buffer.alloc(120102)); // 400x100 RGB requires exactly 120100 bytes.
  const badFilter = Buffer.alloc(120100);
  badFilter[0] = 5;
  for (const compressed of [extra, deflateSync(badFilter)]) {
    await assert.rejects(
      createSectionedPdf({ title: 'Packet', sections: [], customerLogoDataUrl: png(400, 100, 120, compressed) }),
      /logo/i,
    );
  }
});

test('an early JPEG end marker cannot evade strict decoding by adding another final marker', async () => {
  const jpeg = await readFile(new URL('../../public/brand/og-card.jpg', import.meta.url));
  let offset = 2;
  while (offset < jpeg.length - 2) {
    const marker = jpeg[offset + 1];
    offset += 2 + jpeg.readUInt16BE(offset + 2);
    if (marker === 0xda) break;
  }
  const broken = Buffer.concat([jpeg.subarray(0, offset + 1), Buffer.from([255, 217, 0, 0, 255, 217])]);
  await assert.rejects(
    createSectionedPdf({
      title: 'Packet',
      sections: [],
      customerLogoDataUrl: `data:image/jpeg;base64,${broken.toString('base64')}`,
    }),
    /logo/i,
  );
});

function healthDocument(id, type, date, overrides = {}) {
  return {
    workspace_id: WORKSPACE,
    horse_id: 'horse-1',
    document_id: id,
    document_type: type,
    title: id,
    state: 'Ready',
    extracted_data: type === 'Coggins' ? { testDate: date } : { examDate: date },
    ...overrides,
  };
}

for (const table of ['horses', 'documents', 'ownership_records']) {
  test(`${table} read errors refuse packets and both template formats before output or persistence`, async () => {
    for (const [endpoint, body] of [
      [handler, {}],
      [templateHandler, { templateId: 'sales-packet', output: 'html' }],
      [templateHandler, { templateId: 'sales-packet', output: 'pdf' }],
    ]) {
      const fixture = install({ readErrors: { [table]: { message: 'synthetic database detail' } } });
      const result = await call(body, endpoint);
      assert.equal(result.status, 500, JSON.stringify(result.body));
      assert.match(result.body.message, /could not be loaded/i);
      assert.ok(!result.body.message.includes('synthetic database detail'));
      assert.equal(result.body.html, undefined);
      assert.equal(result.body.seal, undefined);
      assert.equal(fixture.uploads.length, 0);
      assert.equal(fixture.writes.length, 0);
    }
  });
}

test('successful empty source reads remain empty evidence, not a generation failure', async () => {
  const fixture = install();
  const loaded = await loadHorseContext(fixture.client, WORKSPACE, 'horse-1');
  assert.deepEqual(loaded.documents, []);
  assert.equal(loaded.ownershipRecord, null);
  assert.deepEqual(loaded.context.health, { lastCogginsDate: '', nextCogginsDue: '', lastExamDate: '' });
  const result = await call({ templateId: 'sales-packet', output: 'html' }, templateHandler);
  assert.equal(result.status, 200);
  assert.match(result.body.html, /No documents attached yet/);
});

test('latest report health evidence follows valid examination days, never upload order', async () => {
  const fixture = install({
    documents: [
      healthDocument('uploaded-last', 'Coggins', '2025-01-02', {
        created_at: '2026-10-11',
        extracted_data: { testDate: '2025-01-02', nextDueDate: '2026-01-02' },
      }),
      healthDocument('latest-test', 'Coggins', '2026-09-01', {
        created_at: '2026-09-02',
        extracted_data: { testDate: '2026-09-01', nextDueDate: '2027-09-01' },
      }),
      healthDocument('older-vet', 'Vet Record', '2026-01-01'),
      healthDocument('latest-vet', 'Vet Record', '2026-08-01'),
    ],
  });
  const loaded = await loadHorseContext(fixture.client, WORKSPACE, 'horse-1');
  assert.deepEqual(loaded.context.health, {
    lastCogginsDate: '2026-09-01',
    nextCogginsDue: '2027-09-01',
    lastExamDate: '2026-08-01',
  });
  assert.equal(loaded.documents.length, 4, 'Source filtering must not silently drop packet attachments');
});

test('review blockers cannot supply report health facts even when dates are newer', async () => {
  const blockers = [
    { state: 'Needs Review' },
    { state: 'Archived' },
    { state: 'Queued' },
    { state: 'Matched' },
    { needs_review: true },
    { payload: { state: 'Needs Review' } },
    { payload: { identityReviewRequired: true } },
    { payload: { duplicateRisk: 'Possible Duplicate' } },
    { duplicate_risk: 'Possible Duplicate' },
    { payload: { processingNote: 'OCR incomplete' } },
  ];
  for (const blocker of blockers) {
    const fixture = install({
      documents: [
        healthDocument('blocked-coggins', 'Coggins', '2026-10-01', blocker),
        healthDocument('blocked-vet', 'Vet Record', '2026-10-01', blocker),
        healthDocument('ready-coggins', 'Coggins', '2026-09-01'),
        healthDocument('ready-vet', 'Vet Record', '2026-08-01'),
      ],
    });
    const { context } = await loadHorseContext(fixture.client, WORKSPACE, 'horse-1');
    assert.equal(context.health.lastCogginsDate, '2026-09-01', JSON.stringify(blocker));
    assert.equal(context.health.lastExamDate, '2026-08-01', JSON.stringify(blocker));
  }
});

test('browser-mirror examination dates and reviewed duplicates remain usable evidence', async () => {
  const fixture = install({
    documents: [
      healthDocument('browser-coggins', 'Coggins', '', {
        extracted_data: {},
        duplicate_risk: 'Possible Duplicate',
        payload: {
          state: 'Ready',
          entities: { examDate: '2026-08-01' },
          duplicateRisk: 'Possible Duplicate',
          duplicateReviewedAt: '2026-08-03',
        },
      }),
    ],
  });
  const { context } = await loadHorseContext(fixture.client, WORKSPACE, 'horse-1');
  assert.equal(context.health.lastCogginsDate, '2026-08-01');
  assert.equal(context.health.nextCogginsDue, '', 'Do not invent a due date or medical validity');
});

test('missing, malformed, impossible or conflicting dates remain unknown without upload fallback', async () => {
  for (const extracted_data of [
    {},
    { testDate: 'not a date' },
    { testDate: '2026-02-30' },
    { testDate: '01/02/2026' },
    { testDate: { value: '2026-09-01' } },
    { testDate: '2026-09-01', examDate: '2026-09-02' },
  ]) {
    const fixture = install({
      documents: [healthDocument('unknown', 'Coggins', '', { extracted_data, created_at: '2026-10-11' })],
    });
    const { context } = await loadHorseContext(fixture.client, WORKSPACE, 'horse-1');
    assert.equal(context.health.lastCogginsDate, '', JSON.stringify(extracted_data));
    assert.equal(context.health.nextCogginsDue, '');
  }
});

test('written calendar dates keep their day; invalid clocks and conflicting due dates stay unknown', async () => {
  const fixture = install({
    documents: [
      healthDocument('one', 'Coggins', '', {
        extracted_data: { testDate: '2026-09-01T00:00:00+14:00', nextDueDate: '2027-09-01' },
      }),
      healthDocument('two', 'Coggins', '', { extracted_data: { testDate: '2026-09-01', nextDueDate: '2027-03-01' } }),
      healthDocument('invalid-clock', 'Coggins', '2026-09-02T25:00:00Z'),
    ],
  });
  const { context } = await loadHorseContext(fixture.client, WORKSPACE, 'horse-1');
  assert.equal(context.health.lastCogginsDate, '2026-09-01');
  assert.equal(context.health.nextCogginsDue, '', 'Tied conflicting source dates do not establish one due date');
});

function packetSource(id, type, date = '') {
  return healthDocument(id, type, date, {
    storage_path: `${WORKSPACE}/horse-1/${id}.pdf`,
    mime_type: 'application/pdf',
  });
}

test('a missing, malformed or empty selection cannot expand into a full packet', async () => {
  const document = packetSource('registration', 'Registration');
  const attachmentBytes = await createSectionedPdf({ title: 'Private original', sections: [] });
  for (const documentIds of [
    undefined,
    null,
    [],
    'registration',
    [42],
    [' '],
    ['registration', null],
    ['registration', 'registration'],
  ]) {
    const fixture = install({ documents: [document], attachmentBytes });
    const result = await call({ documentIds });
    assert.equal(result.status, 400, JSON.stringify(documentIds));
    assert.deepEqual(fixture.downloads, []);
    assert.deepEqual(fixture.uploads, []);
    assert.deepEqual(fixture.writes, []);
    assert.equal(result.body.seal, undefined);
  }
});

test('the packet cover and stored seal never publish dates from unselected or unavailable records', async () => {
  const registration = packetSource('registration', 'Registration');
  const coggins = packetSource('private-coggins', 'Coggins', '2026-08-01');
  coggins.extracted_data.nextDueDate = '2027-08-01';
  const vet = packetSource('private-visit', 'Vet Record', '2026-08-15');
  const missing = healthDocument('device-only', 'Coggins', '2026-08-20');
  const fixture = install({
    documents: [registration, coggins, vet, missing],
    attachmentBytes: await createSectionedPdf({ title: 'Registration original', sections: [] }),
  });
  const result = await call({ documentIds: ['registration', 'device-only'] });
  assert.equal(result.status, 200, result.body.message);
  assert.deepEqual(fixture.downloads, [registration.storage_path]);
  assert.deepEqual(result.body.includedDocumentIds, ['registration']);
  assert.equal(result.body.unavailableDocuments.length, 1);
  const parsed = await inspectPdf(fixture.uploads[0].bytes);
  assert.match(parsed.text, /Registration original/);
  assert.doesNotMatch(parsed.text, /private-coggins|private-visit/);
  assert.match(parsed.text, /Latest Coggins test\s+Not in this packet/);
  const saved = fixture.writes.find((write) => write.table === 'sale_packets').row;
  assert.equal(saved.payload.seal.payload, result.body.seal.payload);
  assert.deepEqual(JSON.parse(saved.payload.seal.payload).health, {
    lastCogginsDate: '',
    nextCogginsDue: '',
    lastExamDate: '',
  });
});

for (const id of ['detached', 'invalid-pdf', 'empty-pdf']) {
  test(`packet generation stops before saving the ${id} selection`, async () => {
    const bytes =
      id === 'empty-pdf'
        ? await (await PDFDocument.create()).save({ addDefaultPage: false })
        : new Uint8Array([1, 2, 3]);
    const fixture = install({
      documents: [packetSource(id === 'detached' ? 'other' : id, 'Registration')],
      attachmentBytes: bytes,
    });
    const result = await call({ documentIds: [id] });
    assert.equal(result.status, id === 'detached' ? 409 : 422);
    assert.equal(result.body.ok, false);
    assert.equal(result.body.seal, undefined);
    assert.equal(result.body.downloadUrl, undefined);
    assert.deepEqual(fixture.uploads, []);
    assert.deepEqual(fixture.writes, []);
  });
}

test('issuing a private link requires a matching save receipt and a successful signature', async () => {
  for (const change of [
    { packetReceipt: () => null },
    { insertError: { status: 0, code: '', message: 'connection lost' } },
    { insertError: { status: 503, code: '', message: 'temporarily unavailable' } },
    { packetReceipt: (row) => ({ ...row, horse_id: 'other' }) },
    { packetReceipt: (row) => ({ ...row, document_ids: ['other'] }) },
    { signingError: { message: 'storage unavailable' } },
  ]) {
    const fixture = install(change);
    const result = await call();
    assert.equal(result.status, 502);
    assert.equal(result.body.ok, false);
    assert.equal(result.body.downloadUrl, undefined);
    assert.equal(result.body.seal, undefined);
    assert.deepEqual(fixture.removals, []);
    assert.equal(result.body.code, change.signingError ? 'packet_link_unavailable' : 'packet_save_unconfirmed');
    assert.equal(fixture.uploads.length, 1);
    assert.equal(fixture.writes.filter((write) => write.table === 'sale_packets').length, 1);
  }
});

test('a confirmed storage limit rejection clears only the new, unsaved PDF', async () => {
  const fixture = install({
    insertError: { status: 400, code: 'P0001', message: 'Storage limit reached for this workspace.' },
  });
  const result = await call();
  assert.equal(result.status, 403);
  assert.equal(result.body.code, 'storage_limit_reached');
  assert.deepEqual(fixture.removals, [fixture.uploads[0].path]);
});

test('a partial packet cannot be emailed directly before the seller reviews omissions', async () => {
  const fixture = install({
    documents: [packetSource('registration', 'Registration')],
    attachmentBytes: await createSectionedPdf({ title: 'Synthetic', sections: [] }),
  });
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.RESEND_API_KEY;
  let calls = 0;
  process.env.RESEND_API_KEY = 'synthetic';
  globalThis.fetch = async () => {
    calls++;
    return new Response('{}', { status: 200 });
  };
  try {
    const result = await call({ documentIds: ['registration', 'gone'], buyerEmail: 'buyer@example.invalid' });
    assert.equal(calls, 0);
    assert.equal(result.status, 409);
    assert.equal(result.body.ok, false);
    assert.deepEqual(fixture.uploads, []);
    assert.deepEqual(fixture.writes, []);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
  }
});

test('the sealed packet health summary uses the same reviewed facts as the PDF', async () => {
  const fixture = install({
    documents: [
      healthDocument('pending', 'Coggins', '2026-10-01', { state: 'Needs Review' }),
      packetSource('reviewed', 'Coggins', '2026-09-01'),
      packetSource('not-selected', 'Coggins', '2026-09-20'),
    ],
    attachmentBytes: await createSectionedPdf({ title: 'Test original', sections: [] }),
  });
  const result = await call({ documentIds: ['pending', 'reviewed'] });
  assert.equal(result.status, 200);
  const sealed = JSON.parse(result.body.seal.payload);
  assert.equal(sealed.health.lastCogginsDate, '2026-09-01');
  const parsed = await inspectPdf(fixture.uploads[0].bytes);
  assert.match(parsed.text, /Latest Coggins test\s+2026-09-01/);
  assert.ok(!parsed.text.includes('2026-10-01'));
});

test('future evidence refuses impossible days without rejecting same-day ranches across time zones', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-01T12:00:00Z') });
  for (const [date, expected] of [
    ['2026-09-02', '2026-09-02'], // Already today in UTC+14.
    ['2026-09-01', '2026-09-01'], // Still today in UTC-12.
    ['2026-09-03', ''], // Not today anywhere yet.
    ['2099-01-01', ''],
  ]) {
    const fixture = install({
      documents: [healthDocument('coggins', 'Coggins', date), healthDocument('exam', 'Vet Record', date)],
    });
    const { context } = await loadHorseContext(fixture.client, WORKSPACE, 'horse-1');
    assert.equal(context.health.lastCogginsDate, expected, date);
    assert.equal(context.health.lastExamDate, expected, date);
    assert.equal(context.today_date, '2026-09-01');
  }
});

test('contradictory mirror identities cannot supply health facts while matching and legacy mirrors can', async () => {
  for (const [field, matching, conflicting] of [
    ['id', 'mirror', 'other-document'],
    ['horseId', 'horse-1', 'other-horse'],
    ['type', 'Coggins', 'Vet Record'],
  ]) {
    for (const [value, expected] of [
      [matching, '2026-09-01'],
      [conflicting, '2026-08-01'],
    ]) {
      const fixture = install({
        documents: [
          healthDocument('mirror', 'Coggins', '', {
            extracted_data: {},
            payload: { [field]: value, entities: { examDate: '2026-09-01' } },
          }),
          healthDocument('legacy', 'Coggins', '2026-08-01'),
        ],
      });
      const { context } = await loadHorseContext(fixture.client, WORKSPACE, 'horse-1');
      assert.equal(context.health.lastCogginsDate, expected, `${field}=${value}`);
    }
  }
});
