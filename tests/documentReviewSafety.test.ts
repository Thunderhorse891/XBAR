import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDocumentRecord } from '../src/lib/xbarRuntime.js';
import type { HorseRecord } from '../src/types/xbar.js';
const horse = {
  id: 'horse-a',
  name: 'DESERT DAISY',
  barnName: '',
  registrationNumber: '7001111',
  aqhaNumber: '',
  registry: 'AQHA',
} as HorseRecord;
const paper =
  'CERTIFICATE OF REGISTRATION\nRegistered Name: DESERT DAISY\nRegistration Number: 7001111\nOwner: Taylor Ranch\nSex: Mare Color: Bay';
test('renaming the same bytes does not evade the existing-document duplicate alert', async () => {
  const first = await buildDocumentRecord({
    file: new File([paper], 'registration.txt', { type: 'text/plain' }),
    uploadedBy: 'Tester',
    source: 'Bulk Intake',
    selectedHorse: horse,
    horses: [horse],
    existingDocuments: [],
  });
  const copy = await buildDocumentRecord({
    file: new File([paper], 'another-scan.txt', { type: 'text/plain' }),
    uploadedBy: 'Tester',
    source: 'Bulk Intake',
    selectedHorse: horse,
    horses: [horse],
    existingDocuments: [first],
  });
  assert.equal(copy.duplicateRisk, 'Possible Duplicate');
  assert.equal(copy.state, 'Needs Review');
});

import { flagDocumentDuplicates, fingerprintDocument } from '../src/lib/documentDuplicates.js';
import {
  assessOwnershipDocument,
  documentWithFreshSource,
  inspectDocumentHorseIdentity,
  ownershipReviewBlockers,
  ownershipDocumentReviewKey,
} from '../src/lib/ownershipDocumentReview.js';
import { computeOwnershipConfidence } from '../src/store/xbarStoreLogic.js';
import type { DocumentRecord, OwnershipRecord, OwnershipProofRequirement } from '../src/types/xbar.js';
function document(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: 'doc-original',
    title: 'Registration',
    type: 'Registration',
    horseId: horse.id,
    uploadedBy: 'Tester',
    uploadedAt: '2026-10-01',
    source: 'Bulk Intake',
    state: 'Ready',
    confidence: 0.91,
    summary: 'Synthetic source',
    duplicateRisk: 'Low',
    extractedTextPreview: paper,
    entities: { horseName: horse.name, registrationNumber: horse.registrationNumber },
    localFileKey: 'local-original',
    ...overrides,
  };
}
test('legacy documents without OCR text stay unreadable instead of crashing source review', () => {
  for (const preview of [undefined, null]) {
    const legacy = document({ extractedTextPreview: preview as unknown as string });
    if (preview === undefined) delete (legacy as Partial<DocumentRecord>).extractedTextPreview;
    const restored = legacy;
    const before = JSON.stringify(restored);
    const identity = inspectDocumentHorseIdentity(restored, horse);
    assert.match(identity.missingIdentityReason ?? '', /No horse identity/);
    assert.equal(identity.conflictReason, undefined);
    assert.deepEqual(identity.sourceChips, []);
    assert.equal(identity.sourceEntities.horseName, undefined);
    assert.equal(identity.sourceEntities.registrationNumber, undefined);
    const fresh = documentWithFreshSource(restored);
    assert.equal(fresh.entities.horseName, undefined, 'Cached horse identity is not source evidence');
    assert.equal(assessOwnershipDocument(restored, horse, 'registration_certificate').status, 'unreadable');
    assert.equal(assessOwnershipDocument(fresh, horse, 'registration_certificate').ok, false);
    assert.equal(JSON.stringify(restored), before, 'Reading legacy source must not rewrite stored history');
  }
});
test('batch duplicate detection flags renamed bytes within batch but retains every file', async () => {
  const contentSha256 = await fingerprintDocument(new Blob([paper]));
  const result = flagDocumentDuplicates(
    [document({ contentSha256 }), document({ id: 'copy', title: 'Renamed', contentSha256 })],
    [],
  );
  assert.equal(result.length, 2);
  assert.equal(result[0].duplicateRisk, 'Low');
  assert.equal(result[1].duplicateRisk, 'Possible Duplicate');
  assert.equal(result[1].duplicateOfId, 'doc-original');
  assert.equal(result[1].state, 'Needs Review');
});
test('same filename different bytes is tentative; changed dated text and name is not a duplicate', async () => {
  const first = document({ contentSha256: await fingerprintDocument(new Blob(['first'])) });
  const second = document({
    id: 'second',
    contentSha256: await fingerprintDocument(new Blob(['second'])),
    extractedTextPreview: 'A revised agreement',
  });
  const flagged = flagDocumentDuplicates([second], [first])[0];
  assert.match(flagged.duplicateReason ?? '', /Same filename; contents may differ/);
  assert.equal(flagDocumentDuplicates([{ ...second, title: 'Revised agreement' }], [first])[0].duplicateRisk, 'Low');
});
test('semantic duplicate warning needs substantial matching text, not merely same horse/type', () => {
  const first = document();
  assert.match(
    flagDocumentDuplicates([document({ id: 'copy', title: 'Rescan' })], [first])[0].duplicateReason ?? '',
    /Matching extracted text/,
  );
  const next = document({ id: 'different', title: 'Renewal', extractedTextPreview: `${paper}\nIssued: 2026-10-02` });
  assert.equal(flagDocumentDuplicates([next], [first])[0].duplicateRisk, 'Low');
});
test('ownership support checks contents, not the upload filename or selected horse alone', () => {
  const rows: Array<[Partial<DocumentRecord>, string]> = [
    [{ type: 'Vet Record' }, 'wrong_type'],
    [{ extractedTextPreview: 'This is a grocery receipt that someone renamed registration.pdf' }, 'wrong_type'],
    [{ state: 'Archived' }, 'missing'],
    [{ localFileKey: undefined }, 'missing'],
    [{ extractedTextPreview: '' }, 'unreadable'],
    [
      { entities: {}, extractedTextPreview: 'CERTIFICATE OF REGISTRATION. Horse identity is not readable.' },
      'missing_identity',
    ],
    [
      { extractedTextPreview: 'VACCINATION RECORD\nRegistered Name: DESERT DAISY\nRegistration Number: 7001111' },
      'wrong_type',
    ],
    [
      { extractedTextPreview: 'CERTIFICATE OF REGISTRATION\nRegistered Name: RED MOON\nRegistration Number: 1234567' },
      'identity_mismatch',
    ],
    [{ horseId: 'horse-b' }, 'identity_mismatch'],
    [
      {
        extractedTextPreview: `CERTIFICATE OF REGISTRATION\nRegistered Name: ${horse.name}\nRegistration Number: 9999999`,
      },
      'identity_mismatch',
    ],
    [
      { identityReviewRequired: false, extractedTextPreview: `${paper}\nRegistered Name: OTHER HORSE` },
      'identity_mismatch',
    ],
    [{ state: 'Matched' }, 'review_needed'],
    [{ processingNote: 'Only 3 of 10 pages were read.' }, 'review_needed'],
    [{ duplicateRisk: 'Possible Duplicate' }, 'review_needed'],
  ];
  for (const [patch, status] of rows) {
    const result = assessOwnershipDocument(document(patch), horse, 'registration_certificate');
    assert.equal(result.ok, false, JSON.stringify(patch));
    assert.equal(result.status, status, JSON.stringify(patch));
  }
  assert.equal(assessOwnershipDocument(document(), horse, 'registration_certificate').ok, true);
  assert.equal(assessOwnershipDocument(document(), horse, 'bill_of_sale').ok, false);
});
test('upload/link/OCR and legacy verified flag cannot create a human review attestation', () => {
  const linked: OwnershipProofRequirement = {
    id: 'proof',
    kind: 'registration_certificate',
    label: 'Registration',
    status: 'linked',
    documentId: 'doc-original',
  };
  assert.equal(computeOwnershipConfidence([linked]), 0);
  assert.equal(computeOwnershipConfidence([{ ...linked, status: 'verified' }]), 0);
  const reviewed = {
    ...linked,
    status: 'verified' as const,
    verifiedBy: 'Tester',
    verifiedAt: '2026-10-02',
    reviewAttestedAt: '2026-10-02',
    reviewedSourceKey: ownershipDocumentReviewKey(document()),
  };
  assert.equal(computeOwnershipConfidence([reviewed]), 100);
  const record = { proofRequirements: [reviewed] } as OwnershipRecord;
  assert.deepEqual(ownershipReviewBlockers(record, horse, [document()]), []);
  assert.match(
    ownershipReviewBlockers(record, horse, [document({ extractedTextPreview: `${paper}\nRevised source` })])[0],
    /Human source review/,
  );
  assert.match(ownershipReviewBlockers(record, horse, [document({ state: 'Archived' })])[0], /missing or archived/);
});

test('camera filenames derive ownership type from explicit readable source headings', async () => {
  for (const [heading, type, kind] of [
    ['BILL OF SALE', 'Bill of Sale', 'bill_of_sale'],
    ['TRANSFER OF OWNERSHIP', 'Transfer Packet', 'transfer_form'],
  ] as const) {
    const source = `${heading}\nRegistered Name: DESERT DAISY\nRegistration Number: 7001111\nBuyer: Taylor Ranch\nSeller: Sample Seller\nSignature: signed`;
    const record = await buildDocumentRecord({
      file: new File([source], 'IMG_1234.txt', { type: 'text/plain' }),
      selectedHorse: horse,
      horses: [horse],
      existingDocuments: [],
      uploadedBy: 'Tester',
      source: 'Bulk Intake',
    });
    assert.equal(record.type, type);
    assert.equal(
      assessOwnershipDocument({ ...record, state: 'Ready', localFileKey: 'fixture-file' }, horse, kind).ok,
      true,
    );
  }
});

test('registration-only identity uses canonical registry prefix normalization', () => {
  const source = document({
    entities: { registrationNumber: '7001111', registry: 'AQHA' },
    extractedTextPreview: 'CERTIFICATE OF REGISTRATION\nRegistration Number: AQHA 7001111\nOwner: Taylor Ranch',
  });
  assert.equal(
    assessOwnershipDocument(source, { ...horse, registrationNumber: 'AQHA7001111' }, 'registration_certificate').ok,
    true,
  );
});

test('references to other papers inside an agreement do not create a mixed-document warning', async () => {
  const source =
    'BILL OF SALE\nRegistered Name: DESERT DAISY\nRegistration Number: 7001111\nSeller agrees to deliver the registration certificate to Buyer.';
  const record = await buildDocumentRecord({
    file: new File([source], 'IMG_1234.txt', { type: 'text/plain' }),
    selectedHorse: horse,
    horses: [horse],
    existingDocuments: [],
    uploadedBy: 'Tester',
    source: 'Bulk Intake',
  });
  assert.equal(record.type, 'Bill of Sale');
  assert.equal(record.processingNote, '');
  assert.equal(
    assessOwnershipDocument({ ...record, state: 'Ready', localFileKey: 'fixture' }, horse, 'bill_of_sale').ok,
    true,
  );
});

test('flattened text-layer PDFs retain their leading document heading', async () => {
  const { inferDocumentType } = await import('../src/lib/xbarRuntime.js');
  const flattened = `BILL OF SALE Registered Name: DESERT DAISY Registration Number: 7001111 Buyer: Taylor Ranch Seller: Sample Seller ${'Terms and conditions follow. '.repeat(15)}`;
  assert.equal(inferDocumentType('IMG_1234.pdf', flattened).type, 'Bill of Sale');
});

test('a reference to a registration certificate cannot turn a health paper into ownership support', async () => {
  const source =
    'HEALTH CERTIFICATE\nRegistered Name: DESERT DAISY\nRegistration Number: 7001111\nVaccinations administered today.\nInstructions: Bring your registration certificate for transport.';
  const record = await buildDocumentRecord({
    file: new File([source], 'registration.txt', { type: 'text/plain' }),
    selectedHorse: horse,
    horses: [horse],
    existingDocuments: [],
    uploadedBy: 'Tester',
    source: 'Bulk Intake',
  });
  assert.equal(record.type, 'Vet Record');
  assert.equal(
    assessOwnershipDocument({ ...record, state: 'Ready', localFileKey: 'fixture' }, horse, 'registration_certificate')
      .ok,
    false,
  );
  assert.equal(
    assessOwnershipDocument(
      { ...record, type: 'Registration', state: 'Ready', localFileKey: 'fixture' },
      horse,
      'registration_certificate',
    ).ok,
    false,
    'Legacy filename-derived types also fail closed',
  );
});

test('ownership source rejects contradictory pedigree and microchip, preserving equivalent parent IDs', () => {
  const identifiedHorse = {
    ...horse,
    bloodline: { sire: 'RIGHT PARENT (AQHA 1234567)', dam: 'HOLLYWOOD GOLD', family: '' },
    microchipId: '900123456789012',
  };
  for (const fact of [
    'Sire: WRONG PARENT',
    'Sire: RIGHT PARENT 7654321',
    'Dam: ANOTHER MARE',
    'Microchip: 900123456789099',
  ]) {
    const result = assessOwnershipDocument(
      document({ extractedTextPreview: `${paper}\n${fact}` }),
      identifiedHorse,
      'registration_certificate',
    );
    assert.equal(result.ok, false, fact);
    assert.equal(result.status, 'identity_mismatch', fact);
  }
  assert.equal(
    assessOwnershipDocument(
      document({
        extractedTextPreview: `${paper}\nSire: RIGHT PARENT 1234567\nDam: HOLLYWOOD GOLD\nMicrochip: 900123456789012`,
      }),
      identifiedHorse,
      'registration_certificate',
    ).ok,
    true,
  );
  assert.equal(
    assessOwnershipDocument(
      document({ extractedTextPreview: `${paper}\nSire: WRONG PARENT`.replace('Registration Number: 7001111\n', '') }),
      identifiedHorse,
      'registration_certificate',
    ).ok,
    false,
    'A same-name match cannot override a conflicting parent',
  );
});

test('a signature field inside a flattened ownership agreement remains eligible for human review', () => {
  const source =
    'BILL OF SALE Registered Name: DESERT DAISY Registration Number: 7001111 Buyer: Taylor Ranch Seller: Original Ranch Signature: signed';
  assert.equal(
    assessOwnershipDocument(document({ type: 'Bill of Sale', extractedTextPreview: source }), horse, 'signature_page')
      .ok,
    true,
  );
  assert.equal(
    assessOwnershipDocument(
      document({ type: 'Bill of Sale', extractedTextPreview: source.replace('BILL OF SALE', 'GROCERY RECEIPT') }),
      horse,
      'signature_page',
    ).ok,
    false,
  );
});

test('legacy filename-derived types cannot override contradictory source purposes', () => {
  const legacy = document({
    extractedTextPreview:
      'HEALTH CERTIFICATE\nRegistered Name: DESERT DAISY\nRegistration Number: 7001111\nRegistration certificate inspected: yes\nVaccinations administered today.',
  });
  const result = assessOwnershipDocument(legacy, horse, 'registration_certificate');
  assert.equal(result.ok, false);
  assert.equal(result.status, 'wrong_type');
});

test('microchip prose and empty-value placeholders are not conflicting identifiers', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const note of [
    'Microchip: UNKNOWN',
    'Microchip scanned',
    'Microchip: pending',
    'Microchip: not recorded',
    'Microchip number: unavailable',
    'Microchip ID: N/A',
    'Microchip: none',
    'Microchip scan completed',
  ]) {
    const source = document({ extractedTextPreview: `${paper}\n${note}` });
    assert.equal(inspectDocumentHorseIdentity(source, target).conflictReason, undefined, note);
    assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').ok, true, note);
  }
});

test('complete numeric and legacy hexadecimal microchips retain matching and conflict checks', () => {
  for (const [stored, matching, different] of [
    ['900123456789012', 'Microchip: 900123456789012', 'Microchip: 900123456789099'],
    ['900123456789012', 'Microchip Number: 900-123-456-789-012', 'Microchip No. 900-123-456-789-099'],
    ['123456789', 'Microchip ID # 123456789', 'Microchip ID # 987654321'],
    ['123456789', 'Microchip: AVID*123*456*789', 'Microchip: AVID*987*654*321'],
    ['123456789', 'Microchip: 123*456*789', 'Microchip: 987*654*321'],
    ['900123456789012', 'Microchip: 900.123456789012', 'Microchip: 900.123456789099'],
    ['900123456789012', 'Microchip: 900123456 789012', 'Microchip: 900123456 789099'],
    ['900123456789012', 'Microchip: 900123456\n789012', 'Microchip: 900123456\n789099'],
    ['900123456789012', 'Microchip: 900 123 456 789 012', 'Microchip: 900 123 456 789 099'],
    ['0A01183726', 'Microchip: 0A 0118 3726', 'Microchip: 0A 0118 3727'],
    ['A123456789', 'Microchip: A123456789', 'Microchip: A987654321'],
    ['0A01183726', 'Microchip: 0a01183726', 'Microchip: 0A01183727'],
    ['ABCDEFABCD', 'Microchip: abcdefabcd', 'Microchip: ABCDEFABCE'],
    ['0900123456789012', 'Microchip: 0900123456789012', 'Microchip: 0900123456789099'],
    ['900123456789012', 'Microchip: 0900123456789012', 'Microchip: 0900123456789099'],
  ]) {
    const target = { ...horse, microchipId: stored };
    assert.equal(
      inspectDocumentHorseIdentity(document({ extractedTextPreview: `${paper}\n${matching}` }), target).conflictReason,
      undefined,
      matching,
    );
    assert.match(
      inspectDocumentHorseIdentity(document({ extractedTextPreview: `${paper}\n${different}` }), target)
        .conflictReason ?? '',
      /microchip conflicts/,
      different,
    );
  }
  const repeated = document({
    extractedTextPreview: `${paper}\nMicrochip: UNKNOWN\nMicrochip: 900123456789012\nMicrochip: 900123456789099`,
  });
  assert.match(inspectDocumentHorseIdentity(repeated, horse).conflictReason ?? '', /microchip conflicts/);
});

test('complete conflicting microchips remain visible before unrelated numeric text', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const note of [
    'Microchip: 900123456789099\n2026 vaccine record',
    'Microchip: 900123456789099\n2026-01-01 vaccination',
    'Microchip: 900123456789099\nA vaccine',
    'Microchip: 900123456789099\nX123 vaccine batch',
    'Microchip: 900123456789099 2026 vaccine record',
    'Microchip: 900 123 456 789 099\n2026 vaccine record',
  ]) {
    assert.match(
      inspectDocumentHorseIdentity(document({ extractedTextPreview: `${paper}\n${note}` }), target).conflictReason ??
        '',
      /microchip conflicts/,
      note,
    );
  }
});

test('recognized chip formats keep matching and conflicts before unrelated prose', () => {
  for (const [stored, matching, different] of [
    ['123456789', '123456789', '987654321'],
    ['123456789', '123 456 789', '987 654 321'],
    ['123456789', 'AVID*123*456*789', 'AVID*987*654*321'],
    ['900123456789012', '900123456789012', '900123456789099'],
    ['900123456789012', '900 123 456 789 012', '900 123 456 789 099'],
    ['0A01183726', '0A 0118 3726', '0A 0118 3727'],
    ['ABCDEFABCD', 'ABCDEFABCD', 'ABCDEFABCE'],
  ]) {
    const target = { ...horse, microchipId: stored };
    for (const suffix of [
      '\nA vaccine',
      '\nX123 vaccine batch',
      ' A vaccine',
      ' X123 vaccine batch',
      '\n2026-01-01 vaccination',
      '\n2026 vaccine record',
      ' 2026 vaccine record',
    ]) {
      assert.equal(
        inspectDocumentHorseIdentity(
          document({ extractedTextPreview: `${paper}\nMicrochip: ${matching}${suffix}` }),
          target,
        ).conflictReason,
        undefined,
        `${matching}${suffix}`,
      );
      assert.match(
        inspectDocumentHorseIdentity(
          document({ extractedTextPreview: `${paper}\nMicrochip: ${different}${suffix}` }),
          target,
        ).conflictReason ?? '',
        /microchip conflicts/,
        `${different}${suffix}`,
      );
    }
  }
});

test('combined microchip label delimiters preserve identity comparisons', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const label of ['Microchip #:', 'Microchip ID #:', 'Microchip No. #:', 'Microchip Number # :', 'Microchip: #']) {
    for (const [chip, expected] of [
      ['900123456789012', true],
      ['900123456789099', false],
    ] as const) {
      const source = document({ extractedTextPreview: `${paper}\n${label} ${chip}` });
      assert.equal(
        assessOwnershipDocument(source, target, 'registration_certificate').ok,
        expected,
        `${label} ${chip}`,
      );
    }
  }
});

test('missing pedigree values are absent while genuine parent conflicts remain blocked', () => {
  const target = {
    ...horse,
    bloodline: { sire: 'SHINING SPARK (1234567)', dam: 'BLUE GIRL (7654321)' },
  } as HorseRecord;
  for (const value of ['UNKNOWN', 'N/A', 'Not recorded', 'Pending']) {
    for (const parent of ['sire', 'dam'] as const) {
      const source = document({
        extractedTextPreview: `${paper}\n${parent}: ${value}`,
        entities: { ...document().entities, [parent]: value },
      });
      assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').ok, true, `${parent}: ${value}`);
    }
  }
  for (const parent of ['sire', 'dam'] as const) {
    const source = document({ extractedTextPreview: `${paper}\n${parent}: UNKNOWN SOLDIER` });
    assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').status, 'identity_mismatch');
  }
});

test('every microchip identity in a labeled list participates in review', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const separator of [', ', '/', ' / ', '; ', ' and ', ' or ', ' & ', ' and/or ', ' ', '\n', ' | ']) {
    for (const trailing of ['900123456789012', '900123456789099']) {
      const source = document({ extractedTextPreview: `${paper}\nMicrochip: 900123456789012${separator}${trailing}` });
      assert.equal(
        assessOwnershipDocument(source, target, 'registration_certificate').ok,
        trailing === target.microchipId,
        separator,
      );
    }
  }
  for (const line of [
    'Microchip: UNKNOWN, 900123456789099',
    'Microchip: 900123456789012, Microchip ID #: 900123456789099',
    'Microchip: 900-123-456-789-012 and 900-123-456-789-099',
  ]) {
    assert.equal(
      assessOwnershipDocument(
        document({ extractedTextPreview: `${paper}\n${line}` }),
        target,
        'registration_certificate',
      ).ok,
      false,
      line,
    );
  }
});

test('chip lists retain every complete identity across formats and missing or malformed entries', () => {
  for (const [stored, matching, conflicting] of [
    ['123456789', '123456789', '987654321'],
    ['123456789', '123 456 789', '987 654 321'],
    ['123456789', 'AVID*123*456*789', 'AVID*987*654*321'],
    ['900123456789012', '900123456789012', '900123456789099'],
    ['900123456789012', '900 123 456 789 012', '900 123 456 789 099'],
    ['0A01183726', '0A 0118 3726', '0A 0118 3727'],
  ]) {
    const target = { ...horse, microchipId: stored };
    for (const separator of [', ', '/', '; ', ' and ', ' or ', ' & ', ' | ', '\n', ' ']) {
      for (const [last, ok] of [
        [matching, true],
        [conflicting, false],
      ] as const) {
        const source = document({ extractedTextPreview: `${paper}\nMicrochip: ${matching}${separator}${last}` });
        assert.equal(
          assessOwnershipDocument(source, target, 'registration_certificate').ok,
          ok,
          `${matching}${separator}${last}`,
        );
      }
    }
    for (const middle of ['UNKNOWN', 'N/A', 'Pending', '900123456789012X', '900123456789012_EXTRA']) {
      const source = document({ extractedTextPreview: `${paper}\nMicrochip: ${matching}, ${middle}, ${conflicting}` });
      assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').ok, false, middle);
    }
  }
});

test('scan-status microchip labels retain identifiers without treating status-only prose as identity', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const label of [
    'Microchip scanned',
    'Microchip read as',
    'Microchip was scanned as',
    'Microchip was read as',
    'Microchip detected',
    'Microchip verified',
    'Microchip ID scanned',
    'Microchip number read as',
    'Microchip arbitrary scanner wording',
    'Microchip result returned by reader',
  ]) {
    for (const [suffix, ok] of [
      ['', true],
      [': UNKNOWN', true],
      [': 900123456789012', true],
      [': 900123456789099', false],
    ] as const) {
      const source = document({ extractedTextPreview: `${paper}\n${label}${suffix}` });
      assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').ok, ok, `${label}${suffix}`);
    }
  }
});

test('plausible malformed chip evidence requires review rather than becoming absent', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const note of [
    'Microchip: 900123456789012_EXTRA',
    'Microchip: 9001234567890123',
    'Microchip: 900123456789012X',
    'Microchip: 900123456 789012X',
    'Microchip: 900123456 789012_EXTRA',
    'Microchip: 9001234567890123456789012345678901',
  ]) {
    const source = document({ extractedTextPreview: `${paper}\n${note}` });
    assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').ok, false, note);
  }
});

test('chip field boundaries exclude separately labelled dates and other identifiers', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const text of [
    'Microchip scanned\nPhone: 1234567890',
    'Microchip: UNKNOWN Phone: 1234567890',
    'Microchip read as: 900123456789012 Date: 2026-10-03',
    'Microchip: 900123456789012\nBatch: 1234567890',
  ]) {
    assert.equal(
      assessOwnershipDocument(
        document({ extractedTextPreview: `${paper}\n${text}` }),
        target,
        'registration_certificate',
      ).ok,
      true,
      text,
    );
  }
  assert.equal(
    assessOwnershipDocument(
      document({ extractedTextPreview: `${paper}\nMicrochip strange=>900123456789099` }),
      target,
      'registration_certificate',
    ).ok,
    false,
  );
});

test('wrapped chip fields retain missing and malformed values for review', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const value of [
    '900123456789012X',
    '900123456789012_EXTRA',
    '900123456 789012X',
    'UNKNOWN, 900123456789099',
    'N/A, 900123456789099',
    'Pending, 900123456789099',
  ]) {
    for (const label of ['Microchip:', 'Microchip scanned']) {
      const source = document({ extractedTextPreview: `${paper}\n${label}\n${value}` });
      assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').ok, false, `${label}\n${value}`);
    }
  }
});

test('microchip identity survives status wording, wrapping and list separator changes', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const label of [
    'Microchip:',
    'Microchip ID #:',
    'Microchip scanned:',
    'Microchip read as:',
    'Microchip arbitrary scanner output:',
  ]) {
    for (const wrapping of [' ', '\n', '\r\n']) {
      for (const separator of [', ', '/', '; ', ' and ', ' or ', ' | ', '\n']) {
        for (const [last, expected] of [
          ['900123456789012', true],
          ['900123456789099', false],
          ['900123456789012X', false],
          ['UNKNOWN', true],
        ] as const) {
          const field = `${label}${wrapping}900123456789012${separator}${last}`;
          assert.equal(
            assessOwnershipDocument(
              document({ extractedTextPreview: `${paper}\n${field}` }),
              target,
              'registration_certificate',
            ).ok,
            expected,
            field,
          );
        }
      }
    }
  }
});

test('explicit adjacent fields end chip evidence for colon, hash and equals labels', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const nextField of ['Phone', 'Batch', 'Invoice']) {
    for (const delimiter of [':', '#', '=']) {
      for (const wrapping of [' ', '\n']) {
        const text = `Microchip: UNKNOWN${wrapping}${nextField} ${delimiter} 1234567890`;
        assert.equal(
          assessOwnershipDocument(
            document({ extractedTextPreview: `${paper}\n${text}` }),
            target,
            'registration_certificate',
          ).ok,
          true,
          text,
        );
      }
    }
  }
  const registrationTarget = { ...target, registrationNumber: '1234567890' };
  for (const delimiter of [':', '#', '=']) {
    const source = document({
      extractedTextPreview: `${paper.replace('7001111', '1234567890')}\nMicrochip: 900123456789012\nRegistration ${delimiter} 1234567890`,
      entities: { ...document().entities, registrationNumber: '1234567890' },
    });
    assert.equal(assessOwnershipDocument(source, registrationTarget, 'registration_certificate').ok, true, delimiter);
  }
});

test('delimiterless neighboring numeric fields do not become microchip evidence', () => {
  const target = { ...horse, registrationNumber: '123456789', microchipId: '900123456789012' };
  const base = paper.replace('7001111', '123456789');
  for (const label of [
    'Registration Number',
    'Registration No.',
    'Reg No',
    'Registration',
    'Phone',
    'Batch',
    'Invoice',
  ]) {
    for (const wrapping of [' ', '\n', '\r\n']) {
      for (const chip of ['UNKNOWN', '900123456789012']) {
        const text = `${base}\nMicrochip: ${chip}${wrapping}${label} 123456789`;
        const source = document({
          extractedTextPreview: text,
          entities: { ...document().entities, registrationNumber: '123456789' },
        });
        assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').ok, true, text);
      }
    }
  }
});

test('all supported adjacent identity and metadata fields remain outside chip evidence', () => {
  const target = { ...horse, registrationNumber: '', aqhaNumber: '', microchipId: '900123456789012' };
  for (const label of [
    'Tattoo',
    'DNA',
    'DNA Panel',
    'Markings',
    'Height',
    'Weight',
    'Sex',
    'Color',
    'Breed',
    'Owner',
    'Breeder',
    'Signature',
    'Foaled',
    'Sire',
    'Dam',
    'Phone',
    'Batch',
    'Invoice',
  ]) {
    for (const delimiter of [':', '#', '=', '']) {
      for (const wrapping of [' ', '\n']) {
        const text = `CERTIFICATE OF REGISTRATION\nRegistered Name: DESERT DAISY\nMicrochip: UNKNOWN${wrapping}${label}${delimiter} 123456789`;
        assert.equal(
          inspectDocumentHorseIdentity(
            document({ extractedTextPreview: text, entities: { horseName: horse.name } }),
            target,
          ).conflictReason,
          undefined,
          text,
        );
      }
    }
  }
});

test('missing readable source identity is distinct from a source contradiction', () => {
  for (const text of ['CERTIFICATE OF REGISTRATION', 'CERTIFICATE OF REGISTRATION\nOwner: Taylor Ranch\nColor: Bay']) {
    const source = document({ extractedTextPreview: text });
    const screen = inspectDocumentHorseIdentity(source, horse);
    assert.equal(screen.conflictReason, undefined);
    assert.match(screen.missingIdentityReason ?? '', /no .*identity/i);
    assert.equal(assessOwnershipDocument(source, horse, 'registration_certificate').status, 'missing_identity');
  }
  for (const text of ['Registered Name: DESERT DAISY', 'Registration Number: 7001111', 'Microchip: 982000123456789']) {
    const screen = inspectDocumentHorseIdentity(document({ extractedTextPreview: text }), {
      ...horse,
      microchipId: '982000123456789',
    });
    assert.equal(screen.conflictReason, undefined, text);
    assert.equal(screen.missingIdentityReason, undefined, text);
  }
});

test('fresh identity is authoritative over stale cached identities and ambiguity flags', () => {
  for (const identityReviewRequired of [false, true]) {
    const source = document({
      identityReviewRequired,
      entities: { horseName: 'OLD WRONG CACHE', registrationNumber: '9999999', sire: 'STALE SIRE' },
    });
    const review = inspectDocumentHorseIdentity(source, horse);
    assert.equal(review.conflictReason, undefined);
    assert.equal(review.missingIdentityReason, undefined);
    assert.equal(assessOwnershipDocument(source, horse, 'registration_certificate').ok, true);
    const missing = inspectDocumentHorseIdentity(
      { ...source, extractedTextPreview: 'CERTIFICATE OF REGISTRATION' },
      horse,
    );
    assert.equal(missing.conflictReason, undefined);
    assert.match(missing.missingIdentityReason ?? '', /no horse identity/i);
    const contradictory = document({
      ...source,
      extractedTextPreview: `${paper}\nRegistered Name: OTHER HORSE`,
      identityReviewRequired: false,
    });
    assert.match(inspectDocumentHorseIdentity(contradictory, horse).conflictReason ?? '', /ambiguous/);
    assert.equal(assessOwnershipDocument(contradictory, horse, 'registration_certificate').ok, false);
  }
});

test('bulk grouping uses fresh identities instead of unrelated historical cache values', async () => {
  const { documentWithFreshSource } = await import('../src/lib/ownershipDocumentReview.js');
  const { groupDocumentBatchCandidates } = await import('../src/lib/documentBatchIdentity.js');
  const sources = [
    document({
      id: 'first',
      horseId: undefined,
      identityReviewRequired: true,
      entities: { horseName: 'OLD CACHE ONE', registrationNumber: '9999999' },
    }),
    document({
      id: 'second',
      horseId: undefined,
      identityReviewRequired: false,
      entities: { horseName: 'OLD CACHE TWO', registrationNumber: '8888888' },
    }),
  ];
  const groups = groupDocumentBatchCandidates(sources.map(documentWithFreshSource));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].reviewReason, undefined);
  assert.ok(
    groups[0].documents.every(
      (source) => source.entities.horseName === horse.name && source.identityReviewRequired === false,
    ),
  );
  assert.equal(sources[0].identityReviewRequired, true);
});

test('ownership blockers retain a cache-only review hold without contradicting fresh source identity', () => {
  const legacy = document({
    identityReviewRequired: false,
    entities: { horseName: 'OLD WRONG CACHE', registrationNumber: '9999999' },
  });
  const requirement: OwnershipProofRequirement = {
    id: 'proof',
    kind: 'registration_certificate',
    label: 'Registration',
    status: 'verified',
    documentId: legacy.id,
    verifiedAt: '2026-10-01',
    verifiedBy: 'Prior reviewer',
    reviewAttestedAt: '2026-10-01',
    reviewedSourceKey: ownershipDocumentReviewKey(legacy),
  };
  const record = { proofRequirements: [requirement] } as OwnershipRecord;
  assert.equal(inspectDocumentHorseIdentity(legacy, horse).conflictReason, undefined);
  assert.equal(assessOwnershipDocument(legacy, horse, 'registration_certificate').ok, true);
  assert.match(
    ownershipReviewBlockers(record, horse, [legacy])[0],
    /approve the document again.*legacy identity cache/,
  );
});

test('explicit Horse fields after source headings retain the same identity when flattened', () => {
  const target = { ...horse, name: 'BLUE MOON', registrationNumber: '', aqhaNumber: '', registry: '' };
  for (const [heading, type, kind] of [
    ['BILL OF SALE', 'Bill of Sale', 'bill_of_sale'],
    ['CERTIFICATE OF REGISTRATION', 'Registration', 'registration_certificate'],
    ['TRANSFER OF OWNERSHIP', 'Transfer Packet', 'transfer_form'],
  ] as const) {
    for (const boundary of [' ', '\n', '\r\n', ' | ', '; ']) {
      for (const delimiter of [':', '#', '=']) {
        const text = `${heading}${boundary}Horse${delimiter} BLUE MOON`;
        const source = document({ type, extractedTextPreview: text, entities: {} });
        const review = inspectDocumentHorseIdentity(source, target);
        assert.equal(review.sourceIdentity.horseName, target.name, text);
        assert.equal(review.sourceEntities.horseName, target.name, text);
        assert.equal(review.missingIdentityReason, undefined, text);
        assert.equal(review.conflictReason, undefined, text);
        assert.equal(assessOwnershipDocument(source, target, kind).ok, true, text);
      }
    }
  }
});

test('plain Horse labels in prose and qualified parent or party fields do not supply subject identity', () => {
  for (const text of [
    'BILL OF SALE Seller described the horse: BLUE MOON',
    'BILL OF SALE notes about Horse: BLUE MOON',
    'This bill of sale describes the Horse: BLUE MOON',
    'BILL OF SALE Sire Horse: BLUE MOON',
    "BILL OF SALE Sire's Horse: BLUE MOON",
    'BILL OF SALE Dam Horse: BLUE MOON',
    "BILL OF SALE Owner's Horse: BLUE MOON",
    "BILL OF SALE\nOwner's\nHorse: BLUE MOON",
    'BILL OF SALE Horsepower: BLUE MOON',
    'BILL OF SALE Horse ID: BLUE MOON',
  ]) {
    const review = inspectDocumentHorseIdentity(
      document({ type: 'Bill of Sale', extractedTextPreview: text, entities: {} }),
    );
    assert.equal(review.sourceIdentity.horseName, undefined, text);
    assert.equal(review.sourceEntities.horseName, undefined, text);
    assert.match(review.missingIdentityReason ?? '', /no horse identity/i, text);
  }
  const subjectWithParent = document({
    type: 'Bill of Sale',
    extractedTextPreview: "BILL OF SALE Horse: DESERT DAISY Sire's Horse: BLUE MOON",
    entities: {},
  });
  const review = inspectDocumentHorseIdentity(subjectWithParent, horse);
  assert.equal(review.sourceIdentity.horseName, horse.name);
  assert.equal(review.sourceIdentityReviewRequired, false);
});

test('UELN and passport fields are bounded metadata rather than additional microchips', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const label of ['UELN', 'Universal Equine Life Number', 'Passport Number', 'Passport No.', 'Passport ID']) {
    for (const boundary of [' ', '\n', '\r\n']) {
      for (const delimiter of [':', '#', '=', '']) {
        for (const chip of ['UNKNOWN', target.microchipId]) {
          const text = `${paper}\nMicrochip: ${chip}${boundary}${label}${delimiter} 276098106123456`;
          const source = document({ extractedTextPreview: text });
          const review = inspectDocumentHorseIdentity(source, target);
          assert.deepEqual(review.sourceChips, chip === 'UNKNOWN' ? [] : [target.microchipId], text);
          assert.equal(review.conflictReason, undefined, text);
          assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').ok, true, text);
        }
      }
    }
  }
});

test('invalid metadata boundaries cannot hide actual chip evidence', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const metadata of [
    'UELNish: 276098106123456',
    'UELN appears in note 276098106123456',
    'Universal Equine Life Story: 276098106123456',
    'Passport Stamp: 276098106123456',
    'PassportNumber: 276098106123456',
  ]) {
    const review = inspectDocumentHorseIdentity(
      document({ extractedTextPreview: `${paper}\nMicrochip: UNKNOWN ${metadata}` }),
      target,
    );
    assert.ok(review.conflictReason, metadata);
  }
  for (const label of ['UELN', 'Universal Equine Life Number', 'Passport Number']) {
    for (const boundary of [' ', '\n']) {
      const conflictingFirst = `${paper}\nMicrochip: 900123456789099${boundary}${label}: 276098106123456`;
      assert.match(
        inspectDocumentHorseIdentity(document({ extractedTextPreview: conflictingFirst }), target).conflictReason ?? '',
        /microchip conflicts/,
        conflictingFirst,
      );
      const conflictingLater = `${paper}\nMicrochip: ${target.microchipId}${boundary}${label}: 276098106123456\nMicrochip: 900123456789099`;
      assert.match(
        inspectDocumentHorseIdentity(document({ extractedTextPreview: conflictingLater }), target).conflictReason ?? '',
        /microchip conflicts/,
        conflictingLater,
      );
    }
  }
});

test('flattened Horse ownership forms share fresh identity and facts, including party fields and real mismatches', () => {
  const target = { ...horse, name: 'BLUE MOON', registrationNumber: '1234567', aqhaNumber: '', registry: '' };
  for (const boundary of [' ', '\n', '\r\n']) {
    for (const registration of ['', `Registration Number: 1234567${boundary}`]) {
      const text = `BILL OF SALE${boundary}Horse: BLUE MOON${boundary}${registration}Buyer: Fresh Ranch${boundary}Seller: Sample Seller${boundary}Signature: Signed`;
      const source = document({ type: 'Bill of Sale', extractedTextPreview: text, entities: {} });
      const review = inspectDocumentHorseIdentity(source, target);
      assert.equal(review.sourceIdentity.horseName, 'BLUE MOON', text);
      assert.equal(review.sourceEntities.horseName, 'BLUE MOON', text);
      assert.equal(review.conflictReason, undefined, text);
      assert.equal(assessOwnershipDocument(source, target, 'bill_of_sale').ok, true, text);
      const wrongSource = { ...source, extractedTextPreview: text.replace('Horse: BLUE MOON', 'Horse: RED SUN') };
      assert.match(
        inspectDocumentHorseIdentity(wrongSource, target).conflictReason ?? '',
        /conflicts with the selected horse/,
        text,
      );
      assert.equal(assessOwnershipDocument(wrongSource, target, 'bill_of_sale').status, 'identity_mismatch', text);
    }
  }
  for (const separator of [' ', '; ', ' | ']) {
    const text = `BILL OF SALE Horse: BLUE MOON${separator}Horse: RED SUN`;
    const review = inspectDocumentHorseIdentity(
      document({ type: 'Bill of Sale', extractedTextPreview: text, entities: {} }),
      target,
    );
    assert.ok(review.conflictReason, text);
    assert.equal(review.sourceIdentityReviewRequired, true, text);
  }
});

const chipFieldAliases = ['Microchip', 'Micro Chip', 'Micro-chip', 'Chip', 'Transponder'];

test('all chip field aliases compare complete, missing and malformed identifiers across common field layouts', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const alias of chipFieldAliases) {
    for (const suffix of ['', ' ID', ' No', ' No.', ' Number']) {
      for (const delimiter of [':', '#', '=', ' #:', '']) {
        for (const wrapping of [' ', '\n', '\r\n']) {
          for (const [value, expected] of [
            ['900123456789012', true],
            ['900123456789099', false],
            ['900123456789012X', false],
            ['UNKNOWN', true],
          ] as const) {
            const field = `${alias}${suffix}${delimiter}${wrapping}${value}`;
            const source = document({ extractedTextPreview: `${paper}\n${field}` });
            const review = inspectDocumentHorseIdentity(source, target);
            assert.equal(Boolean(review.conflictReason), !expected, field);
            assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').ok, expected, field);
            if (value === target.microchipId) assert.deepEqual(review.sourceChips, [target.microchipId], field);
          }
        }
      }
    }
  }
});

test('chip alias scanner statuses preserve matching, conflicting and missing evidence on the same or next line', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const alias of chipFieldAliases) {
    for (const status of [
      'scanned',
      'read as',
      'was scanned as',
      'was read as',
      'detected',
      'verified',
      'ID scanned',
    ]) {
      for (const wrapping of [' ', '\n', '\r\n']) {
        for (const [value, expected] of [
          ['', true],
          ['UNKNOWN', true],
          ['900123456789012', true],
          ['900123456789099', false],
          ['900123456789012_EXTRA', false],
        ] as const) {
          const field = `${alias} ${status}${wrapping}${value}`;
          const review = inspectDocumentHorseIdentity(document({ extractedTextPreview: `${paper}\n${field}` }), target);
          assert.equal(Boolean(review.conflictReason), !expected, field);
          if (value === target.microchipId) assert.deepEqual(review.sourceChips, [target.microchipId], field);
        }
      }
    }
  }
});

test('mixed chip aliases bound one another and retain every value in repeated fields and lists', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const first of chipFieldAliases) {
    for (const second of chipFieldAliases) {
      for (const boundary of [' ', '\n', '\r\n', ', ', '; ', ' | ', ' and ']) {
        for (const [last, expected] of [
          ['900123456789012', true],
          ['900123456789099', false],
          ['900123456789012X', false],
          ['UNKNOWN', true],
        ] as const) {
          // Nearby metadata ends the first span. The second alias must restart
          // chip evidence rather than being swallowed by that earlier boundary.
          const text = `${paper}\n${first}: ${target.microchipId} Passport Number: 276098106123456${boundary}${second} No: ${last}`;
          const review = inspectDocumentHorseIdentity(document({ extractedTextPreview: text }), target);
          assert.equal(Boolean(review.conflictReason), !expected, text);
        }
      }
    }
    for (const separator of [', ', '/', '; ', ' and ', ' or ', ' & ', ' | ', '\n']) {
      const field = `${first}: UNKNOWN${separator}${target.microchipId}${separator}900123456789099`;
      const review = inspectDocumentHorseIdentity(document({ extractedTextPreview: `${paper}\n${field}` }), target);
      assert.ok(review.conflictReason, field);
      assert.ok(review.sourceChips.includes('900123456789099'), field);
    }
  }
});

test('chip aliases retain metadata boundaries without turning unrelated prose or longer words into fields', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const alias of chipFieldAliases) {
    for (const boundary of [' ', '\n', '\r\n']) {
      for (const label of ['Phone', 'Registration Number', 'UELN', 'Universal Equine Life Number', 'Passport Number']) {
        for (const delimiter of [':', '#', '=', '']) {
          const text = `${paper}\n${alias}: UNKNOWN${boundary}${label}${delimiter} 276098106123456`;
          const review = inspectDocumentHorseIdentity(document({ extractedTextPreview: text }), target);
          assert.deepEqual(review.sourceChips, [], text);
          // Registration metadata deliberately differs here; only the chip screen is under test.
          if (label !== 'Registration Number') assert.equal(review.conflictReason, undefined, text);
        }
      }
    }
    for (const text of [
      `Instructions discuss ${alias.toLowerCase()} readers under reference 900123456789099`,
      `A replacement ${alias.toLowerCase()} may be ordered using item 900123456789099`,
      `${alias}set: 900123456789099`,
      `Super${alias.replace(/[ -]/g, '')}: 900123456789099`,
    ]) {
      const review = inspectDocumentHorseIdentity(document({ extractedTextPreview: `${paper}\n${text}` }), target);
      assert.deepEqual(review.sourceChips, [], text);
      assert.equal(review.conflictReason, undefined, text);
    }
  }
});

test('flattened chip aliases stay separate from fresh subject names and reopen delimiterless fields after metadata', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const alias of chipFieldAliases) {
    for (const suffix of ['', ' ID', ' No.', ' Number']) {
      for (const delimiter of [':', '#', '=', ' ']) {
        for (const [value, expected] of [
          ['900123456789012', true],
          ['900123456789099', false],
          ['900123456789012X', false],
          ['UNKNOWN', true],
        ] as const) {
          const text = `CERTIFICATE OF REGISTRATION Registered Name: DESERT DAISY ${alias}${suffix}${delimiter}${value}`;
          const source = document({ extractedTextPreview: text });
          const review = inspectDocumentHorseIdentity(source, target);
          assert.equal(review.sourceIdentity.horseName, horse.name, text);
          assert.equal(review.sourceEntities.horseName, horse.name, text);
          assert.equal(Boolean(review.conflictReason), !expected, text);
          assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').ok, expected, text);
          const restarted = `${paper}\nMicrochip: ${target.microchipId} Passport Number: 276098106123456 ${alias}${suffix}${delimiter}${value}`;
          assert.equal(
            Boolean(inspectDocumentHorseIdentity(document({ extractedTextPreview: restarted }), target).conflictReason),
            !expected,
            restarted,
          );
        }
      }
    }
  }
});

test('chip aliases preserve the canonical ISO and legacy scanner formats rather than introducing a second parser', () => {
  for (const alias of chipFieldAliases) {
    for (const [stored, matching, different] of [
      ['900123456789012', '0900123456789012', '0900123456789099'],
      ['900123456789012', '900 123 456 789 012', '900 123 456 789 099'],
      ['900123456789012', '900.123456789012', '900.123456789099'],
      ['123456789', 'AVID*123*456*789', 'AVID*987*654*321'],
      ['123456789', '123 456 789', '987 654 321'],
      ['0A01183726', '0A 0118 3726', '0A 0118 3727'],
      ['ABCDEFABCD', 'ABCDEFABCD', 'ABCDEFABCE'],
    ]) {
      const target = { ...horse, microchipId: stored };
      for (const delimiter of [':', '#', '=']) {
        for (const [value, expected] of [
          [matching, true],
          [different, false],
        ] as const) {
          const field = `${alias} ID scanned${delimiter}${value}`;
          const review = inspectDocumentHorseIdentity(document({ extractedTextPreview: `${paper}\n${field}` }), target);
          assert.equal(Boolean(review.conflictReason), !expected, field);
          assert.ok(review.sourceChips.length > 0, field);
        }
      }
    }
  }
});

test('chip alias words inside inline or wrapped registered names remain literal subject identity', () => {
  for (const name of ['CHIP SHOT', 'CHIP 42', 'BLUE CHIP 123', 'TRANSPONDER 23', 'MICRO CHIP 55', 'MICRO-CHIP 55']) {
    const target = { ...horse, name, registrationNumber: '1234567', microchipId: '900123456789012' };
    for (const wrapping of [' ', '\n', '\r\n']) {
      for (const fieldBoundary of [' ', '\n']) {
        const text = `CERTIFICATE OF REGISTRATION\nRegistered Name:${wrapping}${name}${fieldBoundary}Registration Number: 1234567`;
        const source = document({ extractedTextPreview: text });
        const review = inspectDocumentHorseIdentity(source, target);
        assert.equal(review.sourceIdentity.horseName, name, text);
        assert.equal(review.sourceEntities.horseName, name, text);
        assert.deepEqual(review.sourceChips, [], text);
        assert.equal(review.conflictReason, undefined, text);
        assert.equal(assessOwnershipDocument(source, target, 'registration_certificate').ok, true, text);
      }
    }
  }
});

test('wrapped chip-named horses keep sale-party fields out of alias normalization', () => {
  for (const name of ['CHIP SHOT', 'CHIP 42', 'BLUE CHIP 123', 'TRANSPONDER 23', 'MICRO CHIP 55', 'MICRO-CHIP 55']) {
    const target = { ...horse, name, registrationNumber: '', microchipId: '900123456789012' };
    for (const label of ['Horse', 'Registered Name']) {
      for (const wrapping of label === 'Horse' ? [' ', '\n', '\r\n'] : [' ']) {
        for (const party of ['Buyer', 'Seller', 'Buyer’s Name', "Seller's Name"]) {
          const text = `BILL OF SALE\n${label}:${wrapping}${name} ${party}: Ranch\nSignature: Signed`;
          const source = document({ type: 'Bill of Sale', extractedTextPreview: text });
          const review = inspectDocumentHorseIdentity(source, target);
          assert.equal(review.sourceIdentity.horseName, name, text);
          assert.equal(review.sourceEntities.horseName, name, text);
          assert.deepEqual(review.sourceChips, [], text);
          assert.equal(review.conflictReason, undefined, text);
          assert.equal(assessOwnershipDocument(source, target, 'bill_of_sale').ok, true, text);
        }
      }
    }
  }
});

test('unfamiliar scanner wording still holds conflicting alias evidence before party or metadata boundaries', () => {
  const target = { ...horse, microchipId: '900123456789012' };
  for (const alias of chipFieldAliases) {
    for (const wording of ['arbitrary scanner output', 'result returned by reader', 'unfamiliar device output']) {
      for (const delimiter of ['', ':', '#', '=']) {
        for (const wrapping of [' ', '\n', '\r\n']) {
          for (const [value, expected] of [
            ['900123456789012', true],
            ['900123456789099', false],
            ['900123456789012_EXTRA', false],
            ['UNKNOWN', true],
          ] as const) {
            const text = `${paper}\n${alias} ${wording}${delimiter}${wrapping}${value}\nBuyer: Synthetic`;
            const review = inspectDocumentHorseIdentity(document({ extractedTextPreview: text }), target);
            assert.equal(Boolean(review.conflictReason), !expected, text);
            if (value === target.microchipId) assert.deepEqual(review.sourceChips, [target.microchipId], text);
          }
        }
      }
    }
  }
});

test('review shows exactly which source fields can be copied, preserving current values and parent identifiers', async () => {
  const { reviewFactRows } = await import('../src/lib/documentFactReview.js');
  const source = {
    horseName: horse.name,
    registrationNumber: '7001111',
    ownerName: 'Ranch B',
    color: ' Bay ',
    breed: 'Quarter Horse',
    sex: 'Mare',
    sire: 'BLUE MOON',
    sireRegistration: '7654321',
    dam: 'UNKNOWN',
    examDate: '2026-01-01',
  };
  const target = {
    ...horse,
    owner: 'Ranch A',
    color: '',
    breed: 'Quarter Horse',
    registrationNumber: '',
    bloodline: { ...horse.bloodline, sire: '', dam: '' },
  };
  const rows = reviewFactRows(source, target);
  assert.deepEqual(
    rows.filter((row) => row.addition).map((row) => [row.label, row.value]),
    [
      ['Registration', '7001111'],
      ['Color', 'Bay'],
      ['Sire', 'BLUE MOON (7654321)'],
    ],
  );
  assert.equal(rows.find((row) => row.label === 'Owner')?.existing, 'Ranch A');
  assert.equal(rows.find((row) => row.label === 'Owner')?.value, 'Ranch B');
  assert.equal(
    rows.some((row) => row.label === 'Dam'),
    false,
  );
  assert.equal(
    reviewFactRows(source).some((row) => row.addition),
    false,
  );
});

test('review refuses stale or ambiguous documents and horse IDs including archived copies', async () => {
  const { reviewSelectionCurrent } = await import('../src/lib/documentFactReview.js');
  const original = document({ horseId: undefined, state: 'Needs Review' });
  const state = { documents: [original], horses: [horse] };
  assert.equal(reviewSelectionCurrent(state, original), true);
  assert.equal(reviewSelectionCurrent(state, original, horse), true);
  assert.equal(reviewSelectionCurrent(state, { ...original }, horse), false);
  assert.equal(reviewSelectionCurrent(state, original, { ...horse }), false);
  const duplicate = { ...state, horses: [horse, { ...horse, archive: { id: 'archived', archivedAt: '2026-01-10' } }] };
  assert.equal(reviewSelectionCurrent(duplicate, original), false);
  assert.equal(reviewSelectionCurrent(duplicate, original, horse), false);
  assert.equal(reviewSelectionCurrent({ ...state, documents: [original, { ...original }] }, original, horse), false);
});

test('review waits for both the horse and audit receipts and rejects missing, failed or unrelated writes', async () => {
  const { reviewWritesConfirmed } = await import('../src/lib/documentFactReview.js');
  const write = (value = true, name = 'xbar-live-workspace') => ({ name, completed: Promise.resolve(value) });
  const before = write();
  const record = write();
  assert.equal(await reviewWritesConfirmed(before, before, write()), false);
  assert.equal(await reviewWritesConfirmed(before, record, record), false);
  assert.equal(await reviewWritesConfirmed(null, record, null), false);
  assert.equal(await reviewWritesConfirmed(null, write(false), write()), false);
  assert.equal(await reviewWritesConfirmed(null, record, write(false)), false);
  assert.equal(await reviewWritesConfirmed(null, record, write(true, 'other-store')), false);
  assert.equal(
    await reviewWritesConfirmed(before, record, { ...write(), completed: Promise.reject(new Error('quota')) }),
    false,
  );
  let finish!: (value: boolean) => void;
  const audit = {
    ...write(),
    completed: new Promise<boolean>((resolve) => {
      finish = resolve;
    }),
  };
  let settled = false;
  const saved = reviewWritesConfirmed(before, record, audit).then((ok) => {
    settled = true;
    return ok;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  finish(true);
  assert.equal(await saved, true);
});
