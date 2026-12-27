import { documentIdentityCacheNeedsReview, documentWithFreshSource } from '../../lib/ownershipDocumentReview.js';
import { isBuyerSafeDocumentType } from '../../../api/_lib/packet-types.js';
import { hasStoredFile } from '../../lib/storedFiles.js';
import type { DocumentRecord, HorseRecord } from '../../types/xbar.js';

/** Use the original's current facts for display. A legacy conflict still needs explicit approval. */
export function documentsForReview(storedDocuments: DocumentRecord[], horses: HorseRecord[]): DocumentRecord[] {
  const byId = new Map(horses.map((horse) => [horse.id, horse]));
  return storedDocuments.map((document) => {
    const source = documentWithFreshSource(document);
    return document.state === 'Ready' &&
      (document.identityReviewRequired ||
        source.identityReviewRequired ||
        documentIdentityCacheNeedsReview(document, byId.get(document.horseId ?? '')))
      ? { ...source, state: 'Needs Review' as const }
      : source;
  });
}

/** A display label only. Actual release is always gated separately in Buyer Packet. */
export function documentShareStatus(
  document?: DocumentRecord,
): 'Missing' | 'Needs Review' | 'Seller only' | 'Ready to Share' {
  if (!document || document.state === 'Archived') return 'Missing';
  if (document.state !== 'Ready' || !document.horseId || document.identityReviewRequired) return 'Needs Review';
  if (!isBuyerSafeDocumentType(document.type)) return 'Seller only';
  if (!hasStoredFile(document)) return 'Missing';
  return 'Ready to Share';
}
