import assert from 'node:assert/strict';
import test from 'node:test';
import { recordHealthRows, recordsHealth, summarizeRecords } from '../src/lib/recordsHealth.js';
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
