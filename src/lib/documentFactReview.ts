import {
  buildHorseEnrichmentFromEntities,
  composeParentField,
  type HorseEnrichmentPatch,
} from '../store/xbarStoreLogic.js';
import type { DocumentEntities, DocumentRecord, HorseRecord } from '../types/xbar.js';
import type { WorkspacePersistReceipt } from './workspaceStorage.js';

// Pass a target only after the identity and role checks. Use the same patch as
// Apply facts, including combined parent names and registration numbers.
export function reviewFactRows(source: DocumentEntities, target?: HorseRecord) {
  const patch = target && buildHorseEnrichmentFromEntities(source, target).patch;
  const fields: [string, string | undefined, (keyof HorseEnrichmentPatch)?][] = [
    ['Horse name', source.horseName],
    ['Registration', source.registrationNumber, 'registrationNumber'],
    ['Owner', source.ownerName, 'owner'],
    ['Registry', source.registry, 'registry'],
    ['Exam date', source.examDate],
    ['Veterinarian', source.veterinarian],
    ['Color', source.color, 'color'],
    ['Sex', source.sex],
    ['Breed', source.breed, 'breed'],
    ['Foaled', source.foaledOn, 'foaledOn'],
    ['Sire', composeParentField(source.sire, source.sireRegistration), 'sire'],
    ['Dam', composeParentField(source.dam, source.damRegistration), 'dam'],
  ];
  return fields.flatMap(([label, value, key]) => {
    if (!value?.trim()) return [];
    const addition = key && patch?.[key];
    const existing = target && key && (key === 'sire' || key === 'dam' ? target.bloodline[key] : target[key]);
    return [{ label, value: addition ?? value.trim(), addition: Boolean(addition), existing: existing?.trim() }];
  });
}

// A stale view must never select the first of several matching records.
// New horse can attach to any matching profile, so its roster IDs must be unique.
export function reviewSelectionCurrent(
  state: { documents: DocumentRecord[]; horses: HorseRecord[] },
  original: DocumentRecord | undefined,
  target?: HorseRecord,
) {
  if (!original?.id || original.state === 'Archived' || original.state === 'Queued') return false;
  const matches = state.documents.filter((doc) => doc.id === original.id);
  if (matches.length !== 1 || matches[0] !== original) return false;
  if (target) {
    const horses = state.horses.filter((horse) => horse.id === target.id);
    return Boolean(target.id && horses.length === 1 && horses[0] === target);
  }
  const ids = new Set(state.horses.map((horse) => horse.id));
  return !original.horseId && !ids.has('') && ids.size === state.horses.length;
}

// Each synchronous store action queues its own workspace snapshot. Capture
// both receipts before yielding so a later, unrelated save cannot stand in.
export async function reviewWritesConfirmed(
  before: WorkspacePersistReceipt | null,
  record: WorkspacePersistReceipt | null,
  audit: WorkspacePersistReceipt | null,
) {
  if (!record || !audit || before === record || record === audit || before === audit) return false;
  if (record.name !== 'xbar-live-workspace' || audit.name !== record.name) return false;
  const writes = await Promise.allSettled([record.completed, audit.completed]);
  return writes.every((write) => write.status === 'fulfilled' && write.value === true);
}
