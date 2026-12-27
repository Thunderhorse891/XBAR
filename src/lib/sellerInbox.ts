import type { HorseRecord, DocumentRecord } from '../types/xbar.js';
import { assessSaleRequirements, checkStatuses, meetsRule } from './saleRequirements.js';
import { documentDuplicateNeedsReview } from './documentDuplicates.js';
import { documentIdentityCacheNeedsReview } from './ownershipDocumentReview.js';

export type SellerAction = {
  id: string;
  horse: string;
  horseId: string | null;
  label: string;
  reason: string;
  deadline: string;
  to: string;
  kind: 'conflict' | 'review' | 'sale' | 'pickup' | 'expiring';
};

function documentRoute(id: string, stage: 'Review' | 'Library' | 'Processing', horseId?: string) {
  const query = new URLSearchParams({ stage, record: id, from: 'home' });
  if (horseId) query.set('horse', horseId);
  return '/documents?' + query;
}

/** Each record has one action. A sale deadline refines the general review
 * action, without turning a suggested horse into a confirmed assignment. */
export function sellerInbox(horses: HorseRecord[], documents: DocumentRecord[], day: string): SellerAction[] {
  const now = new Date(day + 'T12:00:00');
  const active = new Map(horses.filter((h) => !h.archive).map((h) => [h.id, h]));
  const archived = new Set(horses.filter((h) => h.archive).map((h) => h.id));
  const byDoc = new Map<string, DocumentRecord>();
  const byHorse = new Map<string, DocumentRecord[]>();
  const actions = new Map<string, SellerAction>();
  for (const doc of documents) {
    if (doc.state === 'Archived' || (doc.horseId && archived.has(doc.horseId))) continue;
    byDoc.set(doc.id, doc);
    const horse = doc.horseId ? active.get(doc.horseId) : undefined;
    if (horse) {
      let list = byHorse.get(horse.id);
      if (!list) byHorse.set(horse.id, (list = []));
      list.push(doc);
    }
    const pending = doc.state === 'Needs Review' || doc.state === 'Matched';
    const conflict =
      doc.identityReviewRequired || doc.batchReviewNote || (horse && documentIdentityCacheNeedsReview(doc, horse));
    const duplicate = documentDuplicateNeedsReview(doc);
    if (!pending && !conflict && !duplicate) continue;
    actions.set(doc.id, {
      id: doc.id,
      horse: horse?.name || 'Unassigned',
      horseId: horse?.id ?? null,
      kind: conflict ? 'conflict' : 'review',
      label: conflict ? 'Check horse identity' : duplicate ? 'Compare duplicate' : 'Review ' + doc.type,
      reason: conflict ? 'Identifiers need review' : duplicate ? 'Possible duplicate' : doc.title,
      deadline: '',
      to: documentRoute(doc.id, pending ? 'Review' : 'Library', horse?.id),
    });
  }
  for (const horse of active.values()) {
    if (!horse.sale?.requirements) continue;
    const checks = assessSaleRequirements(horse, byHorse.get(horse.id) ?? [], now);
    if (checks.error) {
      const id = 'rules:' + horse.id;
      actions.set(id, {
        id,
        horse: horse.name,
        horseId: horse.id,
        label: 'Check sale rules',
        reason: checks.error,
        deadline: '',
        kind: 'sale',
        to: '/horses/' + encodeURIComponent(horse.id) + '?tab=Ready+to+Sell',
      });
      continue;
    }
    for (const stage of ['sale', 'pickup'] as const) {
      for (const check of checks[stage]) {
        if (meetsRule(check) && check.status !== 'expiring') continue;
        const doc = check.documentId ? byDoc.get(check.documentId) : undefined;
        const id = doc?.id ?? 'missing:' + horse.id + ':' + check.type;
        const replace = ['expired', 'too-old', 'unavailable', 'missing'].includes(check.status);
        const focus = stage === 'sale' ? 'Before sale' : 'At pickup';
        const priority = check.status === 'conflict' ? 'conflict' : check.status === 'expiring' ? 'expiring' : stage;
        const upload = '/documents?' + new URLSearchParams({ horse: horse.id, upload: '1', from: 'home' });
        const route =
          doc && !replace
            ? documentRoute(
                doc.id,
                doc.state === 'Queued' ? 'Processing' : doc.state === 'Ready' ? 'Library' : 'Review',
                horse.id,
              )
            : upload;
        actions.set(id, {
          id,
          horse: horse.name,
          horseId: horse.id,
          deadline: check.deadline,
          kind: priority,
          label: (replace ? 'Upload ' : check.status === 'processing' ? 'Check ' : 'Review ') + check.type,
          reason: focus + ' · ' + checkStatuses[check.status],
          to: route,
        });
      }
    }
  }
  const priority = { conflict: 0, sale: 1, pickup: 2, review: 3, expiring: 4 };
  return [...actions.values()].sort(
    (a, b) =>
      Number(b.kind === 'conflict') - Number(a.kind === 'conflict') ||
      (a.deadline || '9999-12-31').localeCompare(b.deadline || '9999-12-31') ||
      priority[a.kind] - priority[b.kind] ||
      a.horse.localeCompare(b.horse) ||
      a.id.localeCompare(b.id),
  );
}
