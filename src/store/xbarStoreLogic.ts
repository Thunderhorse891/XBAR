import { validBill } from '../lib/ranchLedger.js';
import { localIsoDate } from '../lib/format.js';
import {
  isOwnershipProofReviewed,
  assessOwnershipDocument,
  documentIdentityCacheNeedsReview,
} from '../lib/ownershipDocumentReview.js';
import { createId, todayStamp } from '../lib/xbarRuntime.js';
import { normalizePedigreeValue } from '../lib/registrationExtraction.js';
import type {
  AssetCondition,
  AssetStatus,
  AuditAction,
  AuditEntityType,
  AuditEvent,
  DocumentEntities,
  DocumentRecord,
  DocumentSource,
  ExpenseCategory,
  HorseNote,
  HorseRecord,
  HorseSegment,
  HorseSex,
  HorseStatus,
  IntakeBatch,
  OwnershipProofRequirement,
  OwnershipRecord,
  SalesLead,
} from '../types/xbar.js';

export type NewHorseInput = {
  name: string;
  barnName: string;
  segment: HorseSegment;
  status: HorseStatus;
  sex: HorseSex;
  owner: string;
  ownerEntity: string;
  aqhaNumber?: string;
  registrationNumber?: string;
  registry?: string;
  color?: string;
  breed?: string;
  foaledOn?: string;
  sire?: string;
  sireRegistration?: string;
  dam?: string;
  damRegistration?: string;
  barn: string;
  pasture: string;
};

export type DocumentIntakeInput = {
  files: File[];
  horseId?: string;
  source: DocumentSource;
  uploadedBy: string;
  label?: string;
  createHorseFromBatch?: boolean;
};

export type MediaUploadInput = {
  horseId: string;
  files: File[];
  kind?: 'Hero' | 'Conformation' | 'Sale Still' | 'Pedigree' | 'Document Cover';
  makePrimary?: boolean;
};

export type LeadInput = {
  name: string;
  channel: SalesLead['channel'];
  horseId: string;
  shareReady?: boolean;
};

export type AssetPatch = {
  status?: AssetStatus;
  condition?: AssetCondition;
  assignedTo?: string;
  location?: string;
  nextService?: string;
  notes?: string;
};

export type LocationPatch = {
  barn?: string;
  pasture?: string;
  stall?: string;
};

export type ExpenseReceiptInput = {
  billDueOn?: string;
  distinctFromReceiptId?: string;
  horseId?: string;
  title: string;
  category: ExpenseCategory;
  vendor: string;
  amount: number;
  receiptDate: string;
  /** Optional, but only together with `unit`: a quantity with no unit prices nothing. */
  quantity?: number;
  unit?: string;
  notes?: string;
  uploadedBy: string;
  file?: File | null;
};

function requireValue(value: string, label: string, minLength = 2) {
  if (value.trim().length < minLength) {
    return `${label} is required.`;
  }

  return null;
}

export function defaultOwnershipProofRequirements(recordId?: string): OwnershipProofRequirement[] {
  return [
    {
      id: recordId ? `derived-proof:${recordId}:bill_of_sale` : createId('proof'),
      kind: 'bill_of_sale',
      label: 'Bill of Sale',
      status: 'missing',
    },
    {
      id: recordId ? `derived-proof:${recordId}:registration_certificate` : createId('proof'),
      kind: 'registration_certificate',
      label: 'Registration certificate',
      status: 'missing',
    },
    {
      id: recordId ? `derived-proof:${recordId}:transfer_form` : createId('proof'),
      kind: 'transfer_form',
      label: 'Signed transfer form',
      status: 'missing',
    },
    {
      id: recordId ? `derived-proof:${recordId}:signature_page` : createId('proof'),
      kind: 'signature_page',
      label: 'Signature page — all parties',
      status: 'missing',
    },
  ];
}

export function computeOwnershipConfidence(requirements: OwnershipProofRequirement[]): number {
  if (!requirements.length) {
    return 0;
  }
  const score = requirements.reduce((sum, requirement) => {
    if (isOwnershipProofReviewed(requirement)) return sum + 1;
    return sum;
  }, 0);
  return Math.round((100 * score) / requirements.length);
}

// Backfills the structured proof chain onto records persisted before the
// proof model existed. Idempotent: normalized records pass through unchanged
// apart from the recomputed confidence.
export function normalizeOwnershipRecord(
  record: OwnershipRecord,
  documents?: DocumentRecord[],
  horse?: HorseRecord,
): OwnershipRecord {
  const proofRequirements = record.proofRequirements?.length
    ? record.proofRequirements.map((item) => {
        const document = documents?.find((source) => source.id === item.documentId);
        return item.status === 'verified' &&
          (!isOwnershipProofReviewed(item, document) ||
            (documents &&
              (!document ||
                document.state !== 'Ready' ||
                document.horseId !== record.horseId ||
                document.identityReviewRequired ||
                documentIdentityCacheNeedsReview(document, horse) ||
                (document.duplicateRisk === 'Possible Duplicate' && !document.duplicateReviewedAt))) ||
            (horse && !assessOwnershipDocument(document, horse, item.kind).ok))
          ? { ...item, status: 'linked' as const }
          : item;
      })
    : defaultOwnershipProofRequirements(record.id);
  return {
    ...record,
    proofRequirements,
    auditEvents: record.auditEvents ?? [],
    confidence: computeOwnershipConfidence(proofRequirements),
  };
}

export function canMarkTransferClear(record: OwnershipRecord): { ok: boolean; blockers: string[] } {
  const requirements = record.proofRequirements?.length
    ? record.proofRequirements
    : defaultOwnershipProofRequirements();
  const blockers = requirements
    .filter((requirement) => !isOwnershipProofReviewed(requirement))
    .map((requirement) => `${requirement.label} — ${requirement.status}`);
  return { ok: blockers.length === 0, blockers };
}

export function createAuditEvent(input: {
  actor: string;
  action: AuditAction;
  entityType: AuditEntityType;
  entityId: string;
  summary: string;
  context?: Record<string, string>;
}): AuditEvent {
  return {
    id: createId('audit'),
    at: new Date().toISOString(),
    actor: input.actor,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    summary: input.summary,
    context: input.context,
  };
}

export function createOwnershipRecord(horse: HorseRecord): OwnershipRecord {
  const id = createId('ownership');
  const proofRequirements = defaultOwnershipProofRequirements();
  return {
    id,
    horseId: horse.id,
    legalOwner: horse.owner,
    transferStatus: 'Attention Required',
    pendingDocuments: ['Ownership memo', 'Registration proof'],
    complianceDeadline: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    confidence: computeOwnershipConfidence(proofRequirements),
    auditTrail: [
      `${todayStamp()} Ownership record created from horse record`,
      `${todayStamp()} Supporting ownership documents still need upload`,
    ],
    proofRequirements,
    auditEvents: [
      createAuditEvent({
        actor: 'system',
        action: 'created',
        entityType: 'ownership',
        entityId: id,
        summary: 'Ownership record created — document checklist initialized',
      }),
    ],
  };
}

export function validateNewHorseInput(input: NewHorseInput) {
  return (
    requireValue(input.name, 'Registered name', 3) ??
    requireValue(input.barnName, 'Barn name', 2) ??
    requireValue(input.owner, 'Owner', 2) ??
    requireValue(input.ownerEntity, 'Owner entity', 2)
  );
}

export function validateLeadInput(input: LeadInput) {
  return requireValue(input.name, 'Lead name', 2);
}

export function validateHorseNoteInput(note: Pick<HorseNote, 'title' | 'body' | 'author' | 'tone'>) {
  return (
    requireValue(note.title, 'Note title', 2) ??
    requireValue(note.body, 'Note body', 4) ??
    requireValue(note.author, 'Author', 2)
  );
}

export function validateLocationPatch(patch: LocationPatch) {
  if (!patch.barn?.trim() && !patch.pasture?.trim() && !patch.stall?.trim()) {
    return 'Enter at least one location field before saving.';
  }
  return null;
}

export function validateAssetPatch(patch: AssetPatch) {
  if (!patch.location?.trim()) {
    return 'Location is required before saving an asset.';
  }

  if ((patch.status === 'Assigned' || patch.status === 'In Service') && !patch.assignedTo?.trim()) {
    return 'Assigned to is required when an asset is assigned or in service.';
  }

  if (
    (patch.status === 'In Service' || patch.condition === 'Service Soon' || patch.condition === 'Attention Required') &&
    !patch.nextService?.trim()
  ) {
    return 'Next service date is required for maintenance-sensitive assets.';
  }

  return null;
}

export function validateExpenseReceiptInput(input: ExpenseReceiptInput) {
  return (
    requireValue(input.title, 'Receipt label', 2) ??
    requireValue(input.vendor, 'Vendor', 2) ??
    requireValue(input.uploadedBy, 'Uploaded by', 2) ??
    (!Number.isFinite(input.amount) || input.amount <= 0 ? 'Amount must be greater than zero.' : null) ??
    (!input.receiptDate?.trim() ? 'Receipt date is required.' : null) ??
    (input.billDueOn !== undefined && !validBill(input, localIsoDate())
      ? 'Use an amount in cents, a bill date no later than today and a due date on or after the bill date.'
      : null) ??
    validateExpenseQuantity(input)
  );
}

/** Receipts bought by the unit — the ones whose quantity feeds the supplier price watch. */
export const PRICED_BY_UNIT_CATEGORIES: ReadonlySet<ExpenseCategory> = new Set(['Feed', 'Supplements', 'Bedding']);

/**
 * A typed quantity as a number: undefined when blank, NaN when it is not a
 * plain positive amount. Thousands separators are the only formatting
 * accepted. Stripping everything that is not a digit turned "-5" into 5 and
 * "1/2" into 12 — a different, valid-looking quantity that would then price
 * every bale wrong.
 */
export function parseReceiptQuantity(text: string | undefined): number | undefined {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return undefined;
  // Thousands separators only where they belong: 1,200 and 12,500.5, never
  // 1234,567 or 1,2 — a mistyped separator is refused, not stripped.
  const grouped = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(trimmed);
  const plain = grouped ? trimmed.replace(/,/g, '') : trimmed;
  return /^(\d+(\.\d+)?|\.\d+)$/.test(plain) ? Number(plain) : Number.NaN;
}

/*
 * Quantity and unit are what turn a receipt into a price per unit. Half of the
 * pair is refused rather than dropped: saving "12" with no unit, or "bale" with
 * no count, would store a receipt that looks priced and silently is not.
 */
function validateExpenseQuantity(input: Pick<ExpenseReceiptInput, 'quantity' | 'unit'>) {
  const hasQuantity = input.quantity !== undefined && input.quantity !== null;
  const hasUnit = Boolean(input.unit?.trim());
  if (!hasQuantity && !hasUnit) return null;
  if (!hasQuantity || !Number.isFinite(input.quantity) || (input.quantity ?? 0) <= 0) {
    return 'Quantity must be greater than zero when a unit is entered.';
  }
  return hasUnit ? null : 'Enter a unit (bale, ton, bag) with the quantity.';
}

export function summarizeBatch(batch: IntakeBatch, documents: DocumentRecord[]): IntakeBatch {
  const batchDocuments = documents.filter((document) => document.batchId === batch.id);
  if (!batchDocuments.length) {
    return batch;
  }

  const fileCount = batchDocuments.length;
  const processedCount = batchDocuments.filter((document) => document.state !== 'Queued').length;
  const needsReviewCount = batchDocuments.filter((document) => document.state === 'Needs Review').length;
  const matchedCount = batchDocuments.filter(
    (document) => document.state === 'Matched' || document.state === 'Ready',
  ).length;

  let state: IntakeBatch['state'] = 'Queued';
  if (needsReviewCount > 0) {
    state = 'Reviewing';
  } else if (matchedCount >= fileCount) {
    state = 'Completed';
  }

  return {
    ...batch,
    fileCount,
    processedCount,
    needsReviewCount,
    matchedCount,
    state,
  };
}

// Compose a parent's name with its registration number for the bloodline
// field, e.g. "SHINING SPARK (AQHA 3038883)". Mirrors createHorseRecord.
export function composeParentField(name?: string, registration?: string): string {
  const trimmedName = normalizePedigreeValue(name) ?? '';
  if (!trimmedName) return '';
  const trimmedReg = normalizePedigreeValue(registration);
  return trimmedReg ? `${trimmedName} (${trimmedReg})` : trimmedName;
}

// The subset of HorsePatch that document extraction can supply.
export type HorseEnrichmentPatch = {
  registrationNumber?: string;
  registry?: string;
  owner?: string;
  color?: string;
  breed?: string;
  foaledOn?: string;
  sire?: string;
  dam?: string;
};

/**
 * Build a fill-the-blanks patch that copies the facts a document extracted
 * onto an existing horse, and a human-readable list of what was applied.
 * Existing values are never overwritten — only empty fields are filled — so a
 * registration paper enriches a record without clobbering verified data.
 */
export function buildHorseEnrichmentFromEntities(
  entities: DocumentEntities,
  horse: HorseRecord,
): { patch: HorseEnrichmentPatch; applied: string[] } {
  const patch: HorseEnrichmentPatch = {};
  const applied: string[] = [];
  const isEmpty = (value: string | undefined) => !value || !value.trim();

  const registration = entities.registrationNumber?.trim();
  if (registration && isEmpty(horse.registrationNumber)) {
    patch.registrationNumber = registration;
    applied.push(`registration # ${registration}`);
  }
  const registry = entities.registry?.trim();
  if (registry && isEmpty(horse.registry)) {
    patch.registry = registry;
    applied.push(`registry ${registry}`);
  }
  const owner = entities.ownerName?.trim();
  if (owner && isEmpty(horse.owner)) {
    patch.owner = owner;
    applied.push(`owner ${owner}`);
  }
  const color = entities.color?.trim();
  if (color && isEmpty(horse.color)) {
    patch.color = color;
    applied.push(`color ${color}`);
  }
  const breed = entities.breed?.trim();
  if (breed && isEmpty(horse.breed)) {
    patch.breed = breed;
    applied.push(`breed ${breed}`);
  }
  const foaledOn = entities.foaledOn?.trim();
  if (foaledOn && isEmpty(horse.foaledOn)) {
    patch.foaledOn = foaledOn;
    applied.push(`foaled ${foaledOn}`);
  }
  const sire = composeParentField(entities.sire, entities.sireRegistration);
  if (sire && isEmpty(horse.bloodline.sire)) {
    patch.sire = sire;
    applied.push(`sire ${sire}`);
  }
  const dam = composeParentField(entities.dam, entities.damRegistration);
  if (dam && isEmpty(horse.bloodline.dam)) {
    patch.dam = dam;
    applied.push(`dam ${dam}`);
  }

  return { patch, applied };
}

/*
 * Is this file an XBAR workspace backup at all?
 *
 * Extracted from `importWorkspaceBackup` so a caller can ask BEFORE it changes
 * anything. Restoring a backup now also writes file bytes into the on-device
 * vault, under the keys the backup carries — so a payload that turns out to be
 * rejected must be rejected before those writes, not after. Overwriting the
 * blobs of the workspace currently loaded, and then reporting "Import blocked",
 * would leave real documents silently pointing at some other file's bytes.
 *
 * Deliberately the same shape check the import itself applies, in one place, so
 * the two cannot disagree about what counts as a backup.
 */
export function workspaceBackupPayload(backup: unknown): Record<string, unknown> | null {
  const payload =
    backup && typeof backup === 'object' && 'workspace' in (backup as Record<string, unknown>)
      ? (backup as { workspace: unknown }).workspace
      : backup;

  if (!payload || typeof payload !== 'object') return null;

  const record = payload as Record<string, unknown>;
  if (!('horses' in record) && !('documents' in record) && !('subscription' in record)) {
    return null;
  }

  return record;
}

/*
 * Who a long-running document intake is being performed as.
 *
 * An intake spans uploads and OCR, which is long enough for another tab to
 * sign a different account in underneath it. Captured when the batch starts
 * and compared again at the moment it commits: if either half has moved, the
 * records belong to an account that is no longer the one this store holds, and
 * installing them would file one customer's documents inside another
 * customer's ranch.
 *
 * A missing value is not a wildcard. Signing out (an id becoming '') and
 * signing in from a signed-out state (an id arriving) are both changes, so
 * they are compared as plain values rather than being excused when empty.
 */
export type IntakeIdentity = { userId: string; workspaceId: string };

export function intakeIdentityChanged(before: IntakeIdentity, after: IntakeIdentity): boolean {
  return before.userId !== after.userId || before.workspaceId !== after.workspaceId;
}

/*
 * The same question for a photo batch, asked after the files are ALREADY
 * stored. A different account, or a sign-out, is still a change. But a blank
 * workspace id with the same account signed in is the access profile
 * reloading after a token refresh, not a move to another ranch -- the files
 * are already filed under the batch's workspace, and discarding them would
 * strand them there for good (clients cannot delete storage objects).
 */
export function photoBatchIdentityChanged(before: IntakeIdentity, after: IntakeIdentity): boolean {
  if (before.userId !== after.userId) return true;
  return after.workspaceId !== '' && after.workspaceId !== before.workspaceId;
}

/*
 * Whether a Storage upload error is a policy refusal (RLS or authorization)
 * rather than a transport failure. Storage reports an RLS refusal as 403 /
 * "new row violates row-level security policy"; older responses carry it as a
 * 400 with that message, so the message is checked too.
 */
export function isStoragePolicyRefusal(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { status?: unknown; statusCode?: unknown; message?: unknown };
  if (candidate.status === 401 || candidate.status === 403) return true;
  if (candidate.statusCode === '401' || candidate.statusCode === '403') return true;
  return typeof candidate.message === 'string' && /row-level security|unauthorized/i.test(candidate.message);
}
