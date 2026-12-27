import { createHash } from 'node:crypto';
import { serverSealCode } from './sale-credential.js';
import { validatePacketLogo } from './packet-branding.js';
import { sendJson, getQuery, readJsonBody } from './http.js';
import { getSupabaseAdmin } from './supabase-admin.js';
import { enforceRateLimit } from './rate-limit.js';
import { applyCors } from './cors.js';

/*
 * Public, anonymous packet verification.
 *
 *   GET  /api/buyer/verify?packetId=packet-...
 *   POST /api/buyer/verify   { packetId }
 *
 * A buyer holding a sale packet (and its printed seal code) can confirm the
 * packet against XBAR's OWN record. We look up the protected issuance record by its
 * unguessable packet id and return the server-anchored seal we computed and
 * stored at generation time, plus the buyer-facing facts it covers. Because the
 * seal was computed server-side from authoritative records — not from the
 * delivered bundle — a buyer comparing what XBAR sealed against the copy they
 * were sent will catch any alteration. This endpoint never returns the PDF, only
 * the seal and the facts under it.
 *
 * Anonymous by design, so it is per-IP rate limited.
 */

const RATE_LIMIT = { bucket: 'buyer-verify', limit: 30, windowSeconds: 60 };

/** Safely JSON-parse a value that may already be an object (Supabase jsonb) or a
 * string, returning null on anything unparseable. */
function asObject(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function str(value) {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

/**
 * Turn a protected sale_packet_proofs row into the buyer-facing result.
 * A legacy delivery row can establish existence, never provenance.
 * Pure and dependency-free so it can be unit-tested without a database.
 *
 *  - row is null / undefined         -> { found: false }
 *  - row has no server-anchored seal  -> { found: true, anchored: false }
 *  - row has a server seal            -> { found: true, anchored: true, seal, facts }
 *
 * `facts` are derived from the seal's own canonical payload (what was actually
 * hashed), so they always match the digest a buyer can recompute.
 */
export function summarizeSealedPacket(row) {
  if (!row) return { found: false };

  const seal = asObject(row.seal);
  if (!seal || seal.anchor !== 'server' || !seal.digest) {
    // Packet exists but predates server anchoring, or was a local-only build.
    return { found: true, anchored: false };
  }

  // Hash the exact stored canonical string, never rebuild historical packets
  // with today's credential schema. v1/v2 seals remain independently valid.
  if (typeof seal.payload !== 'string') return { found: true, anchored: false };
  const digest = createHash('sha256').update(seal.payload, 'utf8').digest('hex');
  const sealed = asObject(seal.payload);
  if (
    !sealed ||
    digest !== seal.digest ||
    (sealed.version !== undefined && sealed.version !== (seal.version ?? 1)) ||
    (sealed.sealedAt !== undefined && sealed.sealedAt !== seal.sealedAt) ||
    serverSealCode(digest) !== seal.sealCode ||
    typeof row.packet_id !== 'string' ||
    sealed.packetId !== row.packet_id
  ) {
    return { found: true, anchored: false };
  }
  const seller = asObject(sealed.seller) || {};
  let logo;
  try {
    logo = validatePacketLogo(seller.logoDataUrl);
  } catch {
    return { found: true, anchored: false };
  }
  const logoDigest = logo ? createHash('sha256').update(logo.bytes).digest('hex') : '';
  if (Number(sealed.version) >= 3 && str(seller.logoDigest) !== logoDigest) {
    return { found: true, anchored: false };
  }
  const horse = asObject(sealed.horse) || {};
  const owner = asObject(sealed.owner) || {};
  const transfer = asObject(sealed.transfer) || {};
  const workspace = asObject(sealed.workspace) || {};
  const documents = Array.isArray(sealed.documents) ? sealed.documents : [];

  return {
    found: true,
    anchored: true,
    seal: {
      version: seal.version ?? 1,
      anchor: 'server',
      sealCode: str(seal.sealCode),
      digest: str(seal.digest),
      sealedAt: str(seal.sealedAt),
    },
    facts: {
      horseName: str(horse.name),
      barnName: str(horse.barnName),
      registry: str(horse.registry),
      registrationNumber: str(horse.registrationNumber),
      breed: str(horse.breed),
      sex: str(horse.gender),
      color: str(horse.color),
      legalOwner: str(owner.legalOwner),
      transferStatus: str(transfer.status),
      // The sealed seller identity, so a buyer can compare the PDF's
      // "Presented By" against what XBAR actually sealed: a packet whose
      // presenter line was edited while the packet code was kept still
      // verifies as unaltered, but the mismatch is now visible.
      sellerBusinessName: str(workspace.businessName),
      sellerRanchName: str(workspace.ranchName),
      sellerDisplayName: str(seller.displayName),
      sellerName: str(seller.name),
      sellerEmail: str(seller.email),
      sellerPhone: str(seller.phone),
      sellerWebsite: str(seller.website),
      sellerLogoDataUrl: logo?.dataUrl || '',
      sellerLogoDigest: logoDigest,
      documents: documents.map((doc) => ({ type: str(doc.type), title: str(doc.title) })),
      sealedAt: str(seal.sealedAt),
    },
  };
}

function resolvePacketId(req) {
  const query = getQuery(req);
  return str(query.packetId).trim();
}

export default async function handler(req, res) {
  if (!applyCors(req, res, { methods: 'GET, POST, OPTIONS' })) {
    return;
  }

  if (req.method !== 'GET' && req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, message: 'Method not allowed.' });
  }

  if (!(await enforceRateLimit(req, res, RATE_LIMIT))) {
    return;
  }

  // Access can change; stale facts must never survive a blocked/revoked proof.
  res.setHeader('Cache-Control', 'no-store');

  let packetId = resolvePacketId(req);
  if (!packetId && req.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { ok: false, message: 'Request body must be valid JSON.' });
    }
    packetId = str(body?.packetId).trim();
  }

  if (!packetId) {
    return sendJson(res, 400, { ok: false, message: 'A packetId is required to verify a packet.' });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return sendJson(res, 503, { ok: false, message: 'The verification service is not configured.' });
  }

  const { data: proof, error } = await supabase
    .from('sale_packet_proofs')
    .select('packet_id, seal')
    .eq('packet_id', packetId)
    .maybeSingle();

  if (error) {
    return sendJson(res, 502, { ok: false, message: 'Verification is temporarily unavailable. Try again.' });
  }

  // The packet id inside a private master is not buyer authorization.
  if (proof?.seal?.sellerOnly)
    return sendJson(res, 404, { ok: false, found: false, message: 'Ask the seller for a reviewed buyer link.' });
  let summary = summarizeSealedPacket(proof);
  if (!proof) {
    // Legacy/local packet records can establish existence only. Never read the
    // mutable payload or return sealed facts on this fallback.
    const { data: legacy, error: legacyError } = await supabase
      .from('sale_packets')
      .select('packet_id')
      .eq('packet_id', packetId)
      .limit(1)
      .maybeSingle();
    if (legacyError) {
      return sendJson(res, 502, { ok: false, message: 'Verification is temporarily unavailable. Try again.' });
    }
    summary = legacy ? { found: true, anchored: false } : { found: false };
  }
  if (!summary.found) {
    return sendJson(res, 404, {
      ok: true,
      found: false,
      message: 'No packet with that code was found in XBAR’s records.',
    });
  }
  if (!summary.anchored) {
    return sendJson(res, 200, {
      ok: true,
      found: true,
      anchored: false,
      message: 'This packet exists but has no verified seal on record. Ask the seller to regenerate it.',
    });
  }

  return sendJson(res, 200, {
    ok: true,
    found: true,
    anchored: true,
    seal: summary.seal,
    facts: summary.facts,
  });
}
