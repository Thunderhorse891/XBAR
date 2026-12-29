import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  createEmptyWorkspaceState,
  createHorseRecord,
  restorePersistedState,
  canRestorePersistedState,
} from '../../src/store/xbarStoreHelpers.ts';
import { useXbarStore } from '../../src/store/useXbarStore.ts';
import { buildCareBoardRows } from '../../src/lib/dashboardOps.ts';
import { localIsoDate, addLocalCalendarDays } from '../../src/lib/format.ts';

await new Promise((resolve) => setImmediate(resolve));
useXbarStore.persist.setOptions({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
const horse = createHorseRecord(
  {
    name: 'Synthetic Care Horse',
    barnName: 'Care',
    sex: 'Mare',
    segment: 'Broodmare',
    status: 'Active',
    owner: 'Test',
    ownerEntity: 'Test',
    barn: 'A',
    pasture: 'A',
  },
  createEmptyWorkspaceState().workspaceProfile,
);
const event = (overrides = {}) => ({
  title: 'Deworming administered',
  body: 'Synthetic test record.',
  author: 'Test Staff',
  date: localIsoDate(),
  type: 'Deworming',
  ...overrides,
});
const wormer = (horses, now = new Date()) =>
  buildCareBoardRows(horses, [], [], now)[0].signals.find((signal) => signal.key === 'wormer');
beforeEach(() =>
  useXbarStore.setState({ ...createEmptyWorkspaceState(), currentRole: 'Admin', horses: [structuredClone(horse)] }),
);

test('saving completed care changes care due and survives a supported backup round trip', () => {
  assert.equal(wormer(useXbarStore.getState().horses).status, 'due');
  const result = useXbarStore.getState().addMedicalEvent(horse.id, event());
  assert.equal(result.ok, true);
  const backup = useXbarStore.getState().exportWorkspaceBackup();
  assert.equal(canRestorePersistedState(backup.workspace), true);
  const restored = restorePersistedState(JSON.parse(JSON.stringify(backup.workspace)));
  assert.equal(restored.horses[0].medicalTimeline[0].completionState, 'completed');
  assert.equal(wormer(restored.horses).status, 'clear');
});

test('planned care persists and needs explicit completion even after its date passes', () => {
  const tomorrow = addLocalCalendarDays(new Date(), 1);
  const result = useXbarStore
    .getState()
    .addMedicalEvent(horse.id, event({ date: localIsoDate(tomorrow), completionState: 'planned' }));
  assert.equal(result.ok, true);
  const saved = JSON.parse(JSON.stringify(useXbarStore.getState().horses));
  assert.equal(wormer(saved, addLocalCalendarDays(tomorrow, 1)).status, 'due');
  const update = useXbarStore
    .getState()
    .updateMedicalEvent(horse.id, result.id, { date: localIsoDate(), completionState: 'completed' });
  assert.equal(update.ok, true);
  assert.equal(wormer(useXbarStore.getState().horses).status, 'clear');
});

test('future completed care and invalid dates are rejected without a write', () => {
  for (const date of [localIsoDate(addLocalCalendarDays(new Date(), 1)), '2026-02-30']) {
    const before = JSON.stringify(useXbarStore.getState().horses);
    assert.equal(useXbarStore.getState().addMedicalEvent(horse.id, event({ date })).ok, false);
    assert.equal(JSON.stringify(useXbarStore.getState().horses), before);
  }
});

test('completion updates check existence, permission and the resulting date', () => {
  const result = useXbarStore.getState().addMedicalEvent(horse.id, event({ completionState: 'planned' }));
  const patch = { completionState: 'completed' };
  assert.equal(useXbarStore.getState().updateMedicalEvent(horse.id, 'missing', patch).ok, false);
  useXbarStore.setState({ currentRole: 'Sales Lead' });
  assert.equal(useXbarStore.getState().updateMedicalEvent(horse.id, result.id, patch).ok, false);
  useXbarStore.setState({ currentRole: 'Medical Lead' });
  assert.equal(
    useXbarStore
      .getState()
      .updateMedicalEvent(horse.id, result.id, { ...patch, date: localIsoDate(addLocalCalendarDays(new Date(), 1)) })
      .ok,
    false,
  );
  assert.equal(useXbarStore.getState().updateMedicalEvent(horse.id, result.id, patch).ok, true);
  const before = JSON.stringify(useXbarStore.getState().horses);
  assert.equal(useXbarStore.getState().updateMedicalEvent(horse.id, result.id, { date: '2026-02-30' }).ok, false);
  assert.equal(JSON.stringify(useXbarStore.getState().horses), before);
});

test('deleting care requires medical permission and refuses missing targets', () => {
  const result = useXbarStore.getState().addMedicalEvent(horse.id, event());
  useXbarStore.setState({ currentRole: 'Sales Lead' });
  const before = JSON.stringify(useXbarStore.getState().horses);
  assert.equal(useXbarStore.getState().deleteMedicalEvent(horse.id, result.id).ok, false);
  assert.equal(JSON.stringify(useXbarStore.getState().horses), before);
  useXbarStore.setState({ currentRole: 'Medical Lead' });
  assert.equal(useXbarStore.getState().deleteMedicalEvent(horse.id, result.id).ok, true);
  assert.equal(useXbarStore.getState().deleteMedicalEvent(horse.id, result.id).ok, false);
});

test('confirming planned injury applies the same medical hold and note as completed creation', () => {
  const result = useXbarStore
    .getState()
    .addMedicalEvent(
      horse.id,
      event({ type: 'Injury', body: 'Recorded injury requires review.', completionState: 'planned' }),
    );
  assert.notEqual(useXbarStore.getState().horses[0].status, 'Medical Review');
  assert.equal(
    useXbarStore.getState().updateMedicalEvent(horse.id, result.id, { completionState: 'completed' }).ok,
    true,
  );
  const updated = useXbarStore.getState().horses[0];
  assert.equal(updated.status, 'Medical Review');
  assert.equal(updated.medicalNotes, 'Recorded injury requires review.');
  assert.equal(updated.activity.find((entry) => entry.id === result.id).completionState, 'completed');
});

test('confirming a planned vet visit updates its completed visit date', () => {
  const result = useXbarStore
    .getState()
    .addMedicalEvent(horse.id, event({ type: 'Vet visit', completionState: 'planned' }));
  assert.equal(
    useXbarStore.getState().updateMedicalEvent(horse.id, result.id, { completionState: 'completed' }).ok,
    true,
  );
  assert.equal(useXbarStore.getState().horses[0].lastVetVisit, localIsoDate());
});

const addVisit = (date) =>
  useXbarStore.getState().addMedicalEvent(horse.id, event({ type: 'Vet visit', date, completionState: 'completed' }));

test('deleting the only completed vet visit clears its derived date', () => {
  const visit = addVisit('2026-01-01');
  assert.equal(useXbarStore.getState().deleteMedicalEvent(horse.id, visit.id).ok, true);
  assert.equal(useXbarStore.getState().horses[0].lastVetVisit, '');
});

test('deleting latest completed vet visit restores the most recent remaining completed visit', () => {
  addVisit('2025-12-01');
  const latest = addVisit('2026-01-01');
  useXbarStore
    .getState()
    .addMedicalEvent(horse.id, event({ type: 'Vet visit', date: '2026-02-01', completionState: 'planned' }));
  useXbarStore.getState().deleteMedicalEvent(horse.id, latest.id);
  assert.equal(useXbarStore.getState().horses[0].lastVetVisit, '2025-12-01');
});

test('correcting a completed vet date backwards recomputes the latest visit', () => {
  addVisit('2025-12-01');
  const latest = addVisit('2026-01-01');
  useXbarStore.getState().updateMedicalEvent(horse.id, latest.id, { date: '2025-11-01' });
  assert.equal(useXbarStore.getState().horses[0].lastVetVisit, '2025-12-01');
});

test('changing completed vet evidence to planned or another care type removes the derived visit', () => {
  for (const patch of [{ completionState: 'planned' }, { status: 'Deworming' }]) {
    useXbarStore.setState({ ...createEmptyWorkspaceState(), currentRole: 'Admin', horses: [structuredClone(horse)] });
    const visit = addVisit('2026-01-01');
    useXbarStore.getState().updateMedicalEvent(horse.id, visit.id, patch);
    assert.equal(useXbarStore.getState().horses[0].lastVetVisit, '');
  }
});

test('removing an older visit does not change a separately recorded latest date', () => {
  const visit = addVisit('2026-01-01');
  useXbarStore.setState({ horses: [{ ...useXbarStore.getState().horses[0], lastVetVisit: '2026-02-01' }] });
  useXbarStore.getState().deleteMedicalEvent(horse.id, visit.id);
  assert.equal(useXbarStore.getState().horses[0].lastVetVisit, '2026-02-01');
});

test('same-day surviving vet evidence retains its completed date', () => {
  const visit = addVisit('2026-01-01');
  addVisit('2026-01-01');
  useXbarStore.getState().deleteMedicalEvent(horse.id, visit.id);
  assert.equal(useXbarStore.getState().horses[0].lastVetVisit, '2026-01-01');
});

test('breeding reminders survive backup and require a current, authorized review without asserting an outcome', () => {
  const action = () => useXbarStore.getState();
  const due = localIsoDate();
  const record = { title: 'Call provider', body: 'Check availability', author: 'Test', date: due };
  assert.equal(action().addBreedingEvent(horse.id, { ...record, remindOn: '2026-02-31' }).ok, false);
  const created = action().addBreedingEvent(horse.id, { ...record, remindOn: due });
  assert.equal(created.ok, true);
  const backup = action().exportWorkspaceBackup();
  assert.equal(canRestorePersistedState(backup.workspace), true);
  const restored = restorePersistedState(JSON.parse(JSON.stringify(backup.workspace)));
  assert.equal(restored.horses[0].breedingTimeline[0].remindOn, due);
  const review = (day) => action().reviewBreedingReminder(horse.id, created.id, day);
  assert.equal(review('2001-01-01').ok, false);
  useXbarStore.setState({ currentRole: 'Medical Lead' });
  assert.equal(review(due).ok, false);
  useXbarStore.setState({ currentRole: 'Admin' });
  assert.equal(review(due).ok, true);
  assert.equal(review(due).ok, false);
  const reviewed = action().horses[0].breedingTimeline[0];
  assert.equal(reviewed.reminderReviewedFor, due);
  assert.equal(reviewed.completionState, undefined);
  assert.equal(reviewed.details, undefined);
  assert.equal(action().horses[0].activity[0].reminderReviewedFor, due);
});

test('ambiguous or archived horse ids and duplicate events never receive care or breeding writes', () => {
  const state = () => useXbarStore.getState();
  const visit = addVisit('2026-01-01');
  const active = state().horses[0];
  const archived = { ...active, archive: { id: 'old' } };
  for (const horses of [[active, archived], [archived]]) {
    useXbarStore.setState({ horses });
    assert.equal(state().updateMedicalEvent(horse.id, visit.id, { completionState: 'planned' }).ok, false);
    assert.equal(state().addMedicalEvent(horse.id, event({ type: 'Vet visit' })).ok, false);
    assert.equal(
      state().addBreedingEvent(horse.id, { date: localIsoDate(), title: 'Visit', body: 'Plan', author: 'Owner' }).ok,
      false,
    );
    assert.equal(state().horses, horses);
  }
  useXbarStore.setState({
    horses: [{ ...active, medicalTimeline: [...active.medicalTimeline, ...active.medicalTimeline] }],
  });
  assert.equal(state().updateMedicalEvent(horse.id, visit.id, { completionState: 'planned' }).ok, false);
  useXbarStore.setState({ horses: [active] });
  assert.equal(state().updateMedicalEvent(horse.id, visit.id, { completionState: 'planned' }).ok, true);
  assert.equal(state().auditEvents[0].entityId, visit.id);
});
