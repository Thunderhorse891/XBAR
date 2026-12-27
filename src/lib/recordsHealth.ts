import type { DocumentRecord, HorseRecord } from '../types/xbar.js';
import { isCalendarDay } from './taskDeferrals.js';
import { buildExpiryRadar, expiryKindOf } from './documentExpiry.js';
import { documentDuplicateNeedsReview } from './documentDuplicates.js';
import { documentIdentityCacheNeedsReview, inspectDocumentHorseIdentity } from './ownershipDocumentReview.js';
import { hasStoredFile } from './storedFiles.js';
import { isNavigableFileUrl } from './navigableFileUrl.js';

export interface RecordHealthRow {
  document: DocumentRecord;
  current: boolean;
  reason: string;
  expiresOn: string | null;
}

function attentionReason(doc: DocumentRecord, horse?: HorseRecord) {
  if (doc.state === 'Queued') return 'Processing';
  if (documentDuplicateNeedsReview(doc)) return 'Possible duplicate';
  if (!horse) return 'Check assignment';
  if (
    doc.identityReviewRequired ||
    documentIdentityCacheNeedsReview(doc, horse) ||
    inspectDocumentHorseIdentity(doc, horse).conflictReason
  )
    return 'Check identity';
  if (doc.state !== 'Ready') return 'Needs review';
  if (!hasStoredFile(doc) || (doc.fileUrl?.trim() && !isNavigableFileUrl(doc.fileUrl))) return 'Missing file';
  return '';
}

/** Health describes active documents on record, not missing requirements, storage availability or sale readiness.
 * Never let a held or missing original supersede a reviewed paper. Preserve stored exam dates for the same
 * calendar-day verdict used by the expiry radar. The library retains archived and superseded originals. */
export function recordHealthRows(
  horses: HorseRecord[],
  documents: DocumentRecord[],
  dayKey: string,
): RecordHealthRow[] {
  if (!isCalendarDay(dayKey)) return [];
  const byId = new Map(horses.map((horse) => [horse.id, horse]));
  const rows: RecordHealthRow[] = [];
  for (const document of documents) {
    const horse = byId.get(document.horseId ?? '');
    if (document.state === 'Archived' || horse?.archive) continue;
    const reason = attentionReason(document, horse);
    rows.push({ document, current: !reason, reason, expiresOn: null });
  }
  const dated = rows.filter((row) => row.current && expiryKindOf(row.document)).map((row) => row.document);
  const radar = buildExpiryRadar(dated, horses, new Date(dayKey + 'T12:00:00'));
  const dates = new Map([...radar.items, ...radar.current].map((item) => [item.documentId, item]));
  return rows.filter((row) => {
    if (!row.current || !expiryKindOf(row.document)) return true;
    const item = dates.get(row.document.id);
    if (!item) return false; // A newer approved Coggins or health certificate replaces this one.
    row.expiresOn = item.expiresOn;
    if (item.urgency === 'expired') row.reason = 'Expired';
    if (item.urgency === 'under30') row.reason = 'Due soon';
    if (item.urgency === 'undated') row.reason = 'Check date';
    row.current = !row.reason;
    return true;
  });
}

export function summarizeRecords(rows: RecordHealthRow[]) {
  const total = rows.length;
  const current = rows.filter((row) => row.current).length;
  const percent = total === 0 ? null : current === total ? 100 : Math.min(99, Math.round((100 * current) / total));
  return { total, current, percent };
}

export function recordsHealth(horses: HorseRecord[], documents: DocumentRecord[], dayKey: string) {
  return summarizeRecords(recordHealthRows(horses, documents, dayKey));
}
