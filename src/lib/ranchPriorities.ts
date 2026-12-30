import type { TimelineEvent, DocumentRecord, HorseRecord, OwnershipRecord, SalesLead } from '../types/xbar.js';
import { medicalEventTypes } from '../features/health/constants.js';
import { careDay } from './medicalEvidence.js';
import { buyerFollowUpPath } from './buyerRoutes.js';
import { buildCareBoardRows } from './dashboardOps.js';
import { documentDuplicateNeedsReview } from './documentDuplicates.js';
import { buildExpiryRadar } from './documentExpiry.js';
import { documentIdentityCacheNeedsReview, inspectDocumentHorseIdentity } from './ownershipDocumentReview.js';
import { addTaskDays, isCalendarDay } from './taskDeferrals.js';

export function breedingReminderDay(event: TimelineEvent) {
  const date = event.remindOn ?? (event.details && 'dueDate' in event.details ? event.details.dueDate : undefined);
  return date && isCalendarDay(date) ? date : undefined;
}

export type RanchPriority = {
  id: string;
  horseId: string;
  horseName: string;
  kind: 'identity' | 'expiry' | 'care' | 'ownership' | 'buyer' | 'breeding';
  title: string;
  detail: string;
  actionLabel: string;
  href: string;
  urgency: 'urgent' | 'soon' | 'review';
  dueDate?: string;
  documentId?: string;
};

type RanchInput = {
  horses: HorseRecord[];
  documents: DocumentRecord[];
  ownershipRecords: OwnershipRecord[];
  salesLeads?: SalesLead[];
  today: string;
  canUpload?: boolean;
  canReview?: boolean;
  canSell?: boolean;
};

const rank = { urgent: 0, soon: 1, review: 2 };
const dateLabel = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const label = (day: string) => dateLabel.format(new Date(day));
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const libraryPath = (id: string) => '/documents?stage=Library&from=profile&horse=' + encodeURIComponent(id);
const reviewPath = (id: string) => '/documents?stage=Review&document=' + encodeURIComponent(id);

/** Read only. Uses the ranch's local calendar day and already authorized records.
 * Ordinary review, missing documents and undated care stay out of this list. */
export function buildRanchPriorities({
  horses,
  documents,
  ownershipRecords,
  salesLeads = [],
  today,
  canUpload = true,
  canReview = true,
  canSell = true,
}: RanchInput): RanchPriority[] {
  if (!isCalendarDay(today)) return [];
  const now = new Date(today + 'T12:00:00');
  const active = horses.filter((horse) => !horse.archive);
  const byId = new Map(active.map((horse) => [horse.id, horse]));
  const rows = new Map<string, RanchPriority>();
  function add(horse: HorseRecord, row: Omit<RanchPriority, 'horseId' | 'horseName'>) {
    rows.set(row.id, { ...row, horseId: horse.id, horseName: horse.name });
  }
  function timing(day: string) {
    return { dueDate: day, urgency: day <= today ? ('urgent' as const) : ('soon' as const) };
  }
  const due = (day: string) =>
    day === today ? 'Due today' : day < today ? 'Due ' + label(day) + ' · Overdue' : 'Due ' + label(day);

  // Use the same identity evidence as Documents. A suspect horse match cannot
  // act as a confirmed renewal or as an expiry attributed to this horse.
  const eligible: DocumentRecord[] = [];
  for (const doc of documents) {
    const horse = byId.get(doc.horseId ?? '');
    if (!horse || doc.state === 'Queued' || doc.state === 'Archived') continue;
    const source = inspectDocumentHorseIdentity(doc, horse);
    const flagged =
      doc.identityReviewRequired || source.sourceIdentityReviewRequired || documentIdentityCacheNeedsReview(doc, horse);
    const conflict = Boolean(flagged || source.conflictReason);
    if (!conflict && !documentDuplicateNeedsReview(doc)) {
      eligible.push(doc);
      continue;
    }
    // Legacy Ready papers with a source-only mismatch remain in the Library
    // until Documents explicitly places them back in its review queue.
    const inReview = doc.state !== 'Ready' || flagged;
    add(horse, {
      id: 'identity:' + doc.id,
      kind: 'identity',
      documentId: doc.id,
      title: conflict ? 'Check horse identity' : 'Possible duplicate',
      detail: conflict
        ? source.conflictReason && !source.sourceIdentityReviewRequired
          ? 'Compare the ' + doc.type.toLowerCase() + ' with this horse’s record.'
          : doc.type + ' flagged for a horse identity check.'
        : 'Compare this ' + doc.type.toLowerCase() + ' with the original before approval.',
      urgency: conflict ? 'urgent' : 'review',
      actionLabel: inReview ? (canReview ? 'Review file' : 'View file') : 'View files',
      href: inReview ? reviewPath(doc.id) : libraryPath(horse.id),
    });
  }

  // Let the existing radar choose the applicable dates and superseded papers.
  // A pending renewal deserves review before anyone uploads another copy.
  const radar = buildExpiryRadar(
    eligible.sort((a, b) => compare(a.id, b.id)),
    active,
    now,
  );
  const renewals = new Map<string, { date: string; id: string }>();
  for (const item of radar.items) {
    const key = item.kind + ':' + item.horseId;
    if (!item.reviewed && item.expiresOn && item.expiresOn > (renewals.get(key)?.date ?? ''))
      renewals.set(key, { date: item.expiresOn, id: item.documentId });
  }
  for (const item of [...radar.expired, ...radar.under30]) {
    const horse = byId.get(item.horseId ?? '');
    if (!horse || !item.reviewed || !item.expiresOn) continue;
    const renewal = item.renewalInReview ? renewals.get(item.kind + ':' + horse.id)?.id : undefined;
    const window = item.kind === 'Coggins' || item.kind === 'Health certificate';
    const when = item.expiresOn < today ? 'ended' : 'ends';
    const detail = window
      ? 'XBAR window ' + when + ' ' + label(item.expiresOn)
      : 'Expiry on file ' + label(item.expiresOn);
    add(horse, {
      id: 'expiry:' + item.documentId,
      kind: 'expiry',
      documentId: renewal ?? item.documentId,
      title: item.kind + ' renewal',
      detail: detail + (renewal ? ' · Newer file in review' : ''),
      actionLabel: renewal
        ? canReview
          ? 'Review renewal'
          : 'View renewal'
        : canUpload
          ? 'Upload renewal'
          : 'View files',
      href: renewal
        ? reviewPath(renewal)
        : canUpload
          ? '/documents?stage=Upload&from=profile&horse=' + encodeURIComponent(horse.id)
          : libraryPath(horse.id),
      ...timing(item.expiresOn),
    });
  }

  // Coggins is covered above. The care board supplies the canonical reminder
  // windows for completed care, independent of purchases or planned visits.
  const careCutoff = addTaskDays(today, 14);
  // Even horses with no cadence flags can have booked appointments.
  const week = addTaskDays(today, 7);
  const farrierGroups = new Map<string, { horses: Set<string>; entries: RanchPriority[] }>();
  for (const horse of active) {
    const medicalPath = '/medical?horse=' + encodeURIComponent(horse.id);
    // Medical shows follow-ups through the next 14 days. Group identical
    // reminders without disclosing treatment summaries or practitioner names.
    const followUps = new Set<string>();
    for (const event of horse.medicalTimeline ?? []) {
      const planned = event.completionState === 'planned' ? careDay(event.date) : null;
      if (event.id && planned && planned <= careCutoff) {
        const type = medicalEventTypes.find((value) => value === event.status);
        const id = JSON.stringify(['planned', horse.id, event.id]);
        const when = planned === today ? 'Today' : label(planned);
        add(horse, {
          id,
          kind: 'care',
          title: type === 'Farrier' ? 'Farrier visit' : type ? 'Planned ' + type.toLowerCase() : 'Planned care',
          detail: when + (planned < today ? ' · Completion unconfirmed' : ''),
          href: medicalPath + '&event=' + encodeURIComponent(event.id),
          actionLabel: 'View plan',
          ...timing(planned),
        });
        // An assignment is only a clue. Never book, merge or confirm any visit.
        const provider = horse.assignments?.farrier?.trim();
        const barn = horse.location?.barn?.trim();
        const ranch = horse.location?.ranch?.trim();
        if (
          type === 'Farrier' &&
          planned >= today &&
          provider &&
          barn &&
          ranch &&
          ![provider, barn, ranch].some((value) => /^(pending|unknown|unassigned|n\/a|tbd|none|-)$/i.test(value))
        ) {
          const key = JSON.stringify([provider, ranch, barn, planned]);
          const group = farrierGroups.get(key) ?? { horses: new Set<string>(), entries: [] };
          group.horses.add(horse.id);
          group.entries.push(rows.get(id)!);
          farrierGroups.set(key, group);
        }
      }
      const day = event.details && 'followUpDue' in event.details ? event.details.followUpDue : undefined;
      if (!day || !isCalendarDay(day) || day > careCutoff || followUps.has(day)) continue;
      followUps.add(day);
      add(horse, {
        id: 'followup:' + day + ':' + horse.id,
        kind: 'care',
        title: 'Care follow-up',
        detail: due(day),
        actionLabel: 'View care',
        href: medicalPath,
        ...timing(day),
      });
    }
    for (const event of horse.breedingTimeline ?? []) {
      const day = breedingReminderDay(event);
      if (!event.id || event.reminderReviewedFor === day || !day || day > week) continue;
      add(horse, {
        id: JSON.stringify(['breeding', horse.id, event.id]),
        kind: 'breeding',
        title: 'Breeding reminder',
        detail: due(day) + ' · Date on record',
        actionLabel: 'View record',
        href: '/breeding?horse=' + encodeURIComponent(horse.id) + '&event=' + encodeURIComponent(event.id),
        ...timing(day),
      });
    }
  }
  for (const group of farrierGroups.values()) {
    if (group.horses.size < 2) continue;
    for (const item of group.entries)
      item.detail += ' · ' + group.horses.size + ' horses share a barn and farrier. Check for one visit.';
  }
  for (const row of buildCareBoardRows(active, [], [], now)) {
    const horse = byId.get(row.horseId);
    if (!horse) continue;
    const medicalPath = '/medical?horse=' + encodeURIComponent(horse.id);
    for (const signal of row.signals) {
      if (signal.key === 'coggins' || signal.status === 'clear' || !signal.dueDate) continue;
      add(horse, {
        id: 'care:' + signal.key + ':' + horse.id,
        kind: 'care',
        title: signal.key === 'wormer' ? 'Deworming reminder' : 'Dental reminder',
        detail: due(signal.dueDate),
        actionLabel: 'View care',
        href: medicalPath + '&type=' + (signal.key === 'wormer' ? 'Deworming' : 'Dental'),
        ...timing(signal.dueDate),
      });
    }
  }

  // Ownership records can be assigned a date at creation. Present the date
  // as an internal reminder, never a statutory transfer deadline.
  // Ownership opens the first record matching the horse. Never advertise a
  // deadline from a different record than that destination.
  const seenOwners = new Set<string>();
  for (const record of ownershipRecords) {
    if (seenOwners.has(record.horseId)) continue;
    seenOwners.add(record.horseId);
    const horse = byId.get(record.horseId);
    const day = record.complianceDeadline;
    if (!horse || !isCalendarDay(day) || day > week) continue;
    const pending = record.pendingDocuments?.length ?? 0;
    if (!pending && record.transferStatus === 'Clear') continue;
    const reason = pending
      ? pending + (pending === 1 ? ' document pending' : ' documents pending')
      : record.transferStatus;
    add(horse, {
      id: 'ownership:' + horse.id,
      kind: 'ownership',
      title: 'Ownership reminder',
      detail: due(day) + ' · ' + reason,
      actionLabel: 'View ownership',
      href: '/ownership?horse=' + encodeURIComponent(horse.id),
      ...timing(day),
    });
  }
  for (const lead of canSell ? salesLeads : []) {
    const horse = byId.get(lead.horseId);
    const day = lead.nextFollowUp;
    if (!horse || !lead.id || lead.stage === 'Closed' || !day || !isCalendarDay(day) || day > week) continue;
    add(horse, {
      id: 'buyer:' + lead.id,
      kind: 'buyer',
      title: 'Buyer follow-up',
      detail: due(day) + ' · ' + lead.channel,
      actionLabel: 'Open lead',
      href: buyerFollowUpPath(lead.id),
      ...timing(day),
    });
  }

  return [...rows.values()].sort(
    (a, b) =>
      rank[a.urgency] - rank[b.urgency] ||
      compare(a.dueDate ?? '', b.dueDate ?? '') ||
      compare(a.horseName, b.horseName) ||
      compare(a.id, b.id),
  );
}
