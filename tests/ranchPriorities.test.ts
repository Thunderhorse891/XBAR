import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRanchPriorities } from '../src/lib/ranchPriorities.js';
import type { DocumentRecord, HorseRecord, OwnershipRecord, SalesLead } from '../src/types/xbar.js';

const horse = {
  id: 'mare&1',
  name: 'Sunrise Bay',
  barnName: 'Sunny',
  registrationNumber: '6123456',
  medicalTimeline: [],
} as unknown as HorseRecord;
const base = { horses: [horse], documents: [], ownershipRecords: [], today: '2026-03-08' };
const paper = (id: string, fields: Partial<DocumentRecord> = {}) =>
  ({
    id,
    horseId: horse.id,
    type: 'Coggins',
    title: 'private record',
    fileName: 'private.pdf',
    state: 'Ready',
    entities: {},
    uploadedAt: '2026-03-08',
    ...fields,
  }) as DocumentRecord;
const exam = (id: string, examDate: string, fields: Partial<DocumentRecord> = {}) =>
  paper(id, { entities: { examDate }, ...fields });

test('a new horse and routine intake are quiet, even with invalid, future or unconfirmed dates', () => {
  assert.deepEqual(buildRanchPriorities(base), []);
  const documents = [
    paper('plain', { state: 'Needs Review' }),
    exam('upload', '2025-03-01', { state: 'Matched' }),
    exam('invalid', '2025-02-29'),
    exam('future', '2027-01-01'),
    exam('archived', '2025-01-02', { state: 'Archived' }),
    paper('today'),
  ];
  assert.deepEqual(buildRanchPriorities({ ...base, documents }), []);
  assert.deepEqual(
    buildRanchPriorities({ ...base, today: '2026-02-29', documents: [exam('valid', '2025-03-01')] }),
    [],
  );
});

test('source, prior identity conflicts and unresolved duplicates open their own document actions without exposing evidence', () => {
  const documents = [
    paper('original', {
      type: 'Registration',
      state: 'Needs Review',
      extractedTextPreview: 'Horse Name: Midnight Sky\nRegistration Number: 6777333',
    }),
    paper('cached', { entities: { horseName: 'Midnight Sky', examDate: '2025-03-01' } }),
    paper('flag&one', { identityReviewRequired: true, duplicateRisk: 'Possible Duplicate' }),
    paper('ignore', { duplicateRisk: 'Possible Duplicate', state: 'Matched', duplicateReviewedAt: '2026-03-03' }),
    paper('duplicate', { duplicateRisk: 'Possible Duplicate', state: 'Matched' }),
  ];
  const rows = buildRanchPriorities({ ...base, documents });
  assert.deepEqual(rows.map((row) => row.documentId).sort(), ['cached', 'duplicate', 'flag&one', 'original']);
  assert.equal(rows.at(-1)?.urgency, 'review');
  assert.equal(rows.find((row) => row.documentId === 'flag&one')?.href, '/documents?stage=Review&document=flag%26one');
  assert.ok(rows.every((row) => row.kind === 'identity'));
  assert.doesNotMatch(JSON.stringify(rows), /private|Midnight Sky|6777333/);
});

test('only a reviewed replacement resolves an expiry, pending renewal goes straight to review', () => {
  const old = exam('old', '2025-03-07');
  const documents = [exam('older', '2024-01-03'), old, exam('next', '2026-02-01', { state: 'Needs Review' })];
  const [row, ...others] = buildRanchPriorities({ ...base, documents });
  assert.equal(others.length, 0);
  assert.equal(row?.kind, 'expiry');
  assert.equal(row?.urgency, 'urgent');
  assert.equal(row?.dueDate, '2026-03-07');
  assert.equal(row?.documentId, 'next');
  assert.equal(row?.href, '/documents?stage=Review&document=next');
  assert.match(row!.detail, /Mar 7, 2026/);
  assert.deepEqual(buildRanchPriorities({ ...base, documents: [...documents, exam('approved', '2026-03-01')] }), []);
  assert.equal(
    buildRanchPriorities({ ...base, documents: [old] })[0]?.href,
    '/documents?stage=Upload&from=profile&horse=mare%261',
  );
});

test('expiry windows respect the last day, 30 day boundary, and independent insurance policies', () => {
  const policy = (id: string, date: string) =>
    paper(id, { type: 'Insurance', extractedTextPreview: 'Policy expires: ' + date });
  const documents = [
    exam('today', '2025-03-08'),
    policy('soon', '04/06/2026'),
    policy('later', '04/07/2026'),
    policy('over', '03/01/2026'),
  ];
  const rows = buildRanchPriorities({ ...base, documents });
  assert.deepEqual(
    rows.map((row) => [row.documentId, row.urgency]),
    [
      ['over', 'urgent'],
      ['today', 'urgent'],
      ['soon', 'soon'],
    ],
  );
  assert.doesNotMatch(rows[1]!.title, /expired/i);
});

test('care reminders use completed care only, roll forward with new evidence and tolerate reordered inputs', () => {
  const care = (status: string, date: string, completionState = 'completed') => ({ status, date, completionState });
  const mare = {
    ...horse,
    medicalTimeline: [
      care('Deworming', '2025-12-07'),
      care('Dental', '2025-04-01'),
      care('Deworming', '2026-03-01', 'planned'),
      care('Dental', '2026-03-09'),
    ],
  } as HorseRecord;
  const rows = buildRanchPriorities({ ...base, horses: [mare] });
  assert.deepEqual(
    rows.map((r) => [r.dueDate, r.urgency]),
    [
      ['2026-03-07', 'urgent'],
      ['2026-04-01', 'soon'],
    ],
  );
  assert.deepEqual(
    rows.map((r) => r.href),
    ['/medical?horse=mare%261&type=Deworming', '/medical?horse=mare%261&type=Dental'],
  );
  const updated = {
    ...mare,
    medicalTimeline: [...mare.medicalTimeline, care('Deworming', '2026-03-08')],
  } as HorseRecord;
  assert.deepEqual(buildRanchPriorities({ ...base, horses: [updated] }), [rows[1]]);
});

test('ownership and buyer follow-ups require active assignments, actionable status and valid dates', () => {
  const ownership = (date: string, fields: Partial<OwnershipRecord> = {}) =>
    ({
      id: 'o',
      horseId: horse.id,
      complianceDeadline: date,
      transferStatus: 'Pending Signatures',
      pendingDocuments: [],
      ...fields,
    }) as OwnershipRecord;
  const buyer = (id: string, date: string, fields: Partial<SalesLead> = {}) =>
    ({
      id,
      name: 'Private buyer',
      notes: 'Private terms',
      horseId: horse.id,
      stage: 'Offer',
      nextFollowUp: date,
      ...fields,
    }) as SalesLead;
  const salesLeads = [
    buyer('due/now', '2026-03-08'),
    buyer('due/now', '2026-03-08'),
    buyer('closed', '2026-01-01', { stage: 'Closed' }),
    buyer('later', '2026-03-16'),
    buyer('missing', '2026-01-01', { horseId: 'gone' }),
    buyer('bad', '2026-02-30'),
  ];
  const input = { ...base, ownershipRecords: [ownership('2026-03-11')], salesLeads };
  const rows = buildRanchPriorities(input);
  assert.deepEqual(
    rows.map((r) => [r.kind, r.href]),
    [
      ['buyer', '/buyers/due%2Fnow'],
      ['ownership', '/ownership?horse=mare%261'],
    ],
  );
  assert.doesNotMatch(JSON.stringify(rows), /Private|legal/i);
  assert.deepEqual(buildRanchPriorities({ ...input, salesLeads: [...salesLeads].reverse() }), rows);
  assert.deepEqual(
    buildRanchPriorities({
      ...input,
      horses: [{ ...horse, archive: { id: 'gone', archivedAt: base.today } }],
      documents: [exam('old', '2024-01-01')],
    }),
    [],
  );
  for (const record of [
    ownership('2026-03-08', { transferStatus: 'Clear' }),
    ownership('2026-02-31'),
    ownership('2027-03-08'),
  ])
    assert.deepEqual(buildRanchPriorities({ ...base, ownershipRecords: [record] }), []);
});

test('explicit follow-ups respect the medical calendar and never reproduce clinical notes', () => {
  const entries = ['2026-03-02', '2026-03-02', '2026-03-22', '2026-03-23', '2026-02-31'].map((followUpDue) => ({
    details: { recordType: 'exam', followUpDue, medication: 'Private medication' },
  }));
  const mare = { ...horse, medicalTimeline: entries } as unknown as HorseRecord;
  const rows = buildRanchPriorities({ ...base, horses: [mare] });
  assert.deepEqual(
    rows.map((row) => row.dueDate),
    ['2026-03-02', '2026-03-22'],
  );
  assert.doesNotMatch(JSON.stringify(rows), /Private/);
});

test('read-only document links display files without offering upload or approval', () => {
  const documents = [exam('last', '2025-03-07'), paper('flag', { state: 'Matched', identityReviewRequired: true })];
  const rows = buildRanchPriorities({ ...base, documents, canUpload: false, canReview: false });
  assert.deepEqual(
    rows.map((r) => [r.actionLabel, r.href]),
    [
      ['View file', '/documents?stage=Review&document=flag'],
      ['View files', '/documents?stage=Library&from=profile&horse=mare%261'],
    ],
  );
});

test('a source-only conflict on a legacy ready file opens the scoped library, not an empty review queue', () => {
  const documents = [paper('ready', { type: 'Registration', extractedTextPreview: 'Registration Number: 6777333' })];
  const rows = buildRanchPriorities({ ...base, documents });
  assert.equal(rows[0]?.href, '/documents?stage=Library&from=profile&horse=mare%261');
  assert.equal(rows[0]?.kind, 'identity');
});

test('planned care opens the exact appointment, with a same-day farrier suggestion only for a matching barn and provider', () => {
  const plan = {
    id: 'shoe/1',
    date: base.today,
    status: 'Farrier',
    completionState: 'planned',
    category: 'Medical',
    title: 'Private details',
    summary: 'Private notes',
  };
  const mare = {
    ...horse,
    location: { ranch: 'Double Creek', barn: 'East' },
    assignments: { farrier: 'Private provider' },
    medicalTimeline: [
      plan,
      { ...plan, id: 'late', date: '2026-03-23' },
      { ...plan, id: 'invalid', date: '2026-02-30' },
    ],
  } as unknown as HorseRecord;
  const second = { ...mare, id: 'b', name: 'Bay' };
  const rows = (horses: HorseRecord[]) => buildRanchPriorities({ ...base, horses });
  const linked = rows([mare, second]);
  assert.equal(linked.length, 2);
  assert.equal(linked[1]?.href, '/medical?horse=mare%261&event=shoe%2F1');
  assert.match(linked[1]!.detail, /2 horses/);
  assert.doesNotMatch(JSON.stringify(linked), /Private/);
  assert.deepEqual(rows([second, mare]), linked);
  for (const other of [
    { ...second, location: { ...second.location, barn: 'West' } },
    { ...second, assignments: { ...second.assignments, farrier: 'Other' } },
    { ...second, archive: { id: 'gone', archivedAt: base.today } },
  ])
    assert.doesNotMatch(JSON.stringify(rows([mare, other])), /2 horses/);
  assert.deepEqual(
    rows([{ ...mare, medicalTimeline: [{ ...mare.medicalTimeline[0], completionState: 'completed' }] }]),
    [],
  );
});

test('the daily list follows explicit dates, excludes hidden sales, and never treats an appointment as a confirmed visit', () => {
  const planned = { id: 'p', date: '2026-03-07', category: 'Medical', status: 'Vet visit', completionState: 'planned' };
  const future = { ...planned, id: 'f', date: '2026-03-22' };
  const mare = {
    ...horse,
    medicalTimeline: [future, planned],
    breedingTimeline: [
      {
        id: 'bb/1',
        date: '2026-03-05',
        category: 'Breeding',
        details: { recordType: 'pregnancy-check', dueDate: '2026-03-15' },
      },
    ],
  } as unknown as HorseRecord;
  const input = {
    ...base,
    horses: [mare],
    canSell: false,
    salesLeads: [{ id: 'b', horseId: horse.id, stage: 'Offer', nextFollowUp: base.today } as SalesLead],
  };
  const rows = buildRanchPriorities(input);
  assert.deepEqual(
    rows.map((r) => r.href),
    ['/medical?horse=mare%261&event=p', '/breeding?horse=mare%261&event=bb%2F1', '/medical?horse=mare%261&event=f'],
  );
  assert.match(rows[0]!.detail, /unconfirmed/i);
  assert.equal(rows[0]?.urgency, 'urgent');
  assert.equal(rows[1]?.urgency, 'soon');
  assert.equal(buildRanchPriorities({ ...input, canSell: true }).filter((r) => r.kind === 'buyer').length, 1);
});
