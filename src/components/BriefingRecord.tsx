import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { breedingReminderDay } from '@/lib/ranchPriorities';
import { useBriefingSave, observeBriefingSave } from '@/hooks/useBriefingSave';
import { useDayKey } from '@/hooks/useDayKey';
import { formatDateLabel } from '@/lib/format';
import { careDay } from '@/lib/medicalEvidence';
import { getWorkspacePersistReceipt } from '@/lib/workspaceStorage';
import { useCloudStore } from '@/store/useCloudStore';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import type { HorseRecord, TimelineEvent } from '@/types/xbar';
import './briefingRecord.css';

// Deep links are pointers to the current record, never copies of clinical notes.
// If a record is removed or ambiguous, never fall through to the first horse.
export function BriefingRecord({ section }: { section: 'medical' | 'breeding' }) {
  const [params] = useSearchParams();
  const horses = useXbarStore((s) => s.horses);
  const matching = horses.filter((h) => h.id && h.id === params.get('horse'));
  const horse = matching.length === 1 && !matching[0]?.archive ? matching[0] : undefined;
  const timeline = section === 'medical' ? horse?.medicalTimeline : horse?.breedingTimeline;
  const matches = timeline?.filter((e) => e.id && e.id === params.get('event'));
  const event = matches?.length === 1 ? matches[0] : undefined;
  const reminder = event && breedingReminderDay(event);
  return (
    <section className="briefing-record" aria-labelledby="briefing-record-title">
      <Link className="briefing-back" to="/">
        ← Home
      </Link>
      {horse && event ? (
        <>
          <p>
            {section === 'medical' ? 'Health & care' : 'Breeding'} · {horse.name}
          </p>
          <h1 id="briefing-record-title">{event.title}</h1>
          <p>{event.summary}</p>
          <dl>
            <dt>Record date</dt>
            <dd>{eventDay(event.date)}</dd>
            {event.status && (
              <>
                <dt>Type</dt>
                <dd>{event.status}</dd>
              </>
            )}
            {event.owner && (
              <>
                <dt>Recorded by</dt>
                <dd>{event.owner}</dd>
              </>
            )}
            {reminder && (
              <>
                <dt>Reminder</dt>
                <dd>{eventDay(reminder)}</dd>
              </>
            )}
            {event.details && 'followUpDue' in event.details && event.details.followUpDue && (
              <>
                <dt>Follow-up</dt>
                <dd>{eventDay(event.details.followUpDue)}</dd>
              </>
            )}
          </dl>
          <Completion
            section={section}
            key={JSON.stringify([horse.id, event.id, event.date])}
            horse={horse}
            event={event}
          />
          <Link className="briefing-back" to={'/horses/' + encodeURIComponent(horse.id)}>
            Open {horse.name}’s record
          </Link>
        </>
      ) : (
        <>
          <h1 id="briefing-record-title">Record unavailable</h1>
          <p>Return Home to check the latest records for this ranch.</p>
        </>
      )}
    </section>
  );
}

function eventDay(value: string) {
  const day = careDay(value);
  return day ? formatDateLabel(day + 'T12:00:00') : 'Check date';
}

function Completion({
  horse,
  event,
  section,
}: {
  horse: HorseRecord;
  event: TimelineEvent;
  section: 'medical' | 'breeding';
}) {
  const today = useDayKey();
  const medical = section === 'medical';
  const canManage = useCurrentRoleCapability(medical ? 'manageMedical' : 'manageBreeding');
  const day = medical ? careDay(event.date) : breedingReminderDay(event);
  const save = useBriefingSave()(event);
  const [message, setMessage] = useState('');
  const session = useCloudStore((s) => s.session);
  const resolved = medical ? event.completionState === 'completed' : event.reminderReviewedFor === day;
  const actionable =
    day && !resolved && canManage && (!medical || (event.completionState === 'planned' && day <= today));
  if (!medical && !day) return null;

  function complete() {
    const store = useXbarStore.getState();
    const current = store.horses.find((h) => h.id === horse.id && !h.archive);
    if (current !== horse || !actionable || !day || (save && save !== 'device')) {
      setMessage('The plan changed. Reopen it from Home before confirming.');
      return;
    }
    const before = getWorkspacePersistReceipt();
    setMessage('');
    const result = medical
      ? store.updateMedicalEvent(horse.id, event.id, { completionState: 'completed' })
      : store.reviewBreedingReminder(horse.id, event.id, day);
    if (!result.ok) {
      setMessage(result.message);
      return;
    }
    const fresh = useXbarStore.getState().horses.find((h) => h.id === horse.id);
    const latest = (medical ? fresh?.medicalTimeline : fresh?.breedingTimeline)?.find((e) => e.id === event.id);
    if (
      !latest ||
      latest === event ||
      (medical ? latest.completionState !== 'completed' : latest.reminderReviewedFor !== day)
    ) {
      setMessage('Change unconfirmed. Check the record before trying again.');
      return;
    }
    void observeBriefingSave(latest, before);
  }
  let status = medical ? 'Completion unconfirmed.' : 'Reviewing the reminder does not confirm a breeding outcome.';
  if (medical && event.completionState === 'planned')
    status =
      day && day > today ? 'Planned for a future date.' : 'Confirm only if this care took place on the recorded date.';
  if (resolved) status = medical ? 'Recorded as completed.' : 'Reminder reviewed.';
  if (save === 'pending') status = 'Saving on this device…';
  if (save === 'unconfirmed') status = 'Device save not confirmed. Keep XBAR open and check storage before reloading.';
  if (save === 'device' && resolved)
    status =
      (medical ? 'Completion' : 'Review') + ' saved on this device.' + (session ? ' Check Cloud status for sync.' : '');
  return (
    <div className="briefing-confirm">
      <div role="status">{status}</div>
      {message && <p role="alert">{message}</p>}
      {actionable && day && (!save || save === 'device') && (
        <button type="button" className="cat-btn cat-primary" onClick={complete}>
          {medical ? 'Confirm completed on ' + eventDay(day) : 'Mark reminder reviewed'}
        </button>
      )}
    </div>
  );
}
