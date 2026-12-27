import { ownershipReviewBlockers } from './ownershipDocumentReview.js';
import { CURRENT_COGGINS_DAYS, hasCurrentReadyDocument } from './documentCurrency.js';
import { assessSaleRequirements, meetsRule } from './saleRequirements.js';
import type { DocumentRecord, HorseRecord, OwnershipRecord } from '../types/xbar.js';

export type SaleHold = {
  held: boolean;
  reasons: string[];
  ownershipConfidence: number;
  transferStatus: string;
  missingTitleProof: string[];
  ownershipReviewBlockers: string[];
};

function hasCurrentCoggins(documents: DocumentRecord[], horseId: string, now = new Date()) {
  return hasCurrentReadyDocument(
    documents.filter((document) => document.horseId === horseId && document.type === 'Coggins'),
    CURRENT_COGGINS_DAYS,
    now,
  );
}

export function buildSaleHold(
  horse: HorseRecord,
  documents: DocumentRecord[],
  ownershipRecord?: OwnershipRecord,
  now = new Date(),
): SaleHold {
  const reasons: string[] = [];
  const proofBlockers = ownershipReviewBlockers(ownershipRecord, horse, documents);
  reasons.push(...proofBlockers.map((blocker) => `Ownership review: ${blocker}`));
  const missingTitleProof = [...(ownershipRecord?.pendingDocuments ?? [])];
  const hasOwnershipProof = documents.some(
    (document) =>
      document.horseId === horse.id &&
      document.state === 'Ready' &&
      ['Registration', 'Bill of Sale', 'Transfer Packet', 'Ownership Memo'].includes(document.type),
  );

  if (horse.status === 'Medical Review') reasons.push('Medical Review blocks sale release.');
  if (horse.sale?.requirements === undefined) {
    // Preserve the existing internal hold for legacy records. It cannot establish
    // sale eligibility or authorize document sharing.
    if (!hasCurrentCoggins(documents, horse.id, now)) reasons.push('Current Coggins is missing.');
  } else {
    const { sale, error } = assessSaleRequirements(horse, documents, now);
    if (error) reasons.push(`Check sale rules. ${error}`);
    // Pickup gaps remain visible in the seller's checklist. They are not due
    // at sale and must never become pre-sale holds.
    for (const check of sale) {
      if (meetsRule(check)) continue;
      const cutoff = check.cutoff ? ` Collection must be on or after ${check.cutoff}.` : '';
      reasons.push(`${check.type} required before sale on ${check.deadline}. ${check.detail}${cutoff}`);
    }
  }
  if (!ownershipRecord) reasons.push('Ownership record is missing.');
  if (ownershipRecord && ownershipRecord.transferStatus !== 'Clear')
    reasons.push(`Transfer status is ${ownershipRecord.transferStatus}.`);
  if (!hasOwnershipProof) {
    reasons.push('Registry or legal-owner proof is missing.');
    missingTitleProof.push('Registry or legal-owner proof');
  }
  horse.alerts
    .filter((alert) => alert.severity === 'high')
    .forEach((alert) => reasons.push(`${alert.title}: ${alert.summary}`));

  return {
    ownershipReviewBlockers: proofBlockers,
    held: reasons.length > 0,
    reasons: [...new Set(reasons)],
    ownershipConfidence: ownershipRecord?.confidence ?? 0,
    transferStatus: ownershipRecord?.transferStatus ?? 'Attention Required',
    missingTitleProof: [...new Set(missingTitleProof)],
  };
}
