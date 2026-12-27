import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { readJsonBody, sendJson } from './http.js';
import { applyCors } from './cors.js';
import { enforceRateLimit } from './rate-limit.js';
import { getSupabaseAdmin, requireWorkspaceAccess } from './supabase-admin.js';
import { hasRoleCapability } from './permissions.js';
import { getWorkspaceEntitlements, tierIncludesPlan } from './entitlements.js';
import { loadHorseContext } from './horse-context.js';
import { reviewedDocument } from './document-review.js';
import { ownershipReviewCounts } from './sale-credential.js';
import { summarizeSealedPacket } from './buyer-verify.js';
import { createSectionedPdf, toDrawableText } from './pdf.js';
import { packetAppOrigin, sendApprovedPacketEmail } from '../sale-packets.js';
import { sellerIdentity } from './workspace-identity.js';

const table = 'private_packet_shares';
const digest = (value) => createHash('sha256').update(value).digest('hex');
const fields = {
  breed: 'Breed',
  color: 'Color',
  gender: 'Sex',
  registry: 'Registry',
  registrationNumber: 'Registration number',
};
const types = [
  'Registration',
  'Coggins',
  'Vet Record',
  'Transfer Packet',
  'Bill of Sale',
  'Insurance',
  'Ownership Memo',
  'Media Kit',
];
const dateFields = {
  collectionDate: 'Collected',
  testDate: 'Tested',
  examDate: 'Examined',
  issueDate: 'Issued',
  expirationDate: 'Expires',
};
const safe = z
  .string()
  .trim()
  .min(1)
  .max(150)
  .refine((v) => !/[<>@]|https?:\/\/|www\./i.test(v) && toDrawableText(v) === v);
const copySchema = z
  .object({
    name: safe,
    fields: z.array(z.object({ label: z.enum(Object.values(fields)), value: safe }).strict()).max(5),
    records: z
      .array(
        z
          .object({
            type: z.enum(types),
            dates: z.array(z.object({ label: z.enum(Object.values(dateFields)), value: z.iso.date() }).strict()).max(5),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();
const selection = {
  fields: z.array(z.enum(Object.keys(fields))).max(5),
  records: z.array(z.number().int().min(0).max(19)).min(1).max(20),
};
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const output = z.union([z.literal('page'), z.literal('pdf'), z.number().int().min(0).max(19)]);
const seller = { workspaceId: z.string().uuid() };
const issue = { ...seller, packetId: z.string().min(1).max(120) };
const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open'), token, output }).strict(),
  z.object({ action: z.literal('list'), ...seller }).strict(),
  z.object({ action: z.literal('revoke'), ...seller, id: z.string().uuid() }).strict(),
  z.object({ action: z.literal('options'), ...issue }).strict(),
  z.object({ action: z.literal('preview'), ...issue, ...selection, output, approval: z.string().optional() }).strict(),
  z
    .object({
      action: z.literal('publish'),
      ...issue,
      ...selection,
      approval: z.string().regex(/^[a-f0-9]{64}$/),
      email: z.email().optional(),
    })
    .strict(),
]);
const key = (value) =>
  String(value ?? '')
    .replace(/[\s-]/g, '')
    .toUpperCase();
class NeedsReview extends Error {}
function requireReview(condition) {
  if (!condition) throw new NeedsReview();
}

// Rebuild buyer copies from selected facts only. Never copy bytes or text
// layers from the source, or derive a display label from a private filename.
export function packetOptions({ packet_id, seal, documents, horse }) {
  const proof = summarizeSealedPacket({ packet_id, seal });
  requireReview(proof.anchored);
  const issued = JSON.parse(seal.payload);
  requireReview(issued.horse.name === horse.name && issued.documents.length > 0 && issued.documents.length <= 20);
  const options = Object.entries(fields).flatMap(([id, label]) => {
    const value = issued.horse[id];
    if (!value || !safe.safeParse(value).success) return [];
    requireReview(value === horse[id]);
    return [{ id, label, value }];
  });
  const records = issued.documents.map((source) => {
    const doc = documents.find((row) => row.document_id === source.id);
    requireReview(
      doc &&
        doc.horse_id === issued.horseId &&
        reviewedDocument(doc) &&
        doc.storage_path &&
        !doc.payload?.batchReviewNote &&
        source.type === doc.document_type &&
        types.includes(source.type) &&
        source.title === doc.title,
    );
    const facts = doc.extracted_data || {};
    for (const values of [facts, doc.payload?.entities || {}]) {
      for (const [printed, expected] of [
        [values.registrationNumber, horse.registrationNumber],
        [values.aqhaNumber, horse.registrationNumber],
        [values.microchip, horse.microchip],
        [values.microchipId, horse.microchip],
      ]) {
        if (printed && expected) requireReview(key(printed) === key(expected));
      }
    }
    const dates = Object.entries(dateFields).flatMap(([id, label]) => {
      const date = z.iso.date().safeParse(facts[id]);
      return date.success ? [{ label, value: date.data }] : [];
    });
    return { type: source.type, dates };
  });
  requireReview(safe.safeParse(horse.name).success);
  return { name: horse.name, fields: options, records };
}
export function approvedCopy(options, fieldIds, indices) {
  const selected = options.fields
    .filter((field) => fieldIds.includes(field.id))
    .map(({ label, value }) => ({ label, value }));
  requireReview(selected.length === fieldIds.length && new Set(indices).size === indices.length);
  const copy = copySchema.safeParse({
    name: options.name,
    fields: selected,
    records: indices.map((i) => options.records[i]),
  });
  requireReview(copy.success);
  return copy.data;
}
export function buyerPdf(copy, index) {
  const records = index === undefined ? copy.records : [copy.records[index]];
  const lines = (entries) => entries.map((entry) => entry.label + ': ' + entry.value);
  return createSectionedPdf({
    title: copy.name,
    letterhead: 'XBAR',
    continuationHeaders: true,
    sections: [
      {
        heading: 'Seller-reviewed horse records',
        lines: [
          ...lines(copy.fields),
          'Seller-provided summaries only. These are not original certificates or independent verification.',
        ],
      },
      ...records.map((record) => ({
        heading: record.type,
        lines: record.dates.length ? lines(record.dates) : ['No dates provided.'],
      })),
    ],
    footer: 'XBAR  /  Seller-reviewed record copy',
  });
}
const deny = (res, status, message) => sendJson(res, status, { ok: false, message });
const unavailable = (res) => deny(res, 404, 'This link is unavailable or has expired. Ask the seller for a new link.');
async function render(res, copy, output, approval) {
  if (output === 'page') return sendJson(res, 200, { ok: true, copy, approval });
  if (typeof output === 'number' && !copy.records[output]) return unavailable(res);
  const pdf = await buyerPdf(copy, output === 'pdf' ? undefined : output);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="xbar-records.pdf"');
  return res.end(Buffer.from(pdf));
}

export async function handleShare(req, res, services = { getSupabaseAdmin, requireWorkspaceAccess }) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (!applyCors(req, res)) return;
  if (req.method !== 'POST') return deny(res, 405, 'Use POST.');
  if (!(await enforceRateLimit(req, res, { bucket: 'approved-packet', limit: 60, windowSeconds: 60 }))) return;
  let body;
  try {
    body = requestSchema.parse(await readJsonBody(req));
  } catch {
    return deny(res, 400, 'Invalid packet request.');
  }
  try {
    if (body.action === 'open') {
      const db = services.getSupabaseAdmin();
      if (!db) return deny(res, 503, 'The packet service is unavailable.');
      const { data, error } = await db
        .from(table)
        .select('snapshot')
        .eq('token_hash', digest(body.token))
        .is('revoked_at', null)
        .gt('expires_at', new Date().toISOString())
        .maybeSingle();
      if (error) throw error;
      const checked = copySchema.safeParse(data?.snapshot);
      if (!checked.success) return unavailable(res);
      return await render(res, checked.data, body.output);
    }
    const { workspaceId } = body;
    const access = await services.requireWorkspaceAccess(
      req.headers.authorization?.replace(/^Bearer\s+/i, '') || '',
      workspaceId,
    );
    if (
      !access.ok ||
      !hasRoleCapability(access.role, 'manageSales') ||
      !hasRoleCapability(access.role, 'manageSharedAccess')
    )
      return deny(res, 403, 'Seller permission required.');
    const { supabase: db, user } = access;
    // A downgrade must never strand a seller with an active link.
    if (body.action === 'revoke') {
      const { data, error } = await db
        .from(table)
        .update({ revoked_at: new Date().toISOString() })
        .eq('workspace_id', workspaceId)
        .eq('share_id', body.id)
        .is('revoked_at', null)
        .select('share_id')
        .maybeSingle();
      if (error) throw error;
      if (data?.share_id !== body.id) return unavailable(res);
      return sendJson(res, 200, { ok: true });
    }
    if (body.action === 'list') {
      const { data, error } = await db
        .from(table)
        .select('share_id,horse_id,created_at,expires_at')
        .eq('workspace_id', workspaceId)
        .is('revoked_at', null)
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false });
      if (error || !data) throw new Error();
      return sendJson(res, 200, { ok: true, links: data });
    }
    const plan = await getWorkspaceEntitlements(db, workspaceId, user.email);
    if (!plan.ok) return deny(res, 503, 'Could not check plan access.');
    if (!tierIncludesPlan(plan.effectiveTier, 'Professional')) return deny(res, 403, 'Professional access required.');
    const { data: proof, error } = await db
      .from('sale_packet_proofs')
      .select('packet_id,seal')
      .eq('workspace_id', workspaceId)
      .eq('packet_id', body.packetId)
      .maybeSingle();
    if (error) throw error;
    if (!proof?.seal?.sellerOnly || !summarizeSealedPacket(proof).anchored) return unavailable(res);
    const { horseId } = JSON.parse(proof.seal.payload);
    const current = await loadHorseContext(db, workspaceId, horseId, { requireProfile: true });
    requireReview(current.horse && current.horse.horse_id === horseId);
    const review = ownershipReviewCounts(current.ownershipRecord, current.documents);
    requireReview(
      review.total > 0 &&
        review.total === review.reviewed &&
        current.ownershipRecord?.transfer_status === 'Clear' &&
        current.ownershipRecord.legal_owner?.trim() &&
        !current.horse.payload?.archive,
    );
    const options = packetOptions({ ...proof, documents: current.documents, horse: current.context.horse });
    if (body.action === 'options') return sendJson(res, 200, { ok: true, options });
    const copy = approvedCopy(options, body.fields, body.records);
    const approval = digest(JSON.stringify([workspaceId, body.packetId, body.fields, body.records, copy]));
    if (body.action === 'preview' && body.output !== 'page') requireReview(approval === body.approval);
    if (body.action === 'preview') return await render(res, copy, body.output, approval);
    requireReview(approval === body.approval);
    const secret = randomBytes(32).toString('base64url');
    const { data: result, error: writeError } = await db
      .from(table)
      .insert({
        workspace_id: workspaceId,
        horse_id: horseId,
        packet_id: body.packetId,
        token_hash: digest(secret),
        snapshot: copy,
      })
      .select('share_id,expires_at')
      .single();
    if (writeError || !result?.share_id || !result.expires_at) throw new Error();
    // Use a fragment: the page GET, browser referrer and access logs don't need the secret.
    const url = new URL('/app/packet#' + secret, packetAppOrigin()).href;
    let emailed = false;
    if (body.email) {
      try {
        const delivery = await sendApprovedPacketEmail({
          identity: sellerIdentity(current.context.workspace),
          user,
          buyerEmail: body.email,
          horseName: copy.name,
          downloadUrl: url,
        });
        emailed = Boolean(delivery.ok);
      } catch {
        emailed = false;
      }
    }
    return sendJson(res, 201, { ok: true, url, id: result.share_id, expiresAt: result.expires_at, emailed });
  } catch (error) {
    if (error instanceof NeedsReview)
      return deny(res, 409, 'Packet selection or evidence changed. Check the records and preview again.');
    return deny(res, 503, 'Could not verify the packet. Refresh your active links before retrying.');
  }
}
export default function approvedPacketHandler(req, res) {
  return handleShare(req, res);
}
