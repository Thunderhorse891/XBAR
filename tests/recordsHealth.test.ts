import assert from 'node:assert/strict';
import test from 'node:test';
import { recordHealthRows, recordsHealth, summarizeRecords } from '../src/lib/recordsHealth.js';
import { documentsForReview, documentShareStatus } from '../src/features/documents/review.js';
import type { DocumentRecord, HorseRecord } from '../src/types/xbar.js';

const horse = { id: 'mare', name: 'Copper Canyon', registrationNumber: '1234567' } as HorseRecord;
const today = '2026-06-30';
const paper = (id: string, patch: Partial<DocumentRecord> = {}): DocumentRecord => ({
  id,
  title: id,
  horseId: horse.id,
  type: 'Registration',
  state: 'Ready',
  localFileKey: id,
  extractedTextPreview: '',
  uploadedBy: 'Tester',
  uploadedAt: today,
  source: 'Manual Upload',
  duplicateRisk: 'Low',
  confidence: 0,
  entities: {},
  summary: '',
  ...patch,
});
const coggins = (id: string, examDate: string, patch: Partial<DocumentRecord> = {}) =>
  paper(id, { type: 'Coggins', entities: { examDate }, ...patch });

test('no score without active records or a valid local day', () => {
  const old = { ...horse, id: 'archived', archive: { id: 'archive', archivedAt: today } };
  const empty = { total: 0, current: 0, percent: null };
  assert.deepEqual(
    recordsHealth([horse, old], [paper('old', { horseId: old.id }), paper('archived', { state: 'Archived' })], today),
    empty,
  );
  assert.deepEqual(recordsHealth([horse], [paper('one')], '2026-02-30'), empty);
});
test('only approved files with active horses, usable original references and no review conflicts count as current', () => {
  const docs = [
    paper('ok'),
    paper('review', { state: 'Needs Review' }),
    paper('matched', { state: 'Matched' }),
    paper('queued', { state: 'Queued' }),
    paper('missing', { localFileKey: undefined }),
    paper('unassigned', { horseId: undefined }),
    paper('orphan', { horseId: 'deleted' }),
    paper('flagged', { identityReviewRequired: true }),
    paper('cache', { entities: { registrationNumber: '1111111' } }),
    paper('source', { extractedTextPreview: 'Registered Name: River Song\nRegistration Number: 1111111' }),
    paper('dup', { duplicateRisk: 'Possible Duplicate' }),
    paper('kept', { duplicateRisk: 'Possible Duplicate', duplicateReviewedAt: today }),
    paper('unsafe', { fileUrl: 'javascript:void(0)' }),
  ];
  const snapshot = structuredClone(docs);
  const rows = recordHealthRows([horse], docs, today);
  assert.deepEqual(
    rows.filter((row) => row.current).map((row) => row.document.id),
    ['ok', 'kept'],
  );
  assert.deepEqual(summarizeRecords(rows), { total: 13, current: 2, percent: 15 });
  assert.deepEqual(docs, snapshot);
});
test('a conflicting original overrides a matching cache in health, the review queue and packet selection', () => {
  const original = paper('registration', {
    entities: { horseName: horse.name, registrationNumber: horse.registrationNumber },
    extractedTextPreview: 'Registered Name: River Song\nRegistration Number: 1111111',
  });
  const matching = paper('matching', {
    extractedTextPreview: 'Registered Name: Copper Canyon\nRegistration Number: 1234567',
  });
  const docs = [original, matching];
  const snapshot = structuredClone(docs);
  assert.equal(recordHealthRows([horse], docs, today)[0]!.reason, 'Check identity');
  const reviewed = documentsForReview(docs, [horse]);
  assert.equal(reviewed[0]!.state, 'Needs Review');
  assert.equal(reviewed[0]!.entities.registrationNumber, '1111111');
  assert.deepEqual(reviewed.map(documentShareStatus), ['Needs Review', 'Ready to Share']);
  assert.deepEqual(docs, snapshot);
});
test('unresolved duplicates require review and a processing note blocks packet inclusion without undoing approval', () => {
  const docs = [
    paper('duplicate', { duplicateRisk: 'Possible Duplicate' }),
    paper('blank-review', { duplicateRisk: 'Possible Duplicate', duplicateReviewedAt: '   ' }),
    paper('partial', { processingNote: 'Only 3 of 10 pages were read.' }),
    paper('kept', { duplicateRisk: 'Possible Duplicate', duplicateReviewedAt: today }),
    paper('clear', { processingNote: '   ' }),
  ];
  const reviewed = documentsForReview(docs, [horse]);
  assert.equal(documentShareStatus(reviewed[2]), 'Seller only');
  const approved = ['partial', 'kept', 'clear'];
  const eligible = ['kept', 'clear'];
  assert.deepEqual(
    reviewed.filter((doc) => doc.state === 'Ready').map((doc) => doc.id),
    approved,
  );
  for (const candidates of [docs, reviewed]) {
    assert.deepEqual(
      candidates.filter((doc) => documentShareStatus(doc) === 'Ready to Share').map((doc) => doc.id),
      eligible,
    );
  }
  assert.deepEqual(
    recordHealthRows([horse], docs, today)
      .filter((row) => row.current)
      .map((row) => row.document.id),
    approved,
  );
});
test('renewals replace older confirmed papers only after a review and a file are on record', () => {
  const expired = coggins('old', '2025-06-29');
  for (const patch of [
    { state: 'Needs Review' as const },
    { localFileKey: undefined },
    { identityReviewRequired: true },
  ]) {
    const replacement = coggins('new', '2026-06-28', patch);
    assert.deepEqual(recordsHealth([horse], [expired, replacement], today), { total: 2, current: 0, percent: 0 });
  }
  assert.deepEqual(recordsHealth([horse], [expired, coggins('new', '2026-06-28')], today), {
    total: 1,
    current: 1,
    percent: 100,
  });
});
test('the canonical 30-day action window uses local days, never upload timestamps', () => {
  const soon = coggins('soon', '2025-07-30');
  assert.equal(recordsHealth([horse], [soon], today).percent, 100);
  assert.equal(recordsHealth([horse], [soon], '2026-07-01').percent, 0);
  for (const d of [
    coggins('bad', ''),
    coggins('future', '2026-07-01'),
    paper('Insurance', { type: 'Insurance' }),
    paper('Health certificate', { type: 'Vet Record' }),
  ])
    assert.equal(recordsHealth([horse], [d], today).percent, 0);
});
test('a rounded percent never reports all done while a record still needs attention', () => {
  assert.equal(
    recordsHealth(
      [horse],
      [...Array.from({ length: 200 }, (_, i) => paper('record' + i)), paper('last', { state: 'Matched' })],
      today,
    ).percent,
    99,
  );
});
