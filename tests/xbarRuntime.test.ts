import assert from 'node:assert/strict';
import test from 'node:test';
import { nowStamp, extractDocumentEntities } from '../src/lib/xbarRuntime.js';
import { compareTimestampDesc, formatDateLabel, formatDateTimeLabel } from '../src/lib/format.js';

test('OCR uses a labeled printed examination date, never a filename or unrelated date', () => {
  const extract = (text: string) =>
    extractDocumentEntities({
      fileName: 'coggins-2020-01-01.pdf',
      previewText: text,
      inferredType: 'Coggins',
    });
  const result = extract('Horse: SPIRIT\nIssued: 2025-01-01\nTest Date: 10/01/2026');
  assert.equal(result.examDate, '2026-10-01');
  assert.equal(result.foaledOn, undefined);
  assert.equal(extract('Horse: SPIRIT\nIssued: 2026-10-01').examDate, undefined);
  assert.equal(extract('Test Date: 2026-02-30').examDate, undefined);
  assert.equal(extract('Test Date: 2026-10-01\nTest Date: 2026-10-02').examDate, undefined);
  assert.equal(extract('Test Date: October 1, 2026\nTest Date: 2026-10-01').examDate, '2026-10-01');
});

// nowStamp feeds invitedAt, joinedAt, receivedAt, uploadedAt, offerUpdatedAt
// and the other audit stamps. They are synced across workspace members and
// sorted lexicographically, so they are absolute UTC ISO instants — not local
// wall clocks, which cannot be compared across time zones. Display readers
// parse the instant and format it in the viewer's local time.

test('nowStamp is an absolute UTC ISO instant', () => {
  assert.match(nowStamp(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('nowStamp is within a minute of now and sorts lexicographically', () => {
  const stamp = nowStamp();
  const parsed = new Date(stamp);
  assert.ok(!Number.isNaN(parsed.getTime()), 'must parse as an instant');
  assert.ok(Math.abs(parsed.getTime() - Date.now()) < 60_000, 'must be within a minute of now');
  const earlier = new Date(Date.now() - 3_600_000).toISOString();
  assert.ok(earlier < stamp, 'lexicographic order must match chronological order (offerUpdatedAt sorts this way)');
});

test('nowStamp round-trips through the display formatters as viewer-local time', () => {
  const stamp = nowStamp();
  assert.notEqual(formatDateTimeLabel(stamp), 'Not available');
  assert.notEqual(formatDateLabel(stamp), 'Not scheduled');
  // The UTC instant must display as the viewer's own wall clock, not as UTC.
  const expected = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date());
  assert.equal(formatDateTimeLabel(stamp), expected);
});

/*
 * The nowStamp() format transition: new writes are absolute ISO UTC instants,
 * but records written before the transition — or synced from a stale PWA tab
 * that still writes the old form — are local `YYYY-MM-DD HH:mm` wall-clock
 * with no recorded offset. Raw lexicographic order mis-sorts a later legacy
 * value behind an earlier ISO one (`'2026-09-24 20:00'` <
 * `'2026-09-24T19:40:00.000Z'` as strings, later as instants), which is
 * exactly the offerUpdatedAt ordering profitIntelligence.ts depends on. The
 * comparator interprets the legacy form AS UTC: deterministic and identical
 * on every client, where a viewer-local parse made Chicago and Los Angeles
 * order the same synced data differently. These assertions hold under any
 * TZ because they pin the UTC interpretation, not the viewer's clock.
 */
test('compareTimestampDesc interprets legacy wall-clock as UTC', () => {
  // Legacy 20:00 interpreted as UTC is EARLIER than ISO 21:00Z the same day.
  // A viewer-local parse west of UTC would order them the other way — which
  // is the cross-client disagreement this pins down.
  const legacy = '2026-09-24 20:00';
  const iso = '2026-09-24T21:00:00.000Z';
  const sorted = [legacy, iso].sort(compareTimestampDesc);
  assert.deepEqual(sorted, [iso, legacy], 'legacy wall-clock orders as its UTC instant');
});

test('compareTimestampDesc orders a later legacy stamp ahead of an earlier ISO one', () => {
  // The original lexicographic bug: '2026-09-24 20:00' < '2026-09-24T19:40'
  // as strings, but the legacy instant is later.
  const legacyLater = '2026-09-24 20:00';
  const isoEarlier = '2026-09-24T19:40:00.000Z';
  assert.ok(legacyLater < isoEarlier, 'the fixture must actually invert under lexicographic order');
  const leads = [{ offerUpdatedAt: isoEarlier }, { offerUpdatedAt: legacyLater }];
  const sorted = [...leads].sort((left, right) => compareTimestampDesc(left.offerUpdatedAt, right.offerUpdatedAt));
  assert.equal(sorted[0].offerUpdatedAt, legacyLater, 'the later instant sorts first regardless of format');
});

test('compareTimestampDesc keeps same-format order and sorts blanks last', () => {
  const a = '2026-09-24T19:40:00.000Z';
  const b = '2026-09-24T20:00:00.000Z';
  assert.ok(compareTimestampDesc(b, a) < 0, 'later instant first');
  assert.ok(compareTimestampDesc(a, b) > 0, 'earlier instant last');
  assert.ok(compareTimestampDesc(a, '') < 0, 'a real stamp beats a blank');
  assert.ok(compareTimestampDesc('', a) > 0, 'a blank sorts last');
  assert.equal(compareTimestampDesc(a, a), 0, 'equal stamps tie');
});

test('clinical dates keep labeled events distinct, including alternate form labels', () => {
  const read = (previewText: string, inferredType: 'Coggins' | 'Vet Record' = 'Coggins') =>
    extractDocumentEntities({ fileName: 'scan.pdf', previewText, inferredType });
  const parsed = read('Coggins\nDate collected: 12/15/2026\nDate tested: 12/17/2026\nDate issued: 12/18/2026');
  assert.equal(parsed.collectionDate, '2026-12-15');
  assert.equal(parsed.testDate, '2026-12-17');
  assert.equal(parsed.issueDate, '2026-12-18');
  assert.equal(read('Coggins\nSample collected on: 12/15/2026').collectionDate, '2026-12-15');
  assert.equal(
    read('Certificate of Veterinary Inspection\nRabies vaccination expires 12/15/2027', 'Vet Record').expirationDate,
    undefined,
  );
  assert.equal(
    read('Certificate of Veterinary Inspection\nCVI valid through 12/15/2027', 'Vet Record').expirationDate,
    '2027-12-15',
  );
});
