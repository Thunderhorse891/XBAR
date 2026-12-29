import { randomUUID } from 'node:crypto';
import { readJsonBody, sendJson, getQuery } from './_lib/http.js';
import { requireWorkspaceAccess } from './_lib/supabase-admin.js';
import { requireRoleCapability } from './_lib/permissions.js';
import {
  checkSalePacketCapacity,
  checkStorageCapacity,
  getWorkspaceEntitlements,
  tierIncludesPlan,
} from './_lib/entitlements.js';
import { loadHorseContext, reviewedHealthSummary } from './_lib/horse-context.js';
import { createSectionedPdf, assemblePacketPdf } from './_lib/pdf.js';
import { sendEmail } from './_lib/email.js';
import { recordAuditEvent } from './_lib/audit.js';
import { buildServerSaleCredential, ownershipReviewSummary } from './_lib/sale-credential.js';
import { enforceRateLimit } from './_lib/rate-limit.js';
import { applyCors } from './_lib/cors.js';
import { packetOmissionSection, selectPacketDocuments } from './_lib/packet-selection.js';
import { sellerIdentity } from './_lib/workspace-identity.js';
import { normalizePacketBranding } from './_lib/packet-branding.js';
import {
  PACKET_FILE_NOT_STORED,
  PACKET_PATH_REFUSED,
  SELLER_FILE_REFUSED,
  SELLER_FILE_UNREADABLE,
  isWorkspaceObjectPath,
  safeDocumentSegment,
  signRecordedObjects,
} from './_lib/document-storage.js';

const DOCUMENT_BUCKET =
  process.env.SUPABASE_DOCUMENT_BUCKET || process.env.VITE_SUPABASE_DOCUMENT_BUCKET || 'horse-documents';
const PACKET_BUCKET = process.env.SUPABASE_SALE_PACKET_BUCKET || 'sale-packets';
// Buyer download links live 72 hours, not 1: a buyer forwards the packet to a
// partner, opens it on the weekend, or sits on it before deciding. A 1-hour
// link that dies before they look is a dead end; the email tells them exactly
// how to get a fresh one.
const SIGNED_URL_TTL_SECONDS = 72 * 3600;
const MAX_PACKET_ATTACHMENTS = 20;

/*
 * Support/contact email for buyer-facing copy. Canonical source is
 * src/lib/legalDocuments.ts (SUPPORT_CONTACT.email) — Erin's current support
 * address ("for now", not necessarily permanent); no company/postal address
 * has been provided, so the email goes out alone with no address line.
 * Mirrored here because api/* ships as plain JS and cannot import the TS
 * module; tests/api/salePacketEmail.test.mjs pins the two together so they
 * cannot drift. Env override wins so it can change without a code edit.
 */
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || 'Xbarje@gmail.com';

const RATE_LIMIT = { bucket: 'sale-packets', limit: 20, windowSeconds: 60 };

export default async function handler(req, res) {
  if (!applyCors(req, res, { methods: 'GET, POST, OPTIONS' })) {
    return;
  }

  const accessToken = req.headers.authorization?.replace(/^Bearer\s+/i, '').trim() || '';

  if (req.method === 'GET') {
    const query = getQuery(req);
    const workspaceId = query.workspaceId || '';
    const access = await requireWorkspaceAccess(accessToken, workspaceId);
    if (!access.ok) {
      return sendJson(res, access.status, { ok: false, message: access.message });
    }
    return listPackets(res, access, query.horseId || '');
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, message: 'Method not allowed.' });
  }

  if (!(await enforceRateLimit(req, res, RATE_LIMIT))) {
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return sendJson(res, 400, { ok: false, message: 'Request body must be valid JSON.' });
  }

  const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : '';
  const horseId = typeof body.horseId === 'string' ? body.horseId : '';
  if (!workspaceId || !horseId) {
    return sendJson(res, 400, { ok: false, message: 'workspaceId and horseId are required.' });
  }

  const access = await requireWorkspaceAccess(accessToken, workspaceId);
  if (!access.ok) {
    return sendJson(res, access.status, { ok: false, message: access.message });
  }
  const { supabase, user } = access;

  const denied = requireRoleCapability(access.role, 'manageSales');
  if (denied) return sendJson(res, 403, { ok: false, code: 'capability_required', message: denied });

  const entitlements = await getWorkspaceEntitlements(supabase, workspaceId, user?.email);
  if (!entitlements.ok) {
    return sendJson(res, entitlements.status, { ok: false, message: entitlements.message });
  }

  if (!tierIncludesPlan(entitlements.effectiveTier, 'Professional')) {
    return sendJson(res, 403, {
      ok: false,
      code: 'tier_required',
      message: `Sale packet assembly requires the Professional plan (current effective plan: ${entitlements.effectiveTier}).`,
      requiredPlan: 'Professional',
      currentPlan: entitlements.effectiveTier,
      billingState: entitlements.billingState,
    });
  }
  const capacity = await checkSalePacketCapacity(supabase, workspaceId, 1, entitlements.limits);
  if (!capacity.ok) {
    // A retryable "could not verify" is a 503 and is not a packet-limit
    // problem, so it must not carry the limit-reached code either.
    return sendJson(res, capacity.status ?? 403, {
      ok: false,
      code: capacity.retryable ? 'usage_unavailable' : 'sale_packet_limit_reached',
      message: capacity.message,
      currentPlan: entitlements.effectiveTier,
      billingState: entitlements.billingState,
    });
  }

  try {
    const loaded = await loadHorseContext(supabase, workspaceId, horseId, { requireProfile: true });
    if (!loaded.horse) {
      return sendJson(res, 404, { ok: false, message: `Horse ${horseId} not found in this workspace.` });
    }

    // Only the workspace profile read after authorization may supply seller
    // branding. Request-body branding and remote image URLs are never used.
    const packetBranding = normalizePacketBranding(loaded.context.workspace);

    const buyerName = typeof body.buyerName === 'string' ? body.buyerName.trim() : '';
    const buyerEmail = typeof body.buyerEmail === 'string' ? body.buyerEmail.trim().toLowerCase() : '';
    const watermarkText =
      typeof body.watermarkText === 'string' && body.watermarkText.trim()
        ? body.watermarkText.trim()
        : buyerName
          ? `Copy for ${buyerName} - ${new Date().toISOString().slice(0, 10)}`
          : '';

    // The internal selector treats [] as all documents. Never let a missing,
    // stale or malformed client selection broaden the seller's permission.
    // Legacy cover-only requests are safe only for a horse with no documents.
    const coverOnly = body.documentIds === undefined && loaded.documents.length === 0;
    const requestedIds = coverOnly ? [] : body.documentIds;
    if (
      !Array.isArray(requestedIds) ||
      (!coverOnly && !requestedIds.length) ||
      requestedIds.some((id) => typeof id !== 'string' || !id.trim()) ||
      new Set(requestedIds).size !== requestedIds.length
    ) {
      return sendJson(res, 400, {
        ok: false,
        code: 'invalid_document_selection',
        message: 'Review your selection and choose each approved document once.',
      });
    }
    // storage_path is editable by any workspace manager and the download below
    // uses the service role, so only canonical paths under this workspace are
    // read. A refused file is named to the seller with the fix, on the cover in
    // buyer-safe words, and audited.
    const refusedDocumentIds = [];
    const { packetDocs, unavailable } = selectPacketDocuments(loaded.documents, requestedIds, MAX_PACKET_ATTACHMENTS, {
      refuse: (doc) => {
        if (isWorkspaceObjectPath({ path: doc.storage_path, workspaceId })) return null;
        refusedDocumentIds.push(doc.document_id);
        return SELLER_FILE_REFUSED;
      },
    });
    if (refusedDocumentIds.length) {
      await recordAuditEvent(supabase, {
        workspaceId,
        actorUserId: user.id,
        action: 'storage.path_refused',
        entityType: 'horse',
        entityId: horseId,
        metadata: { rows: refusedDocumentIds.map((id) => `document:${id}`) },
      });
    }

    /*
     * What is IN the packet, which is not the same as what was selected for it.
     *
     * A download that fails is recorded in `unavailable`, and everything that
     * describes the packet has to agree with that. Keeping the failed document
     * in `packetDocs` meant the cover listed it under "Included Documents", the
     * database row and the API response claimed it, and — worst of the four —
     * the SEAL was computed over it. A buyer verifying that seal would have
     * been told the packet contains a Coggins that is not in it, by the one
     * mechanism in the product whose whole job is to be trustworthy.
     *
     * Stays parallel with `attachments`: same documents, same order.
     */
    const attachments = [];
    const includedDocs = [];
    for (const doc of packetDocs) {
      const { data, error } = await supabase.storage.from(DOCUMENT_BUCKET).download(doc.storage_path);
      if (error || !data) {
        // The seller is told to re-upload; the buyer's cover says only that the
        // file is unavailable (packetOmissionSection); the storage error itself
        // is for the operator.
        console.error('sale packet: stored document could not be downloaded', {
          workspaceId,
          documentId: doc.document_id,
          message: error?.message || 'no data',
        });
        unavailable.push(`${doc.title} (${SELLER_FILE_UNREADABLE})`);
        continue;
      }
      includedDocs.push(doc);
      attachments.push({
        label: `${doc.document_type}: ${doc.title}`,
        mimeType: doc.mime_type,
        bytes: new Uint8Array(await data.arrayBuffer()),
      });
    }

    if (!coverOnly && !includedDocs.length) {
      return sendJson(res, 409, {
        ok: false,
        code: 'packet_sources_unavailable',
        message: 'None of the selected records could be attached. Check the originals and select the records again.',
        unavailableDocuments: unavailable,
      });
    }

    if (buyerEmail && unavailable.length) {
      return sendJson(res, 409, {
        ok: false,
        code: 'packet_sources_unavailable',
        message: 'Some selected records were unavailable. Review the selection before emailing a buyer.',
        unavailableDocuments: unavailable,
      });
    }

    const context = { ...loaded.context, health: reviewedHealthSummary(includedDocs) };
    const ownershipRecord = loaded.ownershipRecord;

    // Identity + server-anchored seal are computed BEFORE the cover so the cover
    // can print the seal code and a buyer verification link. The seal is derived
    // from the workspace's authoritative records — never from client input — and
    // is the tamper-PROOF anchor a buyer verifies against.
    const packetId = `packet-${randomUUID()}`;
    // horse_id is free text a manager can write, so it is reduced to a plain
    // segment: the server must never write a path that leaves its workspace.
    // Lowercase like every other writer: prefix sweeps (account deletion) and
    // the storage census compare against workspaces.id::text, which is.
    const packetPath = `${workspaceId.toLowerCase()}/${safeDocumentSegment(horseId, 'horse')}/${packetId}.pdf`;
    // The buyer-facing seller identity with quick-start placeholders removed —
    // a packet must never present an invented company/ranch as the seller.
    // Resolved BEFORE the seal: the seal authenticates this same filtered
    // identity, so the seal and the PDF cover cannot disagree about who the
    // seller is.
    const identity = sellerIdentity(context.workspace);
    const seal = buildServerSaleCredential({
      packetId,
      horseId,
      context,
      ownershipRecord,
      reviewDocuments: loaded.documents,
      documents: includedDocs,
      sealedAt: new Date().toISOString(),
      sellerIdentity: identity,
      packetBranding,
    });
    const appOrigin =
      process.env.PUBLIC_APP_URL ||
      process.env.VITE_PUBLIC_APP_URL ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '') ||
      // Never print a dead relative path on the packet: without a configured
      // public URL the verify link falls back to the canonical domain.
      'https://xbar.app';
    // The SPA (and its public routes) is served under /app — the router basename.
    /*
     * Built here, not earlier: the download loop above appends to `unavailable`
     * too, so a file that was selected and then failed to come out of storage
     * has to reach the buyer's page along with the rest.
     */
    const omissionSection = packetOmissionSection(unavailable);

    // Point verification straight at the canonical path so the link never depends
    // on a bare-path redirect resolving first.
    const verifyUrl = `${appOrigin}/app/verify/${packetId}`;

    const coverBytes = await createSectionedPdf({
      title: `Sale Packet: ${context.horse.name}`,
      letterhead: packetBranding.displayName,
      customerLogoDataUrl: packetBranding.logoDataUrl,
      continuationHeaders: true,
      sections: [
        {
          heading: 'Horse Summary',
          lines: [
            `Name: ${context.horse.name}`,
            `Registration #: ${context.horse.registrationNumber || 'Not on file'} ${context.horse.registry ? `(${context.horse.registry})` : ''}`.trim(),
            `Breed: ${context.horse.breed || 'Not on file'}    Color: ${context.horse.color || 'Not on file'}`,
            `Foaled: ${context.horse.birthdate || 'Not on file'}    Sex: ${context.horse.gender || 'Not on file'}`,
            `Microchip: ${context.horse.microchip || 'Not on file'}`,
            `Latest Coggins test: ${context.health.lastCogginsDate ? context.health.lastCogginsDate + ' (attached records only)' : 'Not in this packet'}`,
            `Recorded owner (seller supplied): ${context.owner.name || 'Not on file'}`,
            ownershipReviewSummary(ownershipRecord, loaded.documents),
            'The seal detects changes to recorded information. It does not establish authenticity, legal title, liens, or authority to sell.',
          ],
        },
        {
          heading: 'Presented By',
          // Neutral when the workspace never set a business/ranch name: a
          // buyer-facing packet must not fall back to naming the platform —
          // and quick-start placeholders (My Ranch LLC, Main Ranch) are not
          // the seller's identity.
          lines: [
            packetBranding.displayName || 'A horse seller',
            ...(packetBranding.name ? [`Seller: ${packetBranding.name}`] : []),
            ...(packetBranding.email ? [`Email: ${packetBranding.email}`] : []),
            ...(packetBranding.phone ? [`Phone: ${packetBranding.phone}`] : []),
            ...(packetBranding.website ? [`Website: ${packetBranding.website}`] : []),
            buyerName ? `Prepared for: ${buyerName}` : 'Prepared for: prospective buyer',
            `Prepared on: ${context.today_date}`,
          ],
        },
        {
          heading: 'Included Documents',
          lines: includedDocs.length
            ? includedDocs.map((doc, index) => `${index + 1}. ${doc.document_type}: ${doc.title}`)
            : ['No stored documents were attached to this horse.'],
        },
        // Immediately after the included list, so a buyer reading what is in
        // the packet sees what is not without having to look for it.
        ...(omissionSection ? [omissionSection] : []),
        {
          heading: 'XBAR Verification Seal',
          lines: [
            `Seal code: ${seal.sealCode}`,
            `Packet code: ${packetId}`,
            `Verify this packet: ${verifyUrl}`,
            'XBAR sealed these facts on its servers when this packet was made.',
            'If the packet was altered afterward, the verification page will not match.',
          ],
        },
      ],
      footer: `XBAR sale packet · ${context.horse.name} · ${context.today_date}`,
    });

    // Download success does not mean a readable page made it into the PDF.
    // Stop before storing or sharing a packet whose cover and seal would
    // otherwise claim an attachment the renderer could not include.
    let incomplete = false;
    const packetBytes = await assemblePacketPdf({
      coverBytes,
      attachments,
      watermarkText,
      onOmission: () => {
        incomplete = true;
      },
    });
    if (incomplete) {
      return sendJson(res, 422, {
        ok: false,
        code: 'packet_attachment_unreadable',
        message: 'A selected file could not be added. Choose a readable PDF, JPEG or PNG and try again.',
      });
    }
    const packetSizeBytes = packetBytes.byteLength;

    // Reject before storing anything if this packet would exceed the plan's
    // storage cap (the DB trigger is the backstop, but a clean 403 beats a
    // post-upload database exception).
    const storage = await checkStorageCapacity(supabase, workspaceId, packetSizeBytes, entitlements.limits);
    if (!storage.ok) {
      // Propagate the gate's own status and code. A refusal because usage could
      // not be read is a retryable 503, not a quota violation — reporting it as
      // storage_limit_reached tells the customer to upgrade over a transient
      // database error, and stops clients treating it as retryable.
      return sendJson(res, storage.status ?? 403, {
        ok: false,
        code: storage.retryable ? 'usage_unavailable' : 'storage_limit_reached',
        message: storage.message,
        currentPlan: entitlements.effectiveTier,
        billingState: entitlements.billingState,
      });
    }

    const { data: stored, error: uploadError } = await supabase.storage
      .from(PACKET_BUCKET)
      .upload(packetPath, Buffer.from(packetBytes), { contentType: 'application/pdf', upsert: false });
    if (uploadError) {
      return sendJson(res, 502, {
        ok: false,
        code: 'packet_upload_failed',
        message: 'The packet file could not be stored.',
      });
    }

    if (stored?.path !== packetPath) {
      return sendJson(res, 502, {
        ok: false,
        code: 'packet_upload_failed',
        message: 'Storage did not confirm the packet file. No link was created.',
      });
    }

    const {
      data: saved,
      error: recordError,
      status: saveStatus,
    } = await supabase
      .from('sale_packets')
      .insert({
        workspace_id: workspaceId,
        packet_id: packetId,
        horse_id: horseId,
        created_by_user_id: user.id,
        packet_pdf_path: packetPath,
        watermark_text: watermarkText,
        shared_with_email: buyerEmail,
        document_ids: includedDocs.map((doc) => doc.document_id),
        status: 'ready',
        size_bytes: packetSizeBytes,
        payload: { buyerName, unavailable, attachmentCount: attachments.length, seal },
      })
      .select('workspace_id,packet_id,horse_id,packet_pdf_path,document_ids,status')
      .maybeSingle();
    // A lost insert response can follow a committed write. Only clean up on
    // a definite trigger or SQL constraint rejection, never on a timeout.
    if (
      recordError &&
      saveStatus >= 400 &&
      saveStatus < 500 &&
      (recordError.code === 'P0001' || /^23[0-9A-Z]{3}$/.test(recordError.code ?? ''))
    ) {
      await supabase.storage.from(PACKET_BUCKET).remove([packetPath]);
      const overLimit = /storage limit/i.test(recordError.message);
      return sendJson(res, overLimit ? 403 : 502, {
        ok: false,
        code: overLimit ? 'storage_limit_reached' : 'packet_record_rejected',
        message: overLimit
          ? `This sale packet would exceed the plan's ${entitlements.limits.storageLimitGb} GB storage limit. Upgrade to continue.`
          : 'The packet record was rejected. No link was issued.',
      });
    }

    // An ambiguous write may have succeeded. Keep the file for recovery
    // and do not issue a link or encourage a duplicate generation.
    if (
      recordError ||
      saved?.workspace_id !== workspaceId.toLowerCase() ||
      saved.packet_id !== packetId ||
      saved.horse_id !== horseId ||
      saved.packet_pdf_path !== packetPath ||
      saved.status !== 'ready' ||
      !Array.isArray(saved.document_ids) ||
      saved.document_ids.length !== includedDocs.length ||
      includedDocs.some((doc, index) => saved.document_ids[index] !== doc.document_id)
    ) {
      return sendJson(res, 502, {
        ok: false,
        code: 'packet_save_unconfirmed',
        message: 'XBAR could not confirm this packet was saved. No link was issued.',
      });
    }

    const { data: signed, error: signError } = await supabase.storage
      .from(PACKET_BUCKET)
      .createSignedUrl(packetPath, SIGNED_URL_TTL_SECONDS);
    const downloadUrl =
      !signError && typeof signed?.signedUrl === 'string' && /^https:\/\//i.test(signed.signedUrl)
        ? signed.signedUrl
        : '';

    let emailResult = { ok: false, skipped: true };
    if (buyerEmail && downloadUrl) {
      // The buyer sees the email as coming from the ranch, not the platform:
      // From carries the ranch's business name, replies go to the seller's ops
      // email, and the signature names the ranch with the support contact. No
      // phone or postal address is on file, so the signature carries neither —
      // invented contact details on a legal-adjacent document are worse than none.
      // Quick-start placeholders are filtered by sellerIdentity above: the
      // email must not present an invented company/ranch/mailbox as the seller.
      const sellerDisplayName = identity.business || identity.ranch;
      const replyTo = identity.email || user?.email || '';
      const senderName = identity.display || 'A horse seller';
      const esc = (value) =>
        String(value ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      const signatureLines = ['—', sellerDisplayName, SUPPORT_EMAIL].filter(Boolean);
      const emailText =
        `${senderName} shared a sale packet for ${context.horse.name}.\n\n` +
        `Download the packet here (link expires in 72 hours): ${downloadUrl}\n\n` +
        `If the link has expired, reply to this email or contact the seller and they'll send you a fresh one.\n\n` +
        signatureLines.join('\n');
      emailResult = await sendEmail({
        to: buyerEmail,
        fromName: sellerDisplayName,
        replyTo,
        subject: `Sale packet for ${context.horse.name}`,
        text: emailText,
        html:
          `<p>${esc(senderName)} shared a sale packet for <strong>${esc(context.horse.name)}</strong>.</p>` +
          `<p><a href="${esc(downloadUrl)}">Download the packet</a> (link expires in 72 hours).</p>` +
          `<p>If the link has expired, reply to this email or contact the seller and they&rsquo;ll send you a fresh one.</p>` +
          `<p>${signatureLines.map(esc).join('<br>')}</p>`,
      });
    }

    await recordAuditEvent(supabase, {
      workspaceId,
      actorUserId: user.id,
      action: 'sale_packet.created',
      entityType: 'sale_packet',
      entityId: packetId,
      metadata: {
        horseId,
        documents: includedDocs.length,
        buyerEmail: buyerEmail ? 'set' : '',
        emailed: Boolean(emailResult.ok),
        sealCode: seal.sealCode,
      },
    });

    if (!downloadUrl) {
      return sendJson(res, 502, {
        ok: false,
        code: 'packet_link_unavailable',
        message: 'The packet was saved but its private link could not be created.',
      });
    }
    return sendJson(res, 200, {
      ok: true,
      packetId,
      horseId,
      packetPdfPath: packetPath,
      downloadUrl,
      expiresInSeconds: SIGNED_URL_TTL_SECONDS,
      watermarkText,
      includedDocumentIds: includedDocs.map((doc) => doc.document_id),
      unavailableDocuments: unavailable,
      emailed: Boolean(emailResult.ok),
      emailMessage: emailResult.message || '',
      verifyUrl,
      seal: {
        version: seal.version,
        anchor: seal.anchor,
        digest: seal.digest,
        sealCode: seal.sealCode,
        sealedAt: seal.sealedAt,
        payload: seal.payload,
      },
    });
  } catch (error) {
    return sendJson(res, 500, { ok: false, message: `Sale packet assembly failed: ${error.message}` });
  }
}

async function listPackets(res, access, horseId) {
  const { supabase, workspaceId, user } = access;
  let query = supabase
    .from('sale_packets')
    .select('packet_id, horse_id, packet_pdf_path, watermark_text, shared_with_email, document_ids, status, created_at')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (horseId) {
    query = query.eq('horse_id', horseId);
  }

  const { data, error } = await query;
  if (error) {
    return sendJson(res, 500, { ok: false, message: error.message });
  }

  const rows = data || [];
  // packet_pdf_path is editable by any workspace manager; signRecordedObjects
  // signs only canonical paths under this workspace and says why when it won't.
  const signed = await signRecordedObjects({
    supabase,
    bucket: PACKET_BUCKET,
    paths: rows.map((row) => row.packet_pdf_path || ''),
    workspaceId,
    ttlSeconds: SIGNED_URL_TTL_SECONDS,
    emptyReason: PACKET_FILE_NOT_STORED,
    refusedReason: PACKET_PATH_REFUSED,
  });
  const refused = rows.filter((_, index) => signed[index].refused).map((row) => `packet:${row.packet_id}`);
  if (refused.length) {
    await recordAuditEvent(supabase, {
      workspaceId,
      actorUserId: user?.id,
      action: 'storage.path_refused',
      // Same labels as the export's event: the horse when the list was for one,
      // otherwise the workspace the list was for.
      entityType: horseId ? 'horse' : 'workspace',
      entityId: horseId || workspaceId,
      metadata: { rows: refused },
    });
  }
  const packets = rows.map((row, index) => ({
    packetId: row.packet_id,
    horseId: row.horse_id,
    watermarkText: row.watermark_text,
    sharedWithEmail: row.shared_with_email,
    documentIds: row.document_ids,
    status: row.status,
    createdAt: row.created_at,
    downloadUrl: signed[index].url || '',
    expiresInSeconds: SIGNED_URL_TTL_SECONDS,
    ...(signed[index].unavailable ? { downloadUnavailable: signed[index].unavailable } : {}),
  }));

  return sendJson(res, 200, { ok: true, packets });
}
