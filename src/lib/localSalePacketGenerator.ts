import { documentShareStatus } from '../features/documents/review.js';
import { PacketSourceError } from './salePacketGuidance.js';
import { assessOwnershipDocument, isOwnershipProofReviewed } from './ownershipDocumentReview.js';
import { buildBuyerPacketReleaseGate } from './buyerPacketReleaseGate.js';
import { toPublicPassport } from './buyerSafePassport.js';
import { type SaleCredential, buildSaleCredential } from './saleCredential.js';
import { sha256Bytes } from './sha256.js';
import { base64ToBytes } from './localFileVault.js';
import { type PacketDisclosure, toPacketDisclosure } from './salePacketDisclosure.js';
import { PACKET_VERIFIER_SCRIPT } from './packetVerifierScript.js';
import { normalizePacketBranding } from '../../api/_lib/packet-branding.js';
import { validatePacketLogoRaster } from '../../api/_lib/packet-branding-raster.js';
import type { LocalPacketAttachment, UnattachedDocument } from './localPacketAttachments.js';
import type { DocumentRecord, HorseRecord, OwnershipRecord, WorkspaceProfile } from '../types/xbar.js';

import { isBuyerSafeDocumentType } from '../../api/_lib/packet-types.js';
export { isBuyerSafeDocumentType };

/*
 * The packet stylesheet, byte-for-byte identical in every packet.
 *
 * It used to interpolate the watermark font size, which made the CSS
 * per-packet and therefore unsealable — and CSS alone is enough to forge a
 * verdict: hide the verifier's output element and draw a PASS with a
 * pseudo-element, and an altered packet reads as verified. The two sizes are
 * now two classes, so this string is a constant the verifier can pin by
 * digest. `packetVerifierCsp` fails if the digest in the verifier drifts
 * from this text.
 */
export const PACKET_STYLESHEET = `@page{margin:0.65in}body{font-family:Arial,sans-serif;margin:0;color:#15202b;background:#fff;line-height:1.5}.packet{position:relative;padding:34px}.watermark{position:fixed;top:44%;left:50%;width:74vw;line-height:1.06;text-align:center;letter-spacing:.18em;color:rgba(17,38,66,.06);transform:translate(-50%,-50%) rotate(-22deg);transform-origin:center;font-weight:800;z-index:0;pointer-events:none}.watermark--tight{font-size:78px}.watermark--wide{font-size:clamp(32px,5vw,54px)}.content{position:relative;z-index:1}header{border-bottom:3px solid #17202a;padding-bottom:18px;margin-bottom:22px}.eyebrow{text-transform:uppercase;letter-spacing:.18em;font-size:11px;color:#315a86;font-weight:700}h1{font-size:28px;margin:8px 0 4px}h2{font-size:15px;margin:24px 0 8px;text-transform:uppercase;letter-spacing:.08em;color:#17202a}.meta{display:flex;gap:12px;flex-wrap:wrap;color:#526273;font-size:12px}.notice{border:1px solid #d7c37a;background:#fff9e6;padding:12px;margin:14px 0}.blocker{border:1px solid #e6a1a1;background:#fff1f1;padding:12px;margin:14px 0}.clear{border:1px solid #9fd7b1;background:#effaf3;padding:12px;margin:14px 0}.seal{border:2px solid #17202a;border-radius:8px;background:#f7fafc;padding:16px;margin:0 0 18px}.seal__code{font-family:'Courier New',monospace;font-size:22px;font-weight:800;letter-spacing:.12em;color:#17202a}.seal__meta{font-size:12px;color:#526273;margin-top:2px}.seal__note{font-size:12px;margin:10px 0}.seal__facts{margin:8px 0 0;font-size:12px}.seal__facts ul{margin:6px 0 0}.seal__facts li{margin-bottom:3px}.seal__digest{font-family:'Courier New',monospace;font-size:10px;color:#64748b;word-break:break-all;margin-top:10px;border-top:1px dashed #cbd5e1;padding-top:8px}.verify{margin-top:12px;border-top:1px dashed #cbd5e1;padding-top:10px;font-size:12px}.verify__lead{margin:6px 0}.verify__btn{font:inherit;font-weight:700;padding:7px 13px;border:1px solid #17202a;border-radius:5px;background:#17202a;color:#fff;cursor:pointer}.verify__out{margin-top:8px;padding:9px 11px;border:1px solid #d8dee6;background:#fff;white-space:pre-wrap;word-break:break-word;font-family:'Courier New',monospace;font-size:11px}.verify__out[data-state="pass"]{border-color:#9fd7b1;background:#effaf3}.verify__out[data-state="fail"]{border-color:#e6a1a1;background:#fff1f1}.verify__manual{margin-top:10px}.verify__manual summary{cursor:pointer;font-weight:700}.verify__manual code{background:#eef2f6;padding:1px 4px}.verify__payload{white-space:pre-wrap;word-break:break-all;font-family:'Courier New',monospace;font-size:10px;background:#fff;border:1px solid #d8dee6;padding:9px;max-height:260px;overflow:auto}@media print{.verify__btn{display:none}.verify__manual[open] .verify__payload{max-height:none}}table{width:100%;border-collapse:collapse;margin-top:8px}th,td{border:1px solid #d8dee6;padding:8px;text-align:left;vertical-align:top;font-size:12px}th{width:30%;background:#f4f7fa}ul{margin-top:8px}li{margin-bottom:4px}.doc-card{border:1px solid #d8dee6;padding:10px;margin:8px 0}.doc-card strong{display:block}.file-list{list-style:none;padding:0;margin:10px 0 0}.file-list li{display:flex;justify-content:space-between;gap:12px;align-items:baseline;border:1px solid #d8dee6;padding:9px 11px;margin-bottom:6px}.file-list a{color:#1d4e7c;font-weight:700;word-break:break-word}.file-size{color:#64748b;font-size:11px;white-space:nowrap}.disclosure-note{font-size:12px;color:#526273;margin:10px 0 0}.footer{margin-top:26px;border-top:1px solid #d8dee6;padding-top:10px;font-size:11px;color:#64748b}.signature-grid{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-top:24px}.signature-line{border-top:1px solid #17202a;padding-top:8px;font-size:12px}@media print{body{background:#fff}.packet{padding:0}}`;

export type LocalSalePacketDocument = {
  id: string;
  title: string;
  type: DocumentRecord['type'];
  uploadedAt: string;
  summary: string;
  confidence: number;
  buyerSafe: boolean;
};

export type LocalSalePacket = {
  title: string;
  fileName: string;
  html: string;
  plainText: string;
  blockers: string[];
  warnings: string[];
  includedDocuments: LocalSalePacketDocument[];
  /** How many of those documents' files are actually embedded in the packet. */
  attachedFiles: number;
  /** Selected documents whose file could not be embedded, and why. */
  unattachedDocuments: UnattachedDocument[];
  packetScore: number;
  releaseStatus: string;
  credential: SaleCredential;
};

function escapeHtml(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function cleanFileName(value: string) {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'xbar-sale-packet'
  );
}

/** `1.4 MB` — sized for a human deciding whether to open it on a phone. */
function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function money(value: number) {
  return value ? `$${value.toLocaleString()}` : 'Not listed';
}

function row(label: string, value: unknown) {
  return `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value || 'Not provided')}</td></tr>`;
}

/*
 * A seller contact row, its value in a cell the packet's verifier finds by name
 * and compares with the sealed record. The contact block is where a buyer
 * learns whom to write to and pay, so an edit to it must fail the check, not
 * merely differ from a readout the buyer may never compare.
 */
function sellerRow(label: string, field: 'name' | 'ranch' | 'business' | 'email' | 'phone' | 'website', value: string) {
  return `<tr><th>${escapeHtml(label)}</th><td id="xbar-seller-${field}">${escapeHtml(value)}</td></tr>`;
}

/**
 * Who the packet says prepared it: the seller's own name and ranch, never a
 * workspace role.
 *
 * The generator used to print `Generated by ${generatedBy}`, and every caller
 * passed the workspace role — so a buyer reading the packet met "Ranch
 * Manager", a job title, not a person. A role is how the app addresses the
 * seller; it is not a byline. When no name or ranch is on file the byline is
 * omitted rather than filled with a role.
 */
export function resolveSellerByline(workspaceProfile?: WorkspaceProfile): string {
  const branding = normalizePacketBranding(workspaceProfile);
  return [branding.name, branding.displayName].filter(Boolean).join(' · ');
}

export function getBuyerSafePacketDocuments(documents: DocumentRecord[], horseId: string): LocalSalePacketDocument[] {
  return (
    documents
      // The name promised a buyer-safe set and the filter did not deliver one: it
      // returned every Ready document with a `buyerSafe` flag attached, which
      // nothing downstream read. Once the packet embeds the FILES, that is the
      // difference between listing a breeding contract's title and sending its
      // full contents to a stranger.
      .filter(
        (record) => record.horseId === horseId && record.state === 'Ready' && isBuyerSafeDocumentType(record.type),
      )
      .filter((record) => documentShareStatus(record) === 'Ready to Share')
      .map((record) => ({
        id: record.id,
        title: record.title,
        type: record.type,
        uploadedAt: record.uploadedAt,
        // Selecting an original does not approve the workspace's free-text notes.
        summary: '',
        confidence: record.confidence,
        buyerSafe: isBuyerSafeDocumentType(record.type),
      }))
  );
}

// The saved original and its seal must describe the same set of files as
// the PDF. A selected but unreadable source belongs in omissions only.
function includedPacketDocuments(
  params: Pick<PacketCredentialParams, 'horse' | 'documents' | 'selectedDocumentIds' | 'attachments'>,
) {
  const selected = new Set(params.selectedDocumentIds);
  const eligible = getBuyerSafePacketDocuments(params.documents, params.horse.id).filter((doc) => selected.has(doc.id));
  if (!params.attachments) return eligible; // Metadata-only credential for a recorded build.
  const attached = new Set(params.attachments.map((file) => file.id));
  if (selected.size && !attached.size)
    throw new PacketSourceError('None of the selected originals could be read on this device.');
  const included = eligible.filter((doc) => attached.has(doc.id));
  if (
    attached.size !== params.attachments.length ||
    included.length !== attached.size ||
    new Set(included.map((doc) => doc.id)).size !== attached.size
  )
    throw new PacketSourceError('The attached files no longer match the approved selection.');
  return included;
}

/**
 * The watermark a packet is stamped AND sealed with.
 *
 * One function because the two must agree. The renderer resolved
 * `params.watermark?.trim() || 'XBAR'` inline; had the sealer repeated that
 * expression they would have looked equivalent and drifted the first time one
 * side was edited — the same hazard the `disclosure` parameter below exists to
 * avoid. A packet whose printed watermark and sealed watermark disagree is
 * worse than one with neither: the verifier would report tampering on an
 * untouched packet.
 */
export function resolvePacketWatermark(raw?: string): string {
  return raw?.trim() || 'XBAR';
}

export type PacketCredentialParams = {
  horse: HorseRecord;
  documents: DocumentRecord[];
  ownershipRecord?: OwnershipRecord;
  /**
   * The buyer-safe fields this credential seals — REQUIRED, and passed in
   * rather than derived here.
   *
   * `buildLocalSalePacket` renders from the very same object it hands over, so
   * the page and the seal cannot describe different facts. Deriving it twice
   * from the same inputs would look equivalent and quietly stop being so the
   * moment one caller forgot an argument: sealing without `workspaceProfile`
   * covers an empty owner entity while the page prints the workspace default.
   */
  disclosure: PacketDisclosure;
  selectedDocumentIds: string[];
  generatedBy: string;
  /**
   * The workspace profile. REQUIRED: the seller contact block is buyer-visible
   * and sealed, so the seal must resolve it from the same profile the page
   * renders — sealing with no profile covers blank name/ranch/email while the
   * page prints the real ones, and a buyer could alter the visible contact
   * block without changing the digest.
   */
  workspaceProfile: WorkspaceProfile;
  /**
   * Files physically embedded in the packet, sealed by their bytes.
   *
   * Omitted by callers that only record a packet — the cloud path and the
   * store's fallback — where there is nothing embedded to fingerprint.
   */
  attachments?: LocalPacketAttachment[];
  /**
   * The buyer watermark, sealed alongside the facts.
   *
   * Optional here and resolved with `resolvePacketWatermark`, so a caller that
   * records a packet without rendering one still seals the same default the
   * renderer would have printed.
   */
  watermark?: string;
  now?: Date;
};

/**
 * SHA-256 of the hero photo's bytes when they are in hand at seal time (a
 * data: URL). Remote URLs seal by URL — see CredentialSeller.heroPhotoDigest.
 */
function photoContentDigest(photoUrl: string): string {
  if (!photoUrl.startsWith('data:')) return '';
  const comma = photoUrl.indexOf(',');
  if (comma < 0) return '';
  return sha256Bytes(base64ToBytes(photoUrl.slice(comma + 1)));
}

/**
 * The seller contact block, resolved ONCE for both the seal and the render.
 *
 * The packet prints the seller name, ranch, operations email and hero photo
 * at the top; the seal must fingerprint exactly those values. Resolving them
 * separately in each place is how the printed contact details and the sealed
 * ones would come to disagree — the hole this closes. (Same pattern as the
 * watermark, resolved once above the seal.)
 */
function resolveSealedSeller(workspaceProfile: WorkspaceProfile | undefined, horse: HorseRecord) {
  const branding = normalizePacketBranding(workspaceProfile);
  const heroPhotoUrl = toPublicPassport(horse).photoUrl;
  return {
    name: branding.name,
    ranch: branding.ranch,
    business: branding.business,
    email: branding.email,
    phone: branding.phone,
    website: branding.website,
    displayName: branding.displayName,
    logoDataUrl: branding.logoDataUrl,
    logoDigest: branding.logoBytes ? sha256Bytes(branding.logoBytes) : '',
    logoWidth: branding.logoWidth,
    logoHeight: branding.logoHeight,
    heroPhotoUrl,
    heroPhotoDigest: photoContentDigest(heroPhotoUrl),
  };
}

/**
 * Seal a sale packet from the SAME inputs the packet is rendered from, so the
 * fingerprint and the rendered facts can never drift. Used by both the real
 * generation path (createSalePacketBuild in the store) and the HTML generator
 * below. The credential covers every buyer-facing fact the packet shows —
 * identity, sale terms, ownership/transfer, care & disclosure summary, the
 * seller contact block, and the full metadata of each included document —
 * plus the ownership proofs actually verified at seal time (nothing is assumed
 * verified). The seller-side release verdict is covered nowhere in the buyer
 * payload: it is not buyer-visible, so sealing it would publish it.
 */
export function buildPacketCredential(
  params: PacketCredentialParams,
  seller = resolveSealedSeller(params.workspaceProfile, params.horse),
): SaleCredential {
  const now = params.now ?? new Date();
  const selectedDocs = includedPacketDocuments(params);
  const passport = toPublicPassport(params.horse);
  const verifiedProofs = (params.ownershipRecord?.proofRequirements ?? [])
    .filter(
      (requirement) =>
        isOwnershipProofReviewed(
          requirement,
          params.documents.find((document) => document.id === requirement.documentId),
        ) &&
        assessOwnershipDocument(
          params.documents.find((document) => document.id === requirement.documentId),
          params.horse,
          requirement.kind,
        ).ok,
    )
    .map((requirement) => requirement.label);

  const disclosure = params.disclosure;
  // The seller contact block is buyer-visible, so it is sealed. The release
  // verdict is deliberately NOT: the sealed payload is printed inside the
  // buyer packet for hand-verification, and the verdict was stripped from the
  // buyer artifact — sealing it would publish it again.

  return buildSaleCredential({
    attachments: (params.attachments ?? []).map((file) => ({
      id: file.id,
      fileName: file.fileName,
      sizeBytes: file.sizeBytes,
      /*
       * The file's own bytes, decoded — not the base64 text that carries them.
       *
       * Both are equally tamper-evident, but only one is CHECKABLE by the buyer
       * this seal exists for. Hashing the base64 meant hand-verification read
       * "extract the substring after the comma in the href attribute and hash
       * that", which nobody does correctly; hashing the decoded bytes means
       * `shasum -a 256 the-file.pdf` on the saved file prints the digest
       * recorded here. A seal a buyer cannot practically recompute is a seal
       * that only ever gets read, and reading it proves nothing.
       */
      digest: sha256Bytes(base64ToBytes(file.dataUrl.slice(file.dataUrl.indexOf(',') + 1))),
    })),
    passportId: passport.passportId,
    watermark: resolvePacketWatermark(params.watermark),
    // Every field below comes from the buyer-safe disclosure. Sealing straight
    // from the record is how the seller's inquiry counts and a third party's
    // phone number ended up inside a published payload.
    identity: disclosure.identity,
    sale: disclosure.sale,
    ownership: disclosure.ownership,
    care: disclosure.care,
    documents: selectedDocs.map((record) => ({
      id: record.id,
      type: record.type,
      title: record.title,
      uploadedAt: record.uploadedAt,
      summary: record.summary ?? '',
      confidence: typeof record.confidence === 'number' ? record.confidence : 0,
    })),
    seller,
    verifiedProofs,
    sealedAt: now.toISOString(),
    // Attributed to the seller by name, never by workspace role: when the
    // byline is filtered or unset, a role ("Admin"/"Owner") is not a person,
    // and sealing it would contradict the byline the packet omits.
    sealedBy: [seller.name, seller.displayName].filter(Boolean).join(' · '),
  });
}

/** Low-level deterministic renderer for already validated inputs. Application
 * generation must use buildValidatedLocalSalePacket before storing an artifact. */
export function buildLocalSalePacket(params: {
  horse: HorseRecord;
  workspaceProfile: WorkspaceProfile;
  documents: DocumentRecord[];
  ownershipRecord?: OwnershipRecord;
  selectedDocumentIds: string[];
  generatedBy: string;
  /**
   * The buyer-specific watermark, matching what the cloud PDF stamps.
   *
   * Same text, same purpose: a packet that leaks is traceable to the buyer it
   * was prepared for. Defaults to the mark rather than to nothing, because an
   * unwatermarked packet is the one outcome this field exists to prevent.
   */
  watermark?: string;
  /**
   * The selected documents themselves, embedded so the packet is one file the
   * buyer can actually open. Without these the packet lists documents it does
   * not contain.
   */
  attachments?: LocalPacketAttachment[];
  /** Selected documents that could not be embedded, and why. */
  unattached?: UnattachedDocument[];
  now?: Date;
}): LocalSalePacket {
  const now = params.now ?? new Date();
  const generatedAt = now.toISOString().slice(0, 10);
  const releaseGate = buildBuyerPacketReleaseGate({
    horse: params.horse,
    documents: params.documents,
    ownershipRecord: params.ownershipRecord,
  });
  const selectedDocs = includedPacketDocuments({ ...params, attachments: params.attachments ?? [] });

  // Verifiable Sale Credential — sealed from the same inputs this packet renders.
  // Built once, then rendered from AND sealed from. Not two derivations that
  // happen to agree — one object, so they cannot disagree.
  const shown = toPacketDisclosure(params.horse, params.ownershipRecord, params.workspaceProfile);

  // Resolved ONCE, above the seal, and used for both the seal and the stamp.
  // Resolving separately in each place is how the printed watermark and the
  // sealed one would come to disagree.
  const watermark = resolvePacketWatermark(params.watermark);

  const sealedSeller = resolveSealedSeller(params.workspaceProfile, params.horse);
  const credential = buildPacketCredential(
    {
      horse: params.horse,
      documents: params.documents,
      ownershipRecord: params.ownershipRecord,
      // The seller contact block is buyer-visible and sealed — the seal gets
      // the SAME profile the renderer does, never an empty default.
      workspaceProfile: params.workspaceProfile,
      disclosure: shown,
      selectedDocumentIds: params.selectedDocumentIds,
      generatedBy: params.generatedBy,
      attachments: params.attachments,
      watermark,
      now,
    },
    sealedSeller,
  );

  const attachments = params.attachments ?? [];
  const unattached = params.unattached ?? [];

  /*
   * The mark has to fit the page AND stay visible, and those pull against each
   * other. A buyer watermark is a name and a date — around fifty characters,
   * not the four in `XBAR` — and at the fixed 78px it ran clean off the right
   * edge and out of the print area, leaving the copy that leaked with no
   * visible mark on it at all, which is the one thing it exists to prevent.
   *
   * Shrinking the type to fit was the obvious fix and the wrong one: at 5%
   * opacity a 20px mark is invisible on paper. So a long mark WRAPS instead —
   * held to a share of the page width, centred, and set large enough to still
   * read through the text. `vw` rather than pixels because a printed page is
   * narrower than the screen the packet was generated on.
   */
  const watermarkClass = watermark.length <= 8 ? 'watermark--tight' : 'watermark--wide';

  // M16: a horse with no name yet must not produce a title with a dangling em-dash.
  const horseName = shown.identity.name || 'Unnamed horse';
  const title = `XBAR Buyer Sale Packet — ${horseName}`;
  const fileName = `${cleanFileName(params.horse.name)}-xbar-buyer-sale-packet.html`;
  const disclaimer =
    'XBAR LLC generates this packet from user-supplied records. XBAR does not independently verify horse identity, ownership, registration, liens, veterinary condition, health status, sale terms, or transfer validity. Buyers and sellers must independently verify all information before payment, transport, breeding, insurance, or transfer.';
  const pendingDocuments = params.ownershipRecord?.pendingDocuments.join(', ') || '';

  /*
   * H25: the seller contact block and the horse's hero photo, at the top of
   * the packet. The photo is the buyer-safe primary photo (approved photo
   * assets only); when there is none the block renders without it — never a
   * broken image tag. Each contact field renders only when present. There is
   * no phone field on the workspace profile, so none is invented.
   *
   * Resolved through resolveSealedSeller — the same values the seal covers —
   * so the printed block and the fingerprinted block are the same object.
   */
  const sellerName = sealedSeller.name;
  const sellerRanch = sealedSeller.ranch;
  const sellerEmail = sealedSeller.email;
  const sellerByline = [sealedSeller.name, sealedSeller.displayName].filter(Boolean).join(' · ');
  const heroPhotoUrl = sealedSeller.heroPhotoUrl;
  const contactRows = [
    sellerName ? sellerRow('Seller', 'name', sellerName) : '',
    sellerRanch ? sellerRow('Ranch', 'ranch', sellerRanch) : '',
    sealedSeller.business ? sellerRow('Business', 'business', sealedSeller.business) : '',
    sellerEmail ? sellerRow('Email', 'email', sellerEmail) : '',
    sealedSeller.phone ? sellerRow('Phone', 'phone', sealedSeller.phone) : '',
    sealedSeller.website ? sellerRow('Website', 'website', sealedSeller.website) : '',
  ].join('');
  const logoScale = sealedSeller.logoDataUrl
    ? Math.min(180 / sealedSeller.logoWidth, 72 / sealedSeller.logoHeight, 1)
    : 1;
  const logo = sealedSeller.logoDataUrl
    ? `<img id="xbar-ranch-logo" src="${escapeHtml(sealedSeller.logoDataUrl)}" alt="${escapeHtml(sealedSeller.displayName || 'Seller')} logo" width="${Math.max(1, Math.floor(sealedSeller.logoWidth * logoScale))}" height="${Math.max(1, Math.floor(sealedSeller.logoHeight * logoScale))}">`
    : '';
  const packetEyebrow = sealedSeller.displayName
    ? `${sealedSeller.displayName} · Buyer Sale Packet`
    : 'XBAR™ Buyer Sale Packet';
  const sellerSection =
    contactRows || heroPhotoUrl
      ? `<section><h2>Contact the seller</h2>${heroPhotoUrl ? `<img src="${escapeHtml(heroPhotoUrl)}" alt="${escapeHtml(horseName)}" width="100%">` : ''}${contactRows ? `<table id="xbar-seller-contact">${contactRows}</table>` : ''}</section>`
      : '';

  /*
   * M13: the care summary hides empty rows instead of printing walls of "Not
   * provided". The note beneath it says what the summary covers and does not
   * cover, and stays either way.
   */
  const careRows = [
    shown.care.status ? row('Horse status', shown.care.status) : '',
    shown.care.lastVetVisit ? row('Last vet visit', shown.care.lastVetVisit) : '',
  ].join('');

  /*
   * H3: real pluralization — "the 0 included document(s)" was a template
   * artifact — and the file/bytes sentence follows actual attachments.
   */
  const sealedDocClause = selectedDocs.length
    ? `, the ${selectedDocs.length} included document${selectedDocs.length === 1 ? '' : 's'}`
    : ', no included documents';
  const sealedAttachmentClause = attachments.length
    ? `, and the bytes of the ${attachments.length} embedded file${attachments.length === 1 ? '' : 's'}`
    : ', and no embedded files';

  /*
   * Section order (M12): horse facts first. The seal moved to a compact
   * footer — it still carries the full verifier, but it no longer opens the
   * packet with a SHA-256 digest and shasum instructions before the buyer has
   * read the horse's name.
   *
   * The release-gate verdict is deliberately absent from every section below
   * (C1). A blocked gate must never stamp a buyer packet "Release Blocked":
   * the gate still runs — its blockers, warnings, score and status are on the
   * returned object and inside the sealed credential for the seller's
   * tooling — but none of it renders here. The wizard warns the seller
   * instead.
   */
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${PACKET_STYLESHEET}</style></head><body><div class="packet"><div class="watermark ${watermarkClass}" id="xbar-watermark">${escapeHtml(watermark)}</div><div class="content"><header>${logo}<div class="eyebrow">${escapeHtml(packetEyebrow)}</div><h1>${escapeHtml(horseName)}</h1><div class="meta" id="xbar-packet-meta"><span>Generated ${escapeHtml(generatedAt)}</span>${sellerByline ? `<span id="xbar-seller-byline">Prepared by ${escapeHtml(sellerByline)}</span>` : ``}</div></header>${sellerSection}<section class="notice"><strong>Buyer verification notice:</strong><p>${escapeHtml(disclaimer)}</p></section><section><h2>Horse identity</h2><table>${[row('Registered name', shown.identity.name), row('Barn name', shown.identity.barnName), row('Breed', shown.identity.breed), row('Sex', shown.identity.sex), row('Color', shown.identity.color), row('Foaled', shown.identity.foaledOn), row('Registry', shown.identity.registry), row('Registration number', shown.identity.registrationNumber), row('Microchip', shown.identity.microchipId)].join('')}</table></section><section><h2>Sale terms</h2><table>${[row('Ask price', money(shown.sale.askPrice)), row('Listing state', shown.sale.listingState)].join('')}</table></section><section><h2>Ownership and transfer</h2><table>${[row('Recorded owner (seller supplied)', shown.ownership.legalOwner), row('Owner entity', shown.ownership.ownerEntity), row('Seller-recorded transfer status', shown.ownership.transferStatus), row('Pending documents', pendingDocuments), row('Compliance deadline', shown.ownership.complianceDeadline)].join('')}</table></section><section><h2>Care and disclosure summary</h2>${careRows ? `<table>${careRows}</table>` : '<p>No care summary was provided for this horse.</p>'}<p class="disclosure-note">Health and care disclosure for this horse is the attached vet records and Coggins, listed below. Ask the seller for anything you need that is not here — this summary is a pointer to the documents, not a substitute for reading them.</p></section><section><h2>Included documents</h2>${selectedDocs.length ? selectedDocs.map((record) => `<div class="doc-card"><strong>${escapeHtml(record.type)} · ${escapeHtml(record.title)}</strong><span>Uploaded ${escapeHtml(record.uploadedAt)}</span><p>${escapeHtml(record.summary || 'No summary provided.')}</p></div>`).join('') : '<p>No documents selected for this packet.</p>'}</section><section><h2>Attached files</h2>${attachments.length ? `<p>The ${attachments.length} file${attachments.length === 1 ? ' below is' : 's below are'} included in this packet. Open or save ${attachments.length === 1 ? 'it' : 'them'} straight from this page — there is nothing to sign in to and nothing to install.</p><ul class="file-list">${attachments.map((file) => `<li><a data-xbar-file="${escapeHtml(file.id)}" download="${escapeHtml(file.fileName)}" href="${escapeHtml(file.dataUrl)}">${escapeHtml(file.label)}</a> <span class="file-size">${escapeHtml(fileSize(file.sizeBytes))}</span></li>`).join('')}</ul>` : '<p>No files are embedded in this packet.</p>'}${unattached.length ? `<div class="notice"><strong>Not included in this packet:</strong><ul>${unattached.map((item) => `<li>${escapeHtml(item.title)} — ${escapeHtml(item.reason)}</li>`).join('')}</ul><p>Ask the seller to send ${unattached.length === 1 ? 'this file' : 'these files'} separately.</p></div>` : ''}</section><section class="seal"><p class="seal__note"><strong>Verification seal.</strong> The fingerprint below covers every fact in this packet. Recompute it from this page and compare it with the seal code the seller gave you directly — if the two differ, this packet was changed after it was sealed.</p><div class="seal__code">${escapeHtml(credential.sealCode)}</div><div class="seal__meta">Sealed ${escapeHtml(generatedAt)} · Passport ${escapeHtml(credential.passportId)} · XBAR Verifiable Sale Credential v${credential.version}</div><p class="seal__note">This seal is a SHA-256 fingerprint of every buyer-facing fact in this packet — identity, sale terms, ownership, transfer status, the care &amp; disclosure summary, the ranch branding and seller contact block${sealedDocClause}${sealedAttachmentClause}.</p><p class="seal__note">The hero photo is sealed by its source address. When the photo's bytes are in hand at seal time they are sealed by content hash instead — but a remote photo's bytes can change at that address without breaking the seal.</p><p class="seal__note"><strong>Reading the code above proves nothing by itself.</strong> It is printed text inside this file, and anyone who altered the packet could leave it exactly as it is. What proves something is <em>recomputing</em> the fingerprint from what this packet actually contains right now, and comparing the result against the seal code the seller gave you through a channel you trust — a phone call, a separate message, the listing page. Recompute first, then compare. A recomputed code that does not match the one printed above means this packet was changed after it was sealed on ${generatedAt}.</p><p class="seal__note">The seal covers alteration, not truthfulness: it cannot tell you whether the seller's records were accurate when they were sealed (see the buyer notice above).</p><div class="seal__facts"><strong>Sealed facts</strong><ul>${credential.manifest.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul></div><div class="seal__digest">SHA-256 ${escapeHtml(credential.digest)}</div><div class="verify"><strong>Recompute the seal</strong><p class="verify__lead">This rehashes the sealed record and every embedded file out of this page, and prints the facts the seal actually covers &mdash; read out of the record rather than off the page above.</p><p><button class="verify__btn" id="xbar-verify-btn" type="button">Recompute from this packet</button></p><div class="verify__out" data-digest="${escapeHtml(credential.digest)}" id="xbar-verify-out">Not checked yet.</div><details class="verify__manual"><summary>Check it by hand instead &mdash; this does not trust the button above</summary><p>Whoever could alter this packet could alter the script behind that button too. For a packet you have any reason to doubt, do this instead; it needs no software beyond what your computer already has.</p><ol><li>Select the sealed record printed below and save it to a plain text file, with no characters added and no trailing newline.</li><li>Run <code>shasum -a 256 thefile.txt</code> on macOS or Linux, or <code>certutil -hashfile thefile.txt SHA256</code> on Windows.</li><li>That hash must equal the SHA-256 printed above. Its first twelve characters, uppercased, are the seal code for this packet: <code>${escapeHtml(credential.sealCode)}</code>.</li><li>Compare that seal code with the one the seller gave you directly. Only this comparison &mdash; recomputed against independently supplied &mdash; tells you the packet is unaltered.</li><li>For each embedded file: save it from the list above and hash it the same way. The result must equal that file's <code>digest</code> in the record below.</li></ol><pre class="verify__payload" id="xbar-credential-payload">${escapeHtml(credential.payload)}</pre></details></div></section><div class="footer">Generated by XBAR LLC. XBAR™ is a trademark of XBAR LLC. This packet is not legal, veterinary, tax, registry, insurance, escrow, or brokerage advice.</div></div></div><script>${PACKET_VERIFIER_SCRIPT}</script></body></html>`;

  const plainText = [
    title,
    `Generated ${generatedAt}`,
    sellerByline ? `Prepared by ${sellerByline}` : '',
    [sealedSeller.email, sealedSeller.phone, sealedSeller.website].filter(Boolean).join(' · '),
    `Included documents: ${selectedDocs.map((record) => record.title).join('; ') || 'None'}`,
    `Attached files: ${attachments.map((file) => file.fileName).join('; ') || 'None'}`,
    // Named here too, not only in the HTML. This is the summary a seller reads
    // back before sending, and what is missing is the part they need to act on.
    `Not attached: ${unattached.map((item) => `${item.title} (${item.reason})`).join('; ') || 'None'}`,
    `Verification seal: ${credential.sealCode}`,
    `SHA-256: ${credential.digest}`,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    title,
    fileName,
    html,
    plainText,
    blockers: releaseGate.blockers,
    warnings: releaseGate.warnings,
    includedDocuments: selectedDocs,
    attachedFiles: attachments.length,
    unattachedDocuments: unattached,
    packetScore: releaseGate.score,
    releaseStatus: releaseGate.status,
    credential,
  };
}

/** Validate actual compressed image content before the app may persist a packet. */
export async function buildValidatedLocalSalePacket(
  params: Parameters<typeof buildLocalSalePacket>[0],
): Promise<LocalSalePacket> {
  await validatePacketLogoRaster(params.workspaceProfile.packetLogoDataUrl);
  return buildLocalSalePacket(params);
}
