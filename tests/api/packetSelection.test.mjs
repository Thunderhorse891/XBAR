import assert from 'node:assert/strict';
import test from 'node:test';

import { buyerFacingOmission, packetOmissionSection, selectPacketDocuments } from '../../api/_lib/packet-selection.js';

/*
 * A sale packet that silently lacks a document is the failure this file exists
 * to catch. The seller ticks the Coggins, the wizard says the packet is ready,
 * and the buyer is the one who finds out it is not in there.
 *
 * So the invariant these tests hold is an accounting one, not a filtering one:
 * every requested id must come back either in `packetDocs` or named in
 * `unavailable`. Never neither.
 */

const doc = (id, title, storagePath = `docs/${id}.pdf`) => ({
  document_id: id,
  document_type: 'Registration',
  title,
  storage_path: storagePath,
  state: 'Ready',
});

test('unreviewed documents never consume an attachment slot and every omission is named', () => {
  const documents = [
    { ...doc('pending', 'Pending document'), state: 'Needs Review' },
    { ...doc('conflict', 'Identity conflict'), payload: { identityReviewRequired: true } },
    doc('ready', 'Reviewed registration'),
  ];
  for (const requested of [[], ['pending', 'conflict', 'ready']]) {
    const result = selectPacketDocuments(documents, requested, 1);
    assert.deepEqual(
      result.packetDocs.map((entry) => entry.document_id),
      ['ready'],
    );
    assert.deepEqual(result.unavailable, [
      'Pending document (source review required)',
      'Identity conflict (source review required)',
    ]);
    assertNothingVanishes(documents, requested, result);
  }
});

/** The invariant itself, asserted the same way for every case below. */
function assertNothingVanishes(documents, requestedIds, result) {
  const ids = requestedIds.length ? requestedIds : documents.map((entry) => entry.document_id);
  const included = new Set(result.packetDocs.map((entry) => entry.document_id));
  const titleById = new Map(documents.map((entry) => [entry.document_id, entry.title]));
  for (const id of ids) {
    if (included.has(id)) continue;
    const named = result.unavailable.some((line) => line.includes(titleById.get(id) ?? id));
    assert.ok(named, `${id} is in neither the packet nor the omissions list`);
  }
}

test('a device-only document is named, not silently dropped', () => {
  // The bug: `documents.filter((d) => d.storage_path)` ran before anything
  // counted the selection, so a document whose cloud upload had fallen back to
  // the on-device vault disappeared without a word.
  const documents = [doc('d1', 'Coggins', null), doc('d2', 'Registration')];
  const result = selectPacketDocuments(documents, ['d1', 'd2'], 20);

  assert.deepEqual(
    result.packetDocs.map((entry) => entry.document_id),
    ['d2'],
  );
  assert.deepEqual(result.unavailable, ["Coggins (stored on the seller's device, not in the cloud)"]);
  assertNothingVanishes(documents, ['d1', 'd2'], result);
});

test('a selection that is no longer on the horse is reported', () => {
  // Detached or deleted between the wizard loading and generate being pressed.
  const documents = [doc('d1', 'Coggins')];
  const result = selectPacketDocuments(documents, ['d1', 'gone'], 20);

  assert.deepEqual(
    result.packetDocs.map((entry) => entry.document_id),
    ['d1'],
  );
  assert.deepEqual(result.unavailable, ['gone (no longer attached to this horse)']);
});

test('documents past the attachment cap are named rather than truncated away', () => {
  const documents = Array.from({ length: 4 }, (unused, index) => doc(`d${index}`, `Doc ${index}`));
  const requested = documents.map((entry) => entry.document_id);
  const result = selectPacketDocuments(documents, requested, 2);

  assert.deepEqual(
    result.packetDocs.map((entry) => entry.document_id),
    ['d0', 'd1'],
  );
  assert.deepEqual(result.unavailable, [
    'Doc 2 (over the 2-document packet limit)',
    'Doc 3 (over the 2-document packet limit)',
  ]);
  assertNothingVanishes(documents, requested, result);
});

test('an empty selection means every document on the horse, and still accounts for each', () => {
  const documents = [doc('d1', 'Coggins'), doc('d2', 'Registration', null)];
  const result = selectPacketDocuments(documents, [], 20);

  assert.deepEqual(
    result.packetDocs.map((entry) => entry.document_id),
    ['d1'],
  );
  assert.deepEqual(result.unavailable, ["Registration (stored on the seller's device, not in the cloud)"]);
  assertNothingVanishes(documents, [], result);
});

test('the ordinary case reports nothing missing', () => {
  // The over-rejection direction. A packet that warns about files it did
  // include teaches the seller to ignore the warning.
  const documents = [doc('d1', 'Coggins'), doc('d2', 'Registration')];
  const result = selectPacketDocuments(documents, ['d1', 'd2'], 20);

  assert.deepEqual(
    result.packetDocs.map((entry) => entry.document_id),
    ['d1', 'd2'],
  );
  assert.deepEqual(result.unavailable, []);
});

test('the packet keeps the horse order, not the order the seller ticked boxes in', () => {
  const documents = [doc('d1', 'Coggins'), doc('d2', 'Registration'), doc('d3', 'Vet report')];
  const result = selectPacketDocuments(documents, ['d3', 'd1'], 20);

  assert.deepEqual(
    result.packetDocs.map((entry) => entry.document_id),
    ['d1', 'd3'],
  );
});

test('what the packet leaves out reaches the buyer, not just the seller', async () => {
  /*
   * Recording an omission in the API response told the SELLER. The buyer reads
   * the PDF, and the PDF listed what was included and stopped — so a packet
   * missing a Coggins looked exactly like one that never needed one. Same
   * silent omission, one layer further out, and the buyer is the party who
   * cannot go and ask the database what happened.
   */
  const documents = [doc('d1', 'Coggins', null), doc('d2', 'Registration')];
  const { unavailable } = selectPacketDocuments(documents, ['d1', 'd2'], 20);
  const section = packetOmissionSection(unavailable);

  assert.ok(section, 'an omission must produce a cover section');
  assert.match(section.heading, /Not Included/i);
  assert.ok(
    section.lines.some((line) => line.includes('Coggins')),
    'the buyer must be told which document is missing, by name',
  );
  assert.ok(
    section.lines.some((line) => /ask the seller/i.test(line)),
    'and what to do about it',
  );

  // Singular and plural read correctly — this is a document a buyer reads.
  assert.ok(section.lines.at(-1).includes('this file'), 'one omission is "this file"');
  const many = packetOmissionSection(['A (reason)', 'B (reason)']);
  assert.ok(many.lines.at(-1).includes('these files'), 'two omissions are "these files"');

  // The over-rejection direction: a complete packet must not carry a notice
  // about files it did include.
  assert.equal(packetOmissionSection([]), null, 'a complete packet gets no notice at all');

  // And the section is actually wired into the cover, after the included list.
  const { readFile } = await import('node:fs/promises');
  const handler = await readFile(new URL('../../api/sale-packets.js', import.meta.url), 'utf8');
  assert.match(handler, /const omissionSection = packetOmissionSection\(unavailable\);/);
  assert.match(handler, /\.\.\.\(omissionSection \? \[omissionSection\] : \[\]\),/);

  // Built after the download loop, or a file that failed to come out of
  // storage would be named to the seller and hidden from the buyer.
  const loopAt = handler.indexOf('unavailable.push(`${doc.title} (${SELLER_FILE_UNREADABLE})`)');
  const builtAt = handler.indexOf('const omissionSection = packetOmissionSection(unavailable);');
  assert.ok(loopAt > -1 && builtAt > loopAt, 'the section must be built after every omission is known');
});

test('a document that failed to download is described as absent everywhere', async () => {
  /*
   * The appendix made this contradiction visible rather than causing it: a
   * download failure was recorded in `unavailable` while the document stayed in
   * `packetDocs`, so the same PDF page listed it under "Included Documents" and
   * again under what is missing. The database row and the API response claimed
   * it too — and worst of the four, so did the SEAL, which is the one mechanism
   * in the product whose entire job is to be trustworthy. A buyer verifying it
   * would have been assured the packet contains a Coggins that is not in it.
   *
   * Asserted from source: the loop is a live Supabase storage call, so the
   * alternative is a bucket. What is checkable here is that nothing describing
   * the packet is built from the pre-download selection.
   */
  const { readFile } = await import('node:fs/promises');
  const handler = await readFile(new URL('../../api/sale-packets.js', import.meta.url), 'utf8');
  const code = handler.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

  // Only the download loop may read the selection.
  const readsSelection = code.match(/packetDocs/g) ?? [];
  assert.equal(
    readsSelection.length,
    2,
    `packetDocs must appear only where it is created and where it is iterated, found ${readsSelection.length}`,
  );
  assert.match(code, /for \(const doc of packetDocs\)/, 'the download loop is the one reader');

  // Everything that describes the packet reads what survived the download.
  for (const [field, why] of [
    ['documents: includedDocs,', 'the seal must cover only what is in the packet'],
    ['includedDocs.map((doc, index)', 'the cover list must name only what is in it'],
    ['document_ids: includedDocs.map', 'the stored row must record only what is in it'],
    ['includedDocumentIds: includedDocs.map', 'the API response must report only what is in it'],
    ['documents: includedDocs.length,', 'the audit count must count only what is in it'],
  ]) {
    assert.ok(code.includes(field), `${field} — ${why}`);
  }

  // And a failed download is still named to the buyer, so the two sets partition
  // the selection rather than both dropping it -- with a fix the seller can act
  // on, and never a raw storage error.
  assert.match(
    code,
    /if \(error \|\| !data\) \{[\s\S]*?unavailable\.push\(`\$\{doc\.title\} \(\$\{SELLER_FILE_UNREADABLE\}\)`\);\s*continue;/,
  );
  assert.ok(!/unavailable\.push\([^)]*error\?\.message/.test(code), 'a storage error message reaches the buyer cover');
});

test('the seller is told how to fix a missing file; the buyer cover does not describe storage checks', async () => {
  const { SELLER_FILE_REFUSED, SELLER_FILE_UNREADABLE, BUYER_FILE_UNAVAILABLE } =
    await import('../../api/_lib/document-storage.js');
  const seller = [
    `Coggins (${SELLER_FILE_REFUSED})`,
    `Health Certificate (${SELLER_FILE_UNREADABLE})`,
    'Registration (no stored file -- upload it to include it)',
  ];
  // The seller's list keeps the reason and the fix.
  assert.match(seller[0], /re-upload it/);
  const section = packetOmissionSection(seller);
  const cover = section.lines.join('\n');
  assert.ok(!cover.includes(SELLER_FILE_REFUSED), 'the cover describes an internal storage check');
  assert.ok(!cover.includes(SELLER_FILE_UNREADABLE), 'the cover describes an internal storage error');
  assert.match(cover, new RegExp(`1\\. Coggins \\(${BUYER_FILE_UNAVAILABLE}\\)`));
  assert.match(cover, new RegExp(`2\\. Health Certificate \\(${BUYER_FILE_UNAVAILABLE}\\)`));
  // Every other reason reads the same to both.
  assert.match(cover, /3\. Registration \(no stored file -- upload it to include it\)/);
  // A title that merely mentions the words is left alone.
  assert.equal(buyerFacingOmission('Notes on storage'), 'Notes on storage');
});

test('seller-only and unclassified records never reach PDF attachments or the buyer omission list', () => {
  const documents = [
    { ...doc('public', 'Horse papers'), document_type: 'Registration' },
    { ...doc('private', 'Confidential price'), document_type: 'Breeding Contract' },
    { ...doc('missing', 'Tax receipt'), document_type: undefined },
    { ...doc('future', 'Internal agreement'), document_type: 'Future private type' },
    { ...doc('changed', 'Draft invoice'), document_type: 'Registration', payload: { type: 'Breeding Contract' } },
  ];
  for (const ids of [[], documents.map((item) => item.document_id)]) {
    const { packetDocs, unavailable } = selectPacketDocuments(documents, ids, 20);
    assert.deepEqual(
      packetDocs.map((item) => item.document_id),
      ['public'],
    );
    assert.doesNotMatch(
      JSON.stringify(packetOmissionSection(unavailable)),
      /Confidential|Tax receipt|Internal|Draft invoice/,
    );
    if (ids.length) assert.equal(unavailable.length, 4);
  }
});
