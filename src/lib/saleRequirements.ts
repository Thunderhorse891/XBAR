import type { DocumentRecord, HorseRecord, SaleDeadline, SaleDocument, SaleRequirements } from '../types/xbar.js';
import { validReviewedDates } from './documentDateReview.js';
import { documentDuplicateNeedsReview } from './documentDuplicates.js';
import { localIsoDate } from './format.js';
import { normalizePrintedDate } from '../../api/_lib/printed-date.js';
import { documentIdentityCacheNeedsReview } from './ownershipDocumentReview.js';
import { hasStoredFile } from './storedFiles.js';

export const saleDocuments: readonly SaleDocument[] = [
  'Coggins',
  'Registration',
  'Vet Record',
  'Transfer Packet',
  'Bill of Sale',
];
export const deadlineLabels = { sale: 'Required before sale', pickup: 'Needed at pickup' } as const;

const validDate = (day: unknown): day is string =>
  typeof day === 'string' && day.length === 10 && normalizePrintedDate(day) === day;

export function saleRulesError(rules?: SaleRequirements): string | null {
  if (!rules || !validDate(rules.saleDate)) return 'Enter the sale date from the sale terms.';
  const required = rules.required;
  if (!required || typeof required !== 'object' || !Object.keys(required).length)
    return 'Choose which paperwork is required before sale or at pickup.';
  if (
    Object.entries(required).some(
      ([name, stage]) => !saleDocuments.includes(name as SaleDocument) || (stage !== 'sale' && stage !== 'pickup'),
    )
  )
    return 'Review the paperwork and its deadlines.';
  if ((Object.values(required).includes('pickup') || rules.pickupDate) && !validDate(rules.pickupDate))
    return 'Enter the pickup date to check pickup paperwork.';
  if (rules.pickupDate && rules.pickupDate < rules.saleDate) return 'Pickup cannot be before the sale date.';
  if (required.Coggins && rules.cogginsMonths !== 6 && rules.cogginsMonths !== 12)
    return 'Check the sale terms and select the required Coggins collection window.';
  if (rules.warningDays !== undefined && (!Number.isSafeInteger(rules.warningDays) || rules.warningDays < 0))
    return 'Enter a whole number of warning days or leave it blank.';
  return null;
}

// Subtract calendar months from the deadline, clamping month-end to February's
// last day where needed. A 180-day interval would move the inclusive cutoff.
function collectionCutoff(deadline: string, months: number): string {
  const day = new Date(deadline + 'T00:00:00Z');
  const last = new Date(day);
  last.setUTCMonth(day.getUTCMonth() - months + 1, 0);
  day.setUTCMonth(day.getUTCMonth() - months, Math.min(day.getUTCDate(), last.getUTCDate()));
  return day.toISOString().slice(0, 10);
}

export const checkStatuses = {
  meets: 'Meets rule',
  expiring: 'Expiring soon',
  review: 'Needs review',
  conflict: 'Conflict',
  processing: 'Processing',
  unknown: 'Unknown',
  unavailable: 'File missing',
  expired: 'Expired by deadline',
  'too-old': 'Too old',
  missing: 'Missing',
} as const;

export type SaleCheck = {
  type: SaleDocument;
  deadline: string;
  cutoff?: string;
  documentId?: string;
  status: keyof typeof checkStatuses;
  detail: string;
};
export type SaleAssessment = Record<SaleDeadline, SaleCheck[]> & {
  error: string | null;
  summary: string;
};

export function meetsRule(check: SaleCheck) {
  return check.status === 'meets' || check.status === 'expiring';
}

function evaluateRecord(
  horse: HorseRecord,
  document: DocumentRecord,
  rule: Pick<SaleCheck, 'type' | 'deadline' | 'cutoff'>,
  today: string,
  warningDays?: number,
): SaleCheck {
  const result = (status: SaleCheck['status'], detail: string): SaleCheck => ({
    ...rule,
    documentId: document.id,
    status,
    detail,
  });
  if (document.identityReviewRequired || document.batchReviewNote || documentIdentityCacheNeedsReview(document, horse))
    return result('conflict', 'Check the horse identifiers against the original and resolve the conflict.');
  if (document.reviewedDates && !validReviewedDates(document, document.reviewedDates))
    return result('review', 'Review the dates against the current original again.');
  if (documentDuplicateNeedsReview(document))
    return result('review', 'Compare the possible duplicate with the original.');
  if (document.state === 'Queued') return result('processing', 'Wait for processing and review this record.');
  if (document.state !== 'Ready') return result('review', 'Review the source and confirm this horse.');
  if (!hasStoredFile(document)) return result('unavailable', 'Attach the original file to this record.');

  const { collectionDate, expirationDate, issueDate, testDate } = document.entities ?? {};
  let source = '';
  if (rule.type === 'Coggins') {
    if (!validDate(collectionDate) || collectionDate > today)
      return result('unknown', 'Collection date unknown or unreadable. Check the draw date on the original.');
    source = 'Collected ' + collectionDate + '. ';
    if (
      collectionDate > rule.deadline ||
      (validDate(issueDate) && issueDate < collectionDate) ||
      (validDate(testDate) && testDate < collectionDate)
    )
      return result('conflict', source + 'Check the collection date against the test date, issue date and deadline.');
    if (rule.cutoff && collectionDate < rule.cutoff) return result('too-old', source + 'Upload a newer test.');
  }
  if (issueDate && (!validDate(issueDate) || issueDate > today || issueDate > rule.deadline))
    return result('unknown', source + 'Check the issue date on the original.');
  if (expirationDate) {
    if (!validDate(expirationDate)) return result('unknown', source + 'Check the expiration date on the original.');
    if (
      (issueDate && expirationDate < issueDate) ||
      (rule.type === 'Coggins' && collectionDate && expirationDate < collectionDate)
    )
      return result('conflict', source + 'Resolve the conflicting expiration date.');
    source += 'Expires ' + expirationDate + '. ';
    if (expirationDate < rule.deadline)
      return result('expired', source + 'Upload a replacement valid through the deadline.');
    if (
      warningDays !== undefined &&
      (Date.parse(expirationDate) - Date.parse(rule.deadline)) / 86_400_000 <= warningDays
    )
      return result('expiring', source + 'Recheck if the deadline moves.');
  }
  return result('meets', source || 'Seller reviewed. This check requires a record on file.');
}

/** Check each requested type separately. A pending replacement cannot make a
 * failed rule pass or erase an older record that still meets the rule. */
export function assessSaleRequirements(
  horse: HorseRecord,
  documents: readonly DocumentRecord[],
  now = new Date(),
  rules = horse.sale?.requirements,
): SaleAssessment {
  const error = saleRulesError(rules);
  if (error || !rules) return { sale: [], pickup: [], error, summary: rules ? 'Check rules' : 'Set rules' };
  const result: SaleAssessment = { sale: [], pickup: [], error: null, summary: 'Rules met' };
  const today = localIsoDate(now);
  for (const type of saleDocuments) {
    const stage = rules.required[type];
    if (!stage) continue;
    const deadline = stage === 'sale' ? rules.saleDate : rules.pickupDate!;
    const rule = {
      type,
      deadline,
      cutoff: type === 'Coggins' ? collectionCutoff(deadline, rules.cogginsMonths!) : undefined,
    };
    const candidates = documents
      .filter((doc) => doc.type === type && doc.horseId === horse.id && doc.state !== 'Archived')
      .map((doc) => evaluateRecord(horse, doc, rule, today, rules.warningDays));
    const best =
      candidates.find((item) => item.status === 'meets') ??
      candidates.find(meetsRule) ??
      candidates.find((item) => ['conflict', 'review', 'processing'].includes(item.status)) ??
      candidates[0];
    result[stage].push(best ?? { ...rule, status: 'missing', detail: 'Upload and review this document.' });
  }
  if (result.sale.some((item) => !meetsRule(item))) result.summary = 'Sale gaps';
  else if (result.pickup.some((item) => !meetsRule(item))) result.summary = 'Pickup gaps';
  else if ([...result.sale, ...result.pickup].some((item) => item.status === 'expiring'))
    result.summary = 'Expiring soon';
  return result;
}
