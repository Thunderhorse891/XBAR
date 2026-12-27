import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { buildServerSaleCredential } from '../../../api/_lib/sale-credential.js';
import { handleShare } from '../../../api/_lib/approved-packet.js';

// No network or email transport. Only workspace access and the Supabase
// relation adapter are substituted. Actual request validation, entitlement
// checks, issuance verification, previews, storage decisions and PDF rendering run.
export function packetSandbox() {
  const workspaceId = '12b4aa0e-1b00-4915-946a-025b8729d6b8';
  const secret = 'PRIVATE-CELL-555-1234';
  const rows = {
    workspace_subscription_profiles: [{ workspace_id: workspaceId, tier: 'Professional', billing_state: 'Active' }],
    private_packet_shares: [],
    sale_packet_proofs: [],
    horses: [],
    documents: [],
    workspace_profiles: [],
    ownership_records: [],
  };
  function addHorse(id, name, registration, date) {
    const base = { workspace_id: workspaceId, horse_id: id };
    const horse = {
      ...base,
      name,
      registration_number: registration,
      breed: 'Quarter Horse',
      microchip: '9000000000000' + registration,
      payload: { medicalNotes: secret },
    };
    rows.horses.push(horse);
    const source = {
      id: 'record-' + id,
      horseId: id,
      type: 'Registration',
      extractedTextPreview: secret,
      storagePath: workspaceId + '/registry/' + id + '.pdf',
      state: 'Ready',
    };
    rows.documents.push({
      ...base,
      document_id: source.id,
      document_type: source.type,
      title: secret,
      state: 'Ready',
      payload: source,
      storage_path: source.storagePath,
    });
    const ownershipKey = createHash('sha256')
      .update(JSON.stringify([source.id, id, source.type, '', source.storagePath, '', '', secret]))
      .digest('hex');
    const ownershipRecord = {
      ...base,
      legal_owner: secret,
      transfer_status: 'Clear',
      payload: {
        proofRequirements: [
          {
            documentId: source.id,
            status: 'verified',
            verifiedBy: 'Seller',
            verifiedAt: '2026-12-25',
            reviewAttestedAt: '2026-12-25',
            reviewedSourceKey: ownershipKey,
          },
        ],
      },
    };
    rows.ownership_records.push(ownershipRecord);
    const doc = {
      ...base,
      document_id: 'coggins-' + id,
      document_type: 'Coggins',
      title: secret,
      state: 'Ready',
      storage_path: workspaceId + '/coggins/' + id + '.pdf',
      payload: { summary: secret },
      extracted_data: { collectionDate: date, registrationNumber: registration, raw: secret },
    };
    rows.documents.push(doc);
    const context = { horse: { ...horse, registrationNumber: registration } };
    const packetId = 'packet-' + id;
    const seal = buildServerSaleCredential({
      packetId,
      horseId: id,
      context,
      ownershipRecord,
      documents: [doc],
      reviewDocuments: rows.documents,
      sealedAt: '2026-12-26',
    });
    rows.sale_packet_proofs.push({ ...base, packet_id: packetId, seal: { ...seal, sellerOnly: true } });
  }
  addHorse('a', 'Blue Moon', '000011', '2026-12-15');
  addHorse('b', 'Blue Moons', '000022', '2026-12-19');
  const db = {
    from(name) {
      let filtered = [...rows[name]],
        patch = null;
      const result = () => {
        if (patch) for (const item of filtered) Object.assign(item, patch);
        return { data: filtered, error: null };
      };
      return {
        select() {
          return this;
        },
        eq(field, value) {
          filtered = filtered.filter((x) => x[field] === value);
          return this;
        },
        is(field, value) {
          return this.eq(field, value);
        },
        gt(field, value) {
          filtered = filtered.filter((x) => x[field] > value);
          return this;
        },
        order() {
          return this;
        },
        limit(n) {
          filtered = filtered.slice(0, n);
          return this;
        },
        insert(item) {
          const row = {
            share_id: randomUUID(),
            revoked_at: null,
            expires_at: '2099-01-01T00:00:00Z',
            created_at: '2026-12-26T01:00:00Z',
            ...structuredClone(item),
          };
          rows[name].push(row);
          filtered = [row];
          return this;
        },
        update(body) {
          patch = body;
          return this;
        },
        single() {
          return this.maybeSingle();
        },
        maybeSingle() {
          if (filtered.length > 1) throw new Error('duplicate');
          return { data: result().data[0] || null, error: null };
        },
        then(resolve, reject) {
          return Promise.resolve(result()).then(resolve, reject);
        },
      };
    },
  };
  const services = {
    getSupabaseAdmin: () => db,
    requireWorkspaceAccess: async (token, id) => ({
      ok: id === workspaceId && token === 'seller',
      supabase: db,
      role: 'Admin',
      user: { email: 'qa@example.test' },
    }),
  };
  async function invoke(body, authorization = '') {
    if (body.email) throw new Error('no delivery in tests');
    const req = Object.assign(Readable.from([JSON.stringify(body)]), { method: 'POST', headers: { authorization } });
    const response = { status: 0, headers: {}, body: null };
    const res = {
      setHeader(name, value) {
        response.headers[name] = value;
      },
      end(bytes) {
        response.status = this.statusCode;
        response.body = Buffer.isBuffer(bytes) ? bytes : JSON.parse(bytes);
      },
    };
    await handleShare(req, res, services);
    return response;
  }
  return {
    rows,
    invoke,
    workspaceId,
    secret,
    firstLink: () => rows.private_packet_shares[0].share_id,
    replaceDate: (date) => {
      rows.documents.find((doc) => doc.document_id === 'coggins-a').extracted_data.collectionDate = date;
    },
  };
}
