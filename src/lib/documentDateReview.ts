import { normalizePrintedDate } from '../../api/_lib/printed-date.js';
import type { DocumentEntities, DocumentRecord, ReviewedDates } from '../types/xbar.js';
import { sha256 } from './sha256.js';

export const dateLabels = {
  collectionDate: 'Collection date',
  testDate: 'Test date',
  issueDate: 'Issue date',
  expirationDate: 'Expiration date',
} as const;

export function documentDateSourceKey(document: DocumentRecord): string {
  // Upload recovery may change the storage location while retaining the same file.
  return sha256(JSON.stringify([document.id, document.type, document.contentSha256, document.extractedTextPreview]));
}

export function validReviewedDates(document: DocumentRecord, review: ReviewedDates): boolean {
  if (review.sourceKey !== documentDateSourceKey(document) || !review.values || typeof review.values !== 'object')
    return false;
  const entries = Object.entries(review.values);
  return (
    entries.length > 0 &&
    entries.every(
      ([name, day]) =>
        Object.prototype.hasOwnProperty.call(dateLabels, name) &&
        (name === 'issueDate' ||
          name === 'expirationDate' ||
          document.type === 'Coggins' ||
          document.type === 'Vet Record') &&
        (day === '' || (typeof day === 'string' && day === normalizePrintedDate(day))),
    )
  );
}

export function withReviewedDates(document: DocumentRecord, extracted: DocumentEntities): DocumentEntities {
  const review = document.reviewedDates;
  if (!review || !validReviewedDates(document, review)) return extracted;
  const dates: DocumentEntities = { ...extracted };
  for (const field of Object.keys(dateLabels) as Array<keyof typeof dateLabels>) {
    if (Object.prototype.hasOwnProperty.call(review.values, field)) dates[field] = review.values[field] || undefined;
  }
  if (document.type === 'Coggins') dates.examDate = dates.collectionDate ?? dates.testDate;
  return dates;
}
