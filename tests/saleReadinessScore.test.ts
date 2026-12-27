import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  PROOF_PACKET_THRESHOLD,
  READINESS_ACTION_CAPABILITY,
  buildSaleReadinessScore,
  readinessHeadline,
  readinessNextStep,
} from '../src/lib/saleReadinessScore.js';
import { ownershipDocumentReviewKey } from '../src/lib/ownershipDocumentReview.js';
import { hasRoleCapability } from '../src/lib/permissions.js';
import { hasActiveListing } from '../src/lib/xbarPhaseTwo.js';
import {
  PIPELINE_STAGES,
  computeStageBuckets,
  documentsStageUrl,
  stageFromParam,
} from '../src/features/documents/pipeline.js';
import type {
  DocumentRecord,
  ExpenseReceipt,
  HorseRecord,
  OwnershipProofRequirement,
  OwnershipRecord,
  TimelineEvent,
} from '../src/types/xbar.js';

// The sale readiness score is recomputed from what is on file, never stored.
// These tests pin the weights, the "… to reach N" arithmetic, the gaps each
// component reports, and the proof-packet gate — which must hold a packet
// back for the same reasons the packet builder's release gate would.

// Midday local time, so "today" is 2026-06-30 in any zone the suite runs in.
const NOW = new Date(2026, 5, 30, 12);

function makeHorse(overrides: Partial<HorseRecord> = {}): HorseRecord {
  return {
    id: 'h1',
    name: 'Copper Canyon',
    breed: 'Quarter Horse',
    sex: 'Gelding',
    foaledOn: '2019-04-02',
    age: 7,
    color: 'Sorrel',
    markings: 'Star',
    registered: true,
    registrationNumber: '5876123',
    aqhaNumber: '',
    bloodline: { sire: 'Smart Chic Olena', dam: 'Doc Bar Lady' },
    microchipId: '985112004455667',
    owner: 'Thunder Horse Ranch',
    profileImage: 'https://example.test/copper.jpg',
    gallery: [],
    readiness: { score: 0, blockers: [], packetStatus: 'Needs Transfer Docs' },
    ...overrides,
  } as HorseRecord;
}

let seq = 0;
function doc(type: DocumentRecord['type'], fields: Partial<DocumentRecord> = {}): DocumentRecord {
  seq += 1;
  return {
    id: `doc-${seq}`,
    title: type,
    type,
    horseId: 'h1',
    state: 'Ready',
    entities: {},
    ...fields,
  } as DocumentRecord;
}

const receipt = (category: ExpenseReceipt['category'], receiptDate: string, horseId = 'h1') =>
  ({ id: `r-${category}-${receiptDate}`, horseId, category, receiptDate, amount: 50 }) as ExpenseReceipt;

// Score arithmetic uses four reviewed supporting memos, so the transfer-file
// component can be exercised independently without inventing unattached proofs.
const ownershipSources = () =>
  [0, 1, 2, 3].map((index) =>
    doc('Ownership Memo', {
      id: `own-source-${index}`,
      localFileKey: `own-file-${index}`,
      duplicateRisk: 'Low',
      extractedTextPreview: 'OWNERSHIP MEMO\nRegistered Name: Copper Canyon\nRegistration Number: 5876123',
    }),
  );

const proofs = (verified: number): OwnershipProofRequirement[] =>
  ['bill_of_sale', 'registration_certificate', 'transfer_form', 'signature_page'].map((kind, index) => ({
    id: `proof-${kind}`,
    kind: 'supporting',
    label: kind,
    status: index < verified ? 'verified' : 'missing',
    ...(index < verified
      ? {
          verifiedBy: 'Tester',
          verifiedAt: '2026-06-30',
          reviewAttestedAt: '2026-06-30',
          documentId: `own-source-${index}`,
          reviewedSourceKey: ownershipDocumentReviewKey(ownershipSources()[index]),
        }
      : {}),
  }));

const ownership = (verified: number, transferStatus: OwnershipRecord['transferStatus']): OwnershipRecord => ({
  id: 'own-1',
  horseId: 'h1',
  legalOwner: 'Thunder Horse Ranch',
  transferStatus,
  pendingDocuments: [],
  complianceDeadline: '',
  confidence: 0,
  auditTrail: [],
  proofRequirements: proofs(verified),
});

const currentCoggins = () => doc('Coggins', { entities: { examDate: '2026-03-01' } });
const transferFile = () => doc('Transfer Packet');
// Care is what was done to the horse, logged as a health record (audit F06).
// A receipt is spending: it used to stand in for care here, and no longer can.
const careEvent = (status: 'Deworming' | 'Dental', date: string) =>
  ({
    id: `care-${status}-${date}`,
    date,
    title: status,
    summary: '',
    owner: 'Vet',
    category: 'Medical',
    status,
    completionState: 'completed',
  }) as TimelineEvent;
const careTimeline = () => [careEvent('Deworming', '2026-06-01'), careEvent('Dental', '2026-02-01')];
const cared = (medicalTimeline: TimelineEvent[] = careTimeline()) => makeHorse({ medicalTimeline });

const gateClear = { allowed: true, nextAction: 'Release buyer packet.' };

function complete(overrides: Partial<Parameters<typeof buildSaleReadinessScore>[0]> = {}) {
  return buildSaleReadinessScore({
    horse: cared(),
    receipts: [],
    ownershipRecord: ownership(4, 'Clear'),
    releaseGate: gateClear,
    now: NOW,
    ...overrides,
    documents: [...(overrides.documents ?? [currentCoggins(), transferFile()]), ...ownershipSources()],
  });
}

test('a horse with every record on file scores 100 and can generate a proof packet', () => {
  const readiness = complete();

  assert.equal(readiness.score, 100);
  assert.deepEqual(readiness.actions, []);
  assert.equal(readiness.proofPacketReady, true);
  assert.equal(readiness.proofPacketBlocker, null);
  assert.deepEqual(
    readiness.components.map((component) => [component.key, component.max]),
    [
      ['identity', 20],
      ['coggins', 20],
      ['transfer', 15],
      ['media', 15],
      ['care', 15],
      ['ownership', 15],
    ],
    'the weights add to 100',
  );
});

test('each gap names the score it reaches — "Add a current Coggins to reach 85"', () => {
  const readiness = complete({
    horse: makeHorse({ profileImage: '', medicalTimeline: careTimeline() }),
    documents: [transferFile()],
  });

  assert.equal(readiness.score, 65);
  assert.deepEqual(
    readiness.topActions.map((action) => [action.label, action.reach, action.target]),
    [
      ['Add a current Coggins', 85, 'upload-document'],
      ['Add a photo', 80, 'add-photo'],
    ],
  );
  assert.equal(readiness.proofPacketReady, false);
  assert.equal(readiness.proofPacketBlocker, `Reach ${PROOF_PACKET_THRESHOLD} to generate a proof packet.`);
});

test('a stale Coggins is a renewal and one in review is an approval, not a fresh upload', () => {
  const stale = complete({ documents: [doc('Coggins', { entities: { examDate: '2025-05-01' } }), transferFile()] });
  assert.equal(stale.cogginsCurrent, false);
  assert.equal(stale.actions[0]?.label, 'Add a current Coggins');
  assert.match(stale.components.find((c) => c.key === 'coggins')?.detail ?? '', /past 12 months/);

  const inReview = complete({
    documents: [doc('Coggins', { state: 'Needs Review', entities: { examDate: '2026-03-01' } }), transferFile()],
  });
  assert.equal(inReview.actions[0]?.label, 'Approve the Coggins in review');
  assert.equal(inReview.actions[0]?.target, 'review-documents');
});

test('identity earns partial credit and names what is missing', () => {
  const readiness = complete({
    horse: makeHorse({
      bloodline: { sire: '', dam: '' } as HorseRecord['bloodline'],
      microchipId: '',
      medicalTimeline: careTimeline(),
    }),
  });
  const identity = readiness.components.find((component) => component.key === 'identity');

  // Ten identity fields (the photo is scored under media); seven present.
  assert.equal(identity?.earned, 14);
  assert.equal(readiness.score, 94);
  assert.equal(readiness.actions[0]?.label, 'Add sire, dam and 1 more identity detail');
  assert.equal(readiness.actions[0]?.gain, 6);
  assert.equal(readiness.actions[0]?.target, 'edit-horse');
});

test('care counts deworming and dental float from the care board, and says which to log', () => {
  const none = complete({ horse: cared([]) });
  assert.equal(none.components.find((c) => c.key === 'care')?.earned, 0);
  assert.equal(none.actions[0]?.label, 'Log a deworming and a dental float');
  assert.equal(none.actions[0]?.careType, 'Deworming');

  const dentalDue = complete({ horse: cared([careEvent('Deworming', '2026-06-01')]) });
  assert.equal(dentalDue.components.find((c) => c.key === 'care')?.earned, 7.5);
  assert.equal(dentalDue.actions[0]?.label, 'Log a dental float');
  assert.equal(dentalDue.actions[0]?.careType, 'Dental');
  assert.equal(dentalDue.actions[0]?.target, 'care');

  // A purchase is not care: receipts for both, with nothing given, earn nothing.
  const bought = complete({
    horse: cared([]),
    receipts: [receipt('Wormer', '2026-06-01'), receipt('Dental Float', '2026-02-01')],
  });
  assert.equal(bought.components.find((c) => c.key === 'care')?.earned, 0, 'buying a wormer is not worming');
});

test('the ownership chain earns full credit only when every proof is verified and the transfer is Clear', () => {
  const earned = (record?: OwnershipRecord) =>
    complete({ ownershipRecord: record }).components.find((c) => c.key === 'ownership')?.earned;

  assert.equal(earned(undefined), 0);
  assert.equal(
    complete({ ownershipRecord: undefined }).actions[0]?.label,
    'Record ownership, review its sources and clear the transfer',
  );
  assert.equal(earned(ownership(2, 'Pending Signatures')), 7.5);
  assert.equal(
    complete({ ownershipRecord: ownership(2, 'Pending Signatures') }).actions[0]?.label,
    'Review 2 ownership proofs',
  );
  assert.equal(earned(ownership(4, 'AQHA Review')), 12);
  assert.equal(complete({ ownershipRecord: ownership(4, 'AQHA Review') }).actions[0]?.label, 'Mark the transfer Clear');
  assert.equal(earned(ownership(4, 'Clear')), 15);
});

test('the proof packet follows the release gate the generated packet prints', () => {
  // A perfect score is not enough: the packet prints the gate's verdict for the
  // buyer, so "ready" here must never produce one that says "Release Blocked".
  const blocked = complete({
    releaseGate: { allowed: false, nextAction: 'Health cert: No health certification is attached yet.' },
  });
  assert.equal(blocked.score, 100);
  assert.equal(blocked.proofPacketReady, false);
  assert.equal(blocked.proofPacketBlocker, 'Release gate: Health cert: No health certification is attached yet.');

  // And a clear gate is not enough below the threshold.
  const low = complete({
    horse: makeHorse({ profileImage: '', medicalTimeline: careTimeline() }),
    documents: [transferFile()],
  });
  assert.equal(low.proofPacketReady, false);
  assert.match(low.proofPacketBlocker ?? '', /Reach 85/);

  assert.equal(complete().proofPacketReady, true);
});

test('the score is computed from the records, not the stored readiness number', () => {
  const readiness = buildSaleReadinessScore({
    horse: makeHorse({
      profileImage: '',
      readiness: { score: 100, blockers: [], packetStatus: 'Ready' },
    }),
    documents: [],
    receipts: [],
    releaseGate: gateClear,
    now: NOW,
  });

  assert.equal(readiness.score, 20, 'identity only — the stored 100 is ignored');
  assert.equal(readiness.proofPacketReady, false);
});

test('archived documents and other horses’ documents do not count', () => {
  const readiness = complete({
    documents: [
      doc('Coggins', { state: 'Archived', entities: { examDate: '2026-03-01' } }),
      doc('Transfer Packet', { horseId: 'someone-else' }),
    ],
  });

  assert.equal(readiness.cogginsCurrent, false);
  assert.equal(readiness.components.find((c) => c.key === 'transfer')?.earned, 0);
});

test('actions are ordered by what they are worth and the top three are offered', () => {
  const readiness = buildSaleReadinessScore({
    horse: makeHorse({ profileImage: '', microchipId: '' }),
    documents: [],
    receipts: [],
    releaseGate: gateClear,
    now: NOW,
  });

  const gains = readiness.actions.map((action) => action.gain);
  assert.deepEqual(
    gains,
    [...gains].sort((left, right) => right - left),
  );
  assert.equal(readiness.topActions.length, 3);
  assert.ok(readiness.actions.every((action) => action.reach <= 100 && action.reach > readiness.score));
});

test('an annual renewal waiting in review asks for approval, not another upload', () => {
  const readiness = complete({
    documents: [
      doc('Coggins', { entities: { examDate: '2025-05-01' } }), // last year's, reviewed and stale
      doc('Coggins', { state: 'Needs Review', entities: { examDate: '2026-06-02' } }), // this year's, pending
      transferFile(),
    ],
  });

  assert.equal(readiness.cogginsCurrent, false);
  assert.equal(readiness.actions[0]?.label, 'Approve the Coggins in review');
  assert.equal(readiness.actions[0]?.target, 'review-documents');
  assert.match(readiness.components.find((c) => c.key === 'coggins')?.detail ?? '', /waiting in review/);

  // A pending Coggins with no usable date would not help once approved.
  const undated = complete({
    documents: [doc('Coggins', { state: 'Needs Review', entities: {} }), transferFile()],
  });
  assert.equal(undated.actions[0]?.label, 'Add a current Coggins');
});

test('each ownership action claims only what its own step earns', () => {
  const ownershipAction = (record?: OwnershipRecord) => {
    const readiness = complete({ ownershipRecord: record });
    const action = readiness.actions.find((entry) => entry.key === 'ownership');
    const earned = readiness.components.find((c) => c.key === 'ownership')?.earned ?? 0;
    return { action, earned };
  };

  // Verifying proofs on a transfer that is not Clear stops at the uncleared cap.
  const pending = ownershipAction(ownership(2, 'Pending Signatures'));
  assert.equal(pending.action?.label, 'Review 2 ownership proofs');
  assert.equal(pending.action?.gain, 4.5, '7.5 → the 12 cap, not → 15');
  assert.equal(
    ownershipAction(ownership(4, 'Pending Signatures')).earned,
    pending.earned + (pending.action?.gain ?? 0),
    'doing exactly what the action says lands on the score it promised',
  );

  // On a Clear transfer, verifying the rest earns everything left.
  assert.equal(ownershipAction(ownership(2, 'Clear')).action?.gain, 7.5);
  assert.equal(ownershipAction(ownership(4, 'AQHA Review')).action?.gain, 3);

  // With no record, the action names the whole path to the full 15.
  const missing = ownershipAction(undefined).action;
  assert.equal(missing?.gain, 15);
  assert.match(missing?.label ?? '', /review its sources and clear the transfer/);

  // When verifying alone would earn nothing more, the action includes clearing.
  const five = ownership(4, 'Pending Signatures');
  five.proofRequirements = [
    ...five.proofRequirements!,
    { id: 'proof-extra', kind: 'supporting', label: 'Brand inspection', status: 'missing' },
  ] as OwnershipProofRequirement[];
  const capped = ownershipAction(five);
  assert.equal(capped.earned, 12);
  assert.equal(capped.action?.label, 'Review 1 ownership proof and mark the transfer Clear');
  assert.equal(capped.action?.gain, 3);
});

test('roster views show document actions without a score, and a private listing says what to set', async () => {
  // Horses.tsx and the release gate sit behind the Vite alias, so their call
  // sites are pinned from source.
  const horses = await readFile('src/routes/Horses.tsx', 'utf8');
  assert.doesNotMatch(horses, /packet\.score|saleReadinessById|buildSaleReadinessScore|Sale readiness|formatPercent/);
  assert.match(horses, /actions\[0\]\?\.action/, 'quick review uses the first open action');
  assert.match(horses, /to=\{nextAction\.path\}/, 'card offers the contextual document action');
  assert.match(horses, /documentActionsById\.get\(horse\.id\)\?\.\[0\]\?\.action/, 'table identifies the same action');

  const gate = await readFile('src/lib/buyerPacketReleaseGate.ts', 'utf8');
  assert.match(gate, /buyerProfileStatus === 'Private'\) \{\s*blockers\.push\(PRIVATE_LISTING_BLOCKER\)/);
  assert.match(gate, /PRIVATE_LISTING_BLOCKER =\s*'Listing: [^']*asking price[^']*'/);
});

test('the profile offers current record actions without displaying scores or stored blockers', async () => {
  const fresh = complete({ documents: [], horse: cared([]), ownershipRecord: undefined });
  const top = fresh.topActions[0]!;
  assert.equal(readinessNextStep(fresh, 'COPPER CANYON'), `${top.label} to reach ${top.reach}`);

  const blocked = complete({ releaseGate: { allowed: false, nextAction: 'Health cert: Attach one.' } });
  assert.equal(readinessNextStep(blocked, 'COPPER CANYON'), 'Release gate: Health cert: Attach one.');

  const ready = complete();
  assert.equal(readinessNextStep(ready, 'COPPER CANYON'), "Generate COPPER CANYON's proof packet");

  // The stored blockers are seeded at creation and never cleared, so a
  // complete horse would still read "Registration not verified".
  const profile = await readFile('src/routes/AnimalProfile.tsx', 'utf8');
  assert.match(profile, /readiness=\{saleReadiness\}/);
  assert.doesNotMatch(profile, /readinessNextStep|identity\.percent|saleReadiness\.score/);
  assert.doesNotMatch(profile, /animal\.readiness\?\.blockers/);
});

test('"every record is in place" is said only when every record is', async () => {
  // At 85 the packet can go out, but Care records at 0 of 15 is not "every record".
  const noCare = complete({ horse: cared([]) });
  assert.equal(noCare.score, 85);
  assert.equal(noCare.proofPacketReady, true);
  const headline = readinessHeadline(noCare);
  assert.doesNotMatch(headline.title, /Every record/);
  assert.equal(headline.label, 'Ready for a proof packet');
  assert.match(headline.title, /Log a deworming and a dental float to reach 100/);

  assert.deepEqual(readinessHeadline(complete()), {
    label: 'Ready for buyers',
    title: 'Every record a buyer checks is in place.',
  });

  const card = await readFile('src/components/SaleReadinessCard.tsx', 'utf8');
  assert.match(card, /readiness\.actions\.map/);
  assert.doesNotMatch(card, /readinessHeadline|readiness\.score|action\.reach|ProgressRing|ProgressBar/);
  assert.doesNotMatch(card, /Every record a buyer checks/);
});

test('a readiness step the current role cannot finish is shown as such', async () => {
  // Each target carries the capability its destination enforces.
  assert.deepEqual(READINESS_ACTION_CAPABILITY, {
    'edit-horse': 'editHorse',
    'upload-document': 'uploadDocuments',
    'review-documents': 'reviewDocuments',
    // Waiting on a file still being read ends in approving it.
    'processing-documents': 'reviewDocuments',
    'add-photo': 'uploadMedia',
    // Care is a health record now (audit F06), so it takes manageMedical.
    care: 'manageMedical',
    ownership: 'manageOwnership',
  });
  const can = (role: Parameters<typeof hasRoleCapability>[0], target: keyof typeof READINESS_ACTION_CAPABILITY) =>
    hasRoleCapability(role, READINESS_ACTION_CAPABILITY[target]);
  assert.equal(can('Sales Lead', 'care'), false, 'a Sales Lead cannot log a health record');
  assert.equal(can('Medical Lead', 'care'), true, 'the Medical Lead can close the care gap');
  assert.equal(can('Ranch Manager', 'review-documents'), false, 'a Ranch Manager cannot approve documents');
  assert.equal(can('Ranch Manager', 'care'), true);
  for (const target of Object.keys(READINESS_ACTION_CAPABILITY) as Array<keyof typeof READINESS_ACTION_CAPABILITY>) {
    assert.equal(can('Admin', target), true, `Admin can ${target}`);
  }

  const card = await readFile('src/components/SaleReadinessCard.tsx', 'utf8');
  assert.match(card, /hasRoleCapability\(currentRole, READINESS_ACTION_CAPABILITY\[action\.target\]\)/);
  assert.match(card, /disabled=\{!allowed\(action\)/);
  // The care step opens a health record of the right type, never an expense:
  // logging a receipt could not close a care gap (audit F06).
  assert.match(
    card,
    /case 'care':[\s\S]*?openQuickCreate\(\{ action: 'Add Health Record', horseId, medicalType: action\.careType \?\? 'Deworming' \}\);/,
  );
  assert.doesNotMatch(card, /\/expenses\?log=/);
  const flows = await readFile('src/components/saas/flows.tsx', 'utf8');
  assert.match(flows, /MEDICAL_EVENT_TYPES\.find\(\(type\) => type === request\.medicalType\)/);
});

test('the profile header says "for sale" from the listing, not the stored score', async () => {
  const sale = (fields: Partial<HorseRecord['sale']>) =>
    ({
      sale: { askPrice: 0, listingState: 'Private', watchlistCount: 0, inquiryCount: 0, ...fields },
    }) as Pick<HorseRecord, 'sale'>;
  assert.equal(hasActiveListing(sale({})), false);
  assert.equal(hasActiveListing(sale({ askPrice: 18500 })), true);
  assert.equal(hasActiveListing(sale({ listingState: 'Market Ready' })), true);
  assert.equal(hasActiveListing(sale({ inquiryCount: 2 })), true);

  const profile = await readFile('src/routes/AnimalProfile.tsx', 'utf8');
  assert.match(profile, /const forSale =[^;]*hasActiveListing\(animal\)/);
  assert.doesNotMatch(profile, /animal\.readiness\?\.score/, 'the stored score decides nothing on this page');
  // Nor the stored packet status: it is seeded at creation and not kept in
  // step, so a row reading it could say "Needs Transfer Docs" beside a card
  // saying the packet is ready.
  assert.doesNotMatch(profile, /readiness\?\.packetStatus/, 'packet status comes from the computed score');
});

test('a file still being read is waited on, not offered for approval', () => {
  // Documents puts only Needs Review and Matched papers in its review queue;
  // a Queued one sits under Processing with nothing to approve yet.
  const queuedTransfer = complete({ documents: [currentCoggins(), doc('Transfer Packet', { state: 'Queued' })] });
  const transfer = queuedTransfer.actions.find((action) => action.key === 'transfer');
  assert.equal(transfer?.label, 'Let the transfer file finish reading, then approve it');
  assert.doesNotMatch(transfer?.label ?? '', /^Approve/);
  assert.match(queuedTransfer.components.find((c) => c.key === 'transfer')?.detail ?? '', /still being read/);

  const queuedCoggins = complete({
    documents: [doc('Coggins', { state: 'Queued', entities: { examDate: '2026-06-02' } }), transferFile()],
  });
  assert.equal(queuedCoggins.actions[0]?.label, 'Let the Coggins finish reading, then approve it');
  assert.match(queuedCoggins.components.find((c) => c.key === 'coggins')?.detail ?? '', /still being read/);

  // Not read yet, so no exam date yet: still worth waiting for.
  const unreadCoggins = complete({ documents: [doc('Coggins', { state: 'Queued', entities: {} }), transferFile()] });
  assert.equal(unreadCoggins.actions[0]?.label, 'Let the Coggins finish reading, then approve it');

  // Last year's reviewed Coggins beside this year's upload still being read: wait, don't re-upload.
  const renewalReading = complete({
    documents: [
      doc('Coggins', { entities: { examDate: '2025-05-01' } }),
      doc('Coggins', { state: 'Queued', entities: {} }),
      transferFile(),
    ],
  });
  assert.equal(renewalReading.actions[0]?.label, 'Let the Coggins finish reading, then approve it');

  // A paper that can be approved wins over one still being read.
  const both = complete({
    documents: [
      currentCoggins(),
      doc('Transfer Packet', { state: 'Queued' }),
      doc('Bill of Sale', { state: 'Matched' }),
    ],
  });
  assert.equal(both.actions.find((action) => action.key === 'transfer')?.label, 'Approve the transfer file in review');

  // A queued paper already dated out of the window would not help once read.
  const oldQueued = complete({
    documents: [doc('Coggins', { state: 'Queued', entities: { examDate: '2025-01-01' } }), transferFile()],
  });
  assert.equal(oldQueued.actions[0]?.label, 'Add a current Coggins');
});

test('the card offers approval for exactly the papers the Documents review queue holds', () => {
  // The Documents screen also scores each paper against the roster, which reads these.
  const horse = makeHorse({ barnName: 'Copper', ownerEntity: 'Thunder Horse Ranch LLC' });
  for (const state of ['Queued', 'Needs Review', 'Matched', 'Ready'] as const) {
    const transfer = doc('Transfer Packet', { state });
    const coggins = doc('Coggins', { state, entities: { examDate: '2026-06-02' } });
    const buckets = computeStageBuckets([transfer, coggins], [horse], [], NOW.getTime());
    const readiness = complete({ documents: [transfer, coggins] });
    const approvable = (key: string) =>
      /^Approve/.test(readiness.actions.find((action) => action.key === key)?.label ?? '');

    assert.equal(approvable('transfer'), buckets.reviewQueue.includes(transfer), `transfer, ${state}`);
    assert.equal(approvable('coggins'), buckets.reviewQueue.includes(coggins), `Coggins, ${state}`);
  }
});

test('the Sale Packets page follows the computed verdict, with no second checklist overriding it', async () => {
  // SalePacketStudio sits behind the Vite alias, so it is pinned from source.
  // Its old five-slot list (bill of sale, sale photos, …) is not the release
  // gate: the gate clears a horse with approved registration and transfer
  // papers and no bill of sale, which the packet wizard can draft itself. Left
  // in, that list labelled a gate-cleared horse "Needs Review" and asked for an
  // upload while its profile offered "Generate proof packet".
  const studio = await readFile('src/routes/SalePacketStudio.tsx', 'utf8');
  assert.doesNotMatch(studio, /const REQUIRED = \[/, 'no second requirements list');
  assert.doesNotMatch(studio, /missing\.length/, 'nothing overrides the verdict with missing slots');
  assert.doesNotMatch(
    studio,
    /(?:state|status)\s*[:=]\s*'Needs Review'/,
    'the horse verdict only has two states, even when individual document links route to review',
  );
  assert.match(studio, /const state: 'Ready' \| 'Blocked' = score\.proofPacketReady \? 'Ready' : 'Blocked';/);
  assert.match(studio, /const blockers = score\.proofPacketBlocker \? \[score\.proofPacketBlocker\] : \[\];/);
});

test('a step waiting on a file still being read opens Documents where that file is shown', async () => {
  // Documents opens on Review, and a Queued upload is listed only under
  // Processing, so sending the wait step to plain /documents lands on a
  // screen without the file.
  const queuedTransfer = complete({ documents: [currentCoggins(), doc('Transfer Packet', { state: 'Queued' })] });
  assert.equal(queuedTransfer.actions.find((action) => action.key === 'transfer')?.target, 'processing-documents');
  const queuedCoggins = complete({ documents: [doc('Coggins', { state: 'Queued', entities: {} }), transferFile()] });
  assert.equal(queuedCoggins.actions[0]?.target, 'processing-documents');
  const inReview = complete({ documents: [currentCoggins(), doc('Transfer Packet', { state: 'Needs Review' })] });
  assert.equal(inReview.actions.find((action) => action.key === 'transfer')?.target, 'review-documents');

  // The link the card builds is the stage the Documents page opens on, for every stage.
  for (const { id } of PIPELINE_STAGES) {
    const url = new URL(documentsStageUrl(id), 'https://xbar.test');
    assert.equal(url.pathname, '/documents');
    assert.equal(stageFromParam(url.searchParams.get('stage')), id);
  }
  assert.equal(stageFromParam(null), null);
  assert.equal(stageFromParam('Nonsense'), null, 'an unknown stage opens the default, not a blank tab');

  const card = await readFile('src/components/SaleReadinessCard.tsx', 'utf8');
  assert.match(card, /case 'processing-documents':\s*navigate\(horseDocumentsPath\('Processing'\)\);/);
  assert.match(card, /new URLSearchParams\(\{ horse: horseId, from: 'profile' \}\)/);
  const documents = await readFile('src/routes/Documents.tsx', 'utf8');
  assert.match(documents, /stageFromParam\(searchParams\.get\('stage'\)\)/);
});

test('archiving a reviewed source removes ownership credit and restores the repair action', () => {
  const sources = ownershipSources();
  const params = {
    horse: cared(),
    documents: sources,
    receipts: [],
    ownershipRecord: ownership(4, 'Clear'),
    releaseGate: gateClear,
    now: NOW,
  };
  assert.equal(buildSaleReadinessScore(params).components.find((item) => item.key === 'ownership')?.earned, 15);
  const result = buildSaleReadinessScore({
    ...params,
    documents: sources.map((source) => ({ ...source, state: 'Archived' as const })),
  });
  assert.equal(result.components.find((item) => item.key === 'ownership')?.earned, 0);
  assert.ok(result.actions.some((action) => action.key === 'ownership'));
});

test('packet care repair opens horse health records rather than a purchase form', async () => {
  const { packetReadinessAction } = await import('../src/lib/salePacketGuidance.js');
  const due = complete({ horse: cared([]) }).actions.find((action) => action.target === 'care')!;
  assert.deepEqual(packetReadinessAction(due, 'horse/with space'), {
    label: 'Log health record',
    to: '/medical?horse=horse%2Fwith%20space&type=Deworming',
  });
});

test('each packet care repair preserves its record type through the medical form', async () => {
  const { packetReadinessAction } = await import('../src/lib/salePacketGuidance.js');
  for (const [timeline, expected] of [
    [[], 'Deworming'],
    [[careEvent('Deworming', '2026-06-01')], 'Dental'],
  ] as const) {
    const due = complete({ horse: cared([...timeline]) }).actions.find((action) => action.target === 'care')!;
    const route = new URL(packetReadinessAction(due, 'horse/with space').to, 'https://xbar.test');
    assert.equal(route.searchParams.get('horse'), 'horse/with space');
    assert.equal(route.searchParams.get('type'), expected);
  }
  const medical = await readFile('src/routes/Medical.tsx', 'utf8');
  assert.match(
    medical,
    /useState<MedicalEventType>\(\s*\(\) =>[\s\S]*?medicalEventTypes\.find\(\(type\) => type === searchParams\.get\('type'\)\) \?\? 'Vet visit'/,
  );
  assert.match(medical, /type: eventType/);
});
