import { documentDuplicateNeedsReview } from '../../lib/documentDuplicates.js';
import { documentIdentityCacheNeedsReview, inspectDocumentHorseIdentity } from '../../lib/ownershipDocumentReview.js';
import { isBuyerSafeDocumentType } from '../../../api/_lib/packet-types.js';
import { hasStoredFile } from '../../lib/storedFiles.js';
import type { DocumentRecord, HorseRecord } from '../../types/xbar.js';

/** Use the original's current facts for display. A legacy conflict still needs explicit approval. */
export function documentsForReview(storedDocuments: DocumentRecord[], horses: HorseRecord[]): DocumentRecord[] {
  const byId = new Map(horses.map((horse) => [horse.id, horse]));
  return storedDocuments.map((document) => {
    const horse = byId.get(document.horseId ?? '');
    // Parse once with the linked horse. A single readable identity can conflict
    // with the assignment even when the stored cache still matches the horse.
    const review = inspectDocumentHorseIdentity(document, horse);
    const held =
      document.state === 'Ready' &&
      (!document.horseId ||
        document.identityReviewRequired ||
        review.conflictReason ||
        documentIdentityCacheNeedsReview(document, horse) ||
        documentDuplicateNeedsReview(document));
    return {
      ...document,
      entities: review.sourceEntities,
      identityReviewRequired: review.sourceIdentityReviewRequired,
      state: held ? ('Needs Review' as const) : document.state,
    };
  });
}

/** A display label only. Actual release is always gated separately in Buyer Packet. */
export function documentShareStatus(
  document?: DocumentRecord,
): 'Missing' | 'Needs Review' | 'Seller only' | 'Ready to Share' {
  if (!document || document.state === 'Archived') return 'Missing';
  if (document.state !== 'Ready' || !document.horseId || document.identityReviewRequired) return 'Needs Review';
  if (documentDuplicateNeedsReview(document)) return 'Needs Review';
  // A human can approve an attachment while its coverage warning remains.
  // Like reviewedDocument on the server, keep it out of buyer packets.
  if (typeof document.processingNote === 'string' && document.processingNote.trim()) return 'Seller only';
  if (!isBuyerSafeDocumentType(document.type)) return 'Seller only';
  if (!hasStoredFile(document)) return 'Missing';
  return 'Ready to Share';
}
