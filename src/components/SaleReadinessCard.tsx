import { useNavigate } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import { ActionButton, Card } from '@/components/saas';
import { READINESS_ACTION_CAPABILITY, type ReadinessAction, type SaleReadinessScore } from '@/lib/saleReadinessScore';
import { getCapabilityDeniedMessage, hasRoleCapability } from '@/lib/permissions';
import { documentsStageUrl } from '@/features/documents/pipeline';
import { useUiStore } from '@/store/useUiStore';
import { useXbarStore } from '@/store/useXbarStore';

// Keep the same role-aware record actions. A points total would imply a verdict on the horse.
export function SaleReadinessCard({
  horseId,
  readiness,
  onAddPhoto,
}: {
  horseId: string;
  readiness: SaleReadinessScore;
  /** Opens the profile's photo picker; absent when this role cannot upload media. */
  onAddPhoto?: () => void;
}) {
  const navigate = useNavigate();
  const openQuickCreate = useUiStore((state) => state.openQuickCreate);

  const horseDocumentsPath = (stage: 'Review' | 'Processing') =>
    `${documentsStageUrl(stage)}&${new URLSearchParams({ horse: horseId, from: 'profile' })}`;

  const run = (action: ReadinessAction) => {
    switch (action.target) {
      case 'edit-horse':
        openQuickCreate({ action: 'Edit Horse', horseId });
        return;
      case 'upload-document':
        openQuickCreate({ action: 'Upload Document', horseId });
        return;
      case 'review-documents':
        navigate(horseDocumentsPath('Review'));
        return;
      case 'processing-documents':
        navigate(horseDocumentsPath('Processing'));
        return;
      case 'add-photo':
        onAddPhoto?.();
        return;
      case 'care':
        // A health record, not an expense: only care given clears the gap (audit F06).
        openQuickCreate({ action: 'Add Health Record', horseId, medicalType: action.careType ?? 'Deworming' });
        return;
      case 'ownership':
        navigate(`/ownership?horse=${encodeURIComponent(horseId)}`);
        return;
    }
  };

  // A step the current role cannot finish is greyed out and says why, rather
  // than opening a form this role can only read.
  const currentRole = useXbarStore((state) => state.currentRole);
  const allowed = (action: ReadinessAction) =>
    hasRoleCapability(currentRole, READINESS_ACTION_CAPABILITY[action.target]);
  const deniedMessages = [
    ...new Set(
      readiness.actions
        .filter((action) => !allowed(action))
        .map((action) => getCapabilityDeniedMessage(READINESS_ACTION_CAPABILITY[action.target])),
    ),
  ];

  if (!readiness.actions.length) return null;
  return (
    <Card title="Record tasks">
      <div className="horse-task-list">
        {readiness.actions.map((action) => (
          <ActionButton
            key={action.key}
            icon={<ArrowUpRight size={16} aria-hidden="true" />}
            disabled={!allowed(action) || (action.target === 'add-photo' && !onAddPhoto)}
            onClick={() => run(action)}
          >
            {action.label}
          </ActionButton>
        ))}
      </div>
      {deniedMessages.length ? <p className="xs-field-hint">{deniedMessages.join(' ')}</p> : null}
    </Card>
  );
}
