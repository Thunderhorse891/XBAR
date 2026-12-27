import type {
  DocumentRecord,
  DocumentEntities,
  HorseRecord,
  OwnershipProofKind,
  OwnershipProofRequirement,
  OwnershipRecord,
} from '../types/xbar.js';
import { withReviewedDates } from './documentDateReview.js';
import { microchipKey, readDocumentMicrochips } from './documentMicrochips.js';
import { sha256 } from './sha256.js';
import { extractRegistrationFields, normalizePedigreeValue } from './registrationExtraction.js';
import {
  extractDocumentEntities,
  documentPagesDisagree,
  horseIdentityConflicts,
  registrationKey,
  hasDocumentSourceHeading,
  inferDocumentType,
} from './xbarRuntime.js';
import { extractionProducedNothing } from './documentIntelligence.js';
import { hasStoredFile } from './storedFiles.js';
import { documentDuplicateNeedsReview } from './documentDuplicates.js';

export type OwnershipDocumentReview = {
  ok: boolean;
  status: 'missing' | 'unreadable' | 'wrong_type' | 'identity_mismatch' | 'missing_identity' | 'review_needed';
  message: string;
};
const normalize = (value: string | undefined) => (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ownershipTypes: DocumentRecord['type'][] = ['Registration', 'Bill of Sale', 'Transfer Packet', 'Ownership Memo'];
export const ownershipProofDocumentTypes: Record<OwnershipProofKind, DocumentRecord['type'][]> = {
  bill_of_sale: ['Bill of Sale'],
  registration_certificate: ['Registration'],
  transfer_form: ['Transfer Packet'],
  signature_page: ['Bill of Sale', 'Transfer Packet', 'Ownership Memo'],
  supporting: ownershipTypes,
};
const sourceCues: Record<OwnershipProofKind, RegExp> = {
  bill_of_sale: /\bbill\s+of\s+sale\b|\bpurchase\s+(?:and\s+sale\s+)?agreement\b/i,
  registration_certificate: /\bcertificate\s+of\s+registration\b|\bregistration\s+certificate\b/i,
  transfer_form: /\btransfer\s+(?:of\s+ownership|report|form|application|ownership)\b|\bownership\s+transfer\b/i,
  signature_page: /\bsignature\b|\bsigned\s+by\b|\b(?:seller|buyer)(?:'s)?\s+sign/i,
  supporting: /\b(?:owner|ownership|bill\s+of\s+sale|registration|transfer)\b/i,
};

function ownershipIdentityConflicts(horse: HorseRecord, entities?: DocumentEntities): boolean {
  if (horseIdentityConflicts(horse, entities)) return true;
  return (['sire', 'dam'] as const).some((parent) => {
    const stored = horse.bloodline?.[parent]?.trim();
    if (!stored) return false;
    // Imported parent IDs are displayed as "NAME (1234567)" in the profile.
    const storedId = stored.match(/\s+\(([^()]+)\)\s*$/)?.[1];
    const storedName = storedId ? stored.replace(/\s+\([^()]+\)\s*$/, '') : stored;
    const sourceName = normalizePedigreeValue(entities?.[parent]);
    const sourceId = normalizePedigreeValue(entities?.[parent === 'sire' ? 'sireRegistration' : 'damRegistration']);
    return Boolean(
      (sourceName && normalize(sourceName) !== normalize(storedName)) ||
      (sourceId && storedId && registrationKey(sourceId) !== registrationKey(storedId)),
    );
  });
}

/** Recognize the plain Horse alias only at explicit form boundaries. Keep this
 * ownership-review normalization local; prose and qualified labels are not subjects.
 */
function normalizeSourceHorseFields(text: string): string {
  const joined = text.replace(
    /(^|[\r\n])[ \t]*((?:sire|dam|owner|breeder|seller|buyer)(?:['’]s)?)[ \t]*\r?\n[ \t]*(?=horse\s*[:#=])/gi,
    '$1$2 ',
  );
  const normalized = joined.replace(/\bhorse\s*[:#=]\s*/gi, (label, offset: number) => {
    const prefix =
      joined
        .slice(0, offset)
        .split(/\r\n?|\n/)
        .at(-1)
        ?.trim() ?? '';
    const followsHeading = [
      sourceCues.bill_of_sale,
      sourceCues.registration_certificate,
      sourceCues.transfer_form,
    ].some((cue) => {
      const heading = prefix.match(cue);
      return Boolean(
        heading &&
        hasDocumentSourceHeading(prefix, cue) &&
        /^[\s|;:.-]*$/.test(prefix.slice(heading.index! + heading[0].length)),
      );
    });
    return !prefix || /[|;]$/.test(prefix) || followsHeading ? 'Horse Name: ' : label;
  });
  // Buyer and seller fields commonly follow the subject in a flattened sale
  // form. A real field delimiter bounds the name without making party names
  // into subject identity or changing the global registration label taxonomy.
  return normalized.replace(/\s+(?=(?:buyer|seller)(?:['’]s)?(?:\s+name)?\s*[:#=])/gi, '\n');
}

/** The same source identity screen for document movement, approval and ownership.
 * Cached entities in older backups may have been filled from the selected horse;
 * they cannot replace missing identity or override contradictory source identity.
 * Only fresh source fields may be promoted. Identity-free manual attachments
 * remain separate from extracted facts and ownership evidence.
 */
export function inspectDocumentHorseIdentity(document: DocumentRecord, horse?: HorseRecord) {
  // Legacy restores may predate OCR previews. Missing text is uncertainty,
  // never permission to promote the cached identity or mutate the original.
  const text = document.extractedTextPreview ?? '';
  const { chipNormalized, sourceChips, unparsedChipEvidence } = readDocumentMicrochips(text);
  const normalizedSource = normalizeSourceHorseFields(chipNormalized);
  const { identityReviewRequired: sourceIdentityReviewRequired, ...sourceIdentity } =
    extractRegistrationFields(normalizedSource);
  // Reuse intake's canonical fact reader, but a filename is not source evidence.
  const sourceEntities = extractDocumentEntities({
    fileName: '',
    previewText: normalizedSource,
    inferredType: document.type,
  });
  const mixedPages = documentPagesDisagree(normalizedSource);
  delete sourceEntities.identityReviewRequired;
  const storedChip = horse?.microchipId && (microchipKey(horse.microchipId.trim()) ?? normalize(horse.microchipId));
  const unresolvedSubjectField = /\bhorse\s*[:#=]/i.test(sourceIdentity.horseName ?? '');
  const conflictReason =
    sourceIdentityReviewRequired || mixedPages || unresolvedSubjectField || unparsedChipEvidence
      ? 'The source contains ambiguous horse identities. Upload separate or corrected papers.'
      : horse && ownershipIdentityConflicts(horse, sourceIdentity)
        ? 'The readable source identity conflicts with the selected horse. Choose the correct horse or upload corrected papers.'
        : new Set(sourceChips).size > 1 || (storedChip && sourceChips.some((chip) => chip !== storedChip))
          ? 'The source microchip conflicts with this horse. Review the original and correct the record.'
          : undefined;
  const missingIdentityReason =
    !sourceIdentity.horseName && !registrationKey(sourceIdentity.registrationNumber) && !sourceChips.length
      ? 'No horse identity was read from the source. Upload readable identifying text before creating a horse or approving extracted facts.'
      : undefined;
  return {
    sourceIdentity,
    sourceEntities: withReviewedDates(document, sourceEntities),
    sourceChips,
    sourceIdentityReviewRequired: Boolean(
      sourceIdentityReviewRequired ||
      mixedPages ||
      unresolvedSubjectField ||
      unparsedChipEvidence ||
      new Set(sourceChips).size > 1,
    ),
    conflictReason,
    missingIdentityReason,
  };
}

/** Legacy proof trust stays on hold until explicit review repairs a cache that
 * used to conflict with this horse. This is not a verdict on fresh source identity
 * and must never veto document approval, creation, or applying source-read facts.
 */
export function documentIdentityCacheNeedsReview(document: DocumentRecord, horse?: HorseRecord): boolean {
  return Boolean(horse && ownershipIdentityConflicts(horse, document.entities));
}

/** A current source view for review displays and intake decisions, without changing stored history. */
export function documentWithFreshSource(document: DocumentRecord): DocumentRecord {
  const review = inspectDocumentHorseIdentity(document);
  return {
    ...document,
    entities: review.sourceEntities,
    identityReviewRequired: review.sourceIdentityReviewRequired,
  };
}

/** A content/identity screen, never a legal opinion or automatic verification. */
export function assessOwnershipDocument(
  document: DocumentRecord | undefined,
  horse: HorseRecord | undefined,
  kind: OwnershipProofKind,
): OwnershipDocumentReview {
  const fail = (status: OwnershipDocumentReview['status'], message: string): OwnershipDocumentReview => ({
    ok: false,
    status,
    message,
  });
  if (!document || document.state === 'Archived' || !hasStoredFile(document))
    return fail('missing', 'Source file is missing or archived. Upload the original document.');
  if (!horse || document.horseId !== horse.id)
    return fail(
      'identity_mismatch',
      'This document is not matched to this horse. Correct the assignment or upload the correct source.',
    );
  const text = document.extractedTextPreview ?? '';
  if (!text.trim() || extractionProducedNothing(document.processingNote))
    return fail('unreadable', 'No readable source text. Upload a clearer scan before using this as ownership support.');
  if (document.processingNote?.trim())
    return fail(
      'review_needed',
      `The source was not fully read: ${document.processingNote} Upload a complete readable copy.`,
    );
  if (inferDocumentType('', text).ambiguous)
    return fail(
      'wrong_type',
      'The source contains conflicting document purposes. Upload the correct separate source for this requirement.',
    );

  const purposeMatches =
    kind === 'signature_page'
      ? sourceCues.signature_page.test(text) &&
        (hasDocumentSourceHeading(text, sourceCues.signature_page) ||
          hasDocumentSourceHeading(text, sourceCues.bill_of_sale) ||
          hasDocumentSourceHeading(text, sourceCues.transfer_form) ||
          hasDocumentSourceHeading(text, /\bownership\s+(?:memo|statement|declaration)\b/i))
      : hasDocumentSourceHeading(text, sourceCues[kind]);
  if (!ownershipProofDocumentTypes[kind]?.includes(document.type) || !purposeMatches)
    return fail(
      'wrong_type',
      'The document type or readable contents do not match this requirement. A filename alone is not evidence.',
    );
  const { sourceIdentity, conflictReason } = inspectDocumentHorseIdentity(document, horse);
  if (conflictReason) return fail('identity_mismatch', conflictReason);
  const nameMatches = Boolean(
    sourceIdentity.horseName &&
    [horse.name, horse.barnName].some((name) => normalize(name) === normalize(sourceIdentity.horseName)),
  );
  const registration = registrationKey(sourceIdentity.registrationNumber);
  const registrationMatches = Boolean(
    registration && registration === registrationKey(horse.registrationNumber || horse.aqhaNumber),
  );
  if (!nameMatches && !registrationMatches)
    return fail(
      'missing_identity',
      'No matching horse name or registration number was read from the source. Upload a document that identifies this horse.',
    );
  if (document.state !== 'Ready')
    return fail('review_needed', 'Review and approve the document in Documents → Review first.');
  if (documentDuplicateNeedsReview(document))
    return fail('review_needed', 'Resolve the duplicate warning in Documents → Review first.');
  return {
    ok: true,
    status: 'review_needed',
    message:
      'Content and horse identity checks passed. A person must inspect the original, parties, dates and signatures. XBAR does not verify legal ownership.',
  };
}

export function ownershipReviewBlockers(
  record: OwnershipRecord | undefined,
  horse: HorseRecord,
  documents: DocumentRecord[],
): string[] {
  if (!record?.proofRequirements?.length) return ['Ownership document checklist has not been reviewed.'];
  return record.proofRequirements.flatMap((requirement) => {
    const document = documents.find((item) => item.id === requirement.documentId);
    const assessment = assessOwnershipDocument(document, horse, requirement.kind);
    if (!assessment.ok) return [`${requirement.label}: ${assessment.message}`];
    if (document && documentIdentityCacheNeedsReview(document, horse))
      return [
        `${requirement.label}: Review and approve the document again to repair its legacy identity cache before ownership review.`,
      ];
    if (!isOwnershipProofReviewed(requirement, document))
      return [`${requirement.label}: Human source review is still required.`];
    return [];
  });
}

export function ownershipDocumentReviewKey(document: DocumentRecord): string {
  return sha256(
    JSON.stringify([
      document.id,
      document.horseId ?? '',
      document.type,
      document.contentSha256 ?? '',
      document.storagePath ?? '',
      document.localFileKey ?? '',
      document.fileUrl ?? '',
      document.extractedTextPreview,
    ]),
  );
}

export function isOwnershipProofReviewed(requirement: OwnershipProofRequirement, document?: DocumentRecord): boolean {
  return (
    requirement.status === 'verified' &&
    Boolean(
      requirement.reviewAttestedAt &&
      requirement.verifiedBy?.trim() &&
      requirement.verifiedAt &&
      requirement.reviewedSourceKey,
    ) &&
    (!document || requirement.reviewedSourceKey === ownershipDocumentReviewKey(document))
  );
}
