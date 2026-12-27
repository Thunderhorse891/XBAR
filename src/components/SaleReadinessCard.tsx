import { useNavigate } from 'react-router-dom';
import { ArrowUpRight, FileText } from 'lucide-react';
import { ActionButton, Card } from '@/components/saas';
import { SaleRequirementsPanel } from './SaleRequirementsPanel';
import { useCloudStore } from '@/store/useCloudStore';
import {
  READINESS_ACTION_CAPABILITY,
  type ReadinessAction,
  type SaleReadinessScore,
  readinessHeadline,
} from '@/lib/saleReadinessScore';
import { getCapabilityDeniedMessage, hasRoleCapability } from '@/lib/permissions';
import { documentsStageUrl } from '@/features/documents/pipeline';
import { useUiStore } from '@/store/useUiStore';
import { useHorseRecord, useXbarStore } from '@/store/useXbarStore';

export function SaleReadinessCard({
  horseId,
  readiness,
  onAddPhoto,
  detailed = false,
}: {
  horseId: string;
  readiness: SaleReadinessScore;
  /** Opens the profile's photo picker; absent when this role cannot upload media. */
  onAddPhoto?: () => void;
  detailed?: boolean;
}) {
  const navigate = useNavigate();
  const horse = useHorseRecord(horseId);
  const openQuickCreate = useUiStore((state) => state.openQuickCreate);

  const run = (action: ReadinessAction) => {
    switch (action.target) {
      case 'edit-horse':
        openQuickCreate({ action: 'Edit Horse', horseId });
        return;
      case 'upload-document':
        openQuickCreate({ action: 'Upload Document', horseId });
        return;
      case 'review-documents':
        navigate('/documents?' + new URLSearchParams({ horse: horseId, stage: 'Review', from: 'profile' }));
        return;
      case 'processing-documents':
        navigate(documentsStageUrl('Processing'));
        return;
      case 'add-photo':
        onAddPhoto?.();
        return;
      case 'care':
        // A health record, not an expense: only care given clears the gap (audit F06).
        openQuickCreate({ action: 'Add Health Record', horseId, medicalType: action.careType ?? 'Deworming' });
        return;
      case 'ownership':
        navigate('/ownership');
        return;
    }
  };

  const headline = readinessHeadline(readiness);
  const userId = useCloudStore((state) => state.session?.user.id);
  const workspaceId = useCloudStore((state) => state.workspaceId);
  // A step the current role cannot finish is greyed out and says why, rather
  // than opening a form this role can only read.
  const currentRole = useXbarStore((state) => state.currentRole);
  const allowed = (action: ReadinessAction) =>
    hasRoleCapability(currentRole, READINESS_ACTION_CAPABILITY[action.target]);
  const deniedMessages = [
    ...new Set(
      readiness.topActions
        .filter((action) => !allowed(action))
        .map((action) => getCapabilityDeniedMessage(READINESS_ACTION_CAPABILITY[action.target])),
    ),
  ];

  return (
    <Card
      title={horse ? `Sale paperwork · ${horse.name}` : 'Sale paperwork'}
      subtitle="These checks use seller-reviewed records. XBAR does not independently verify them."
      link={detailed ? 'Open sale packets' : undefined}
      onLink={detailed ? () => navigate('/sale-packets') : undefined}
    >
      {readiness.requirements.error && <p>{headline.title}</p>}
      <SaleRequirementsPanel
        key={JSON.stringify([userId, workspaceId, horseId])}
        horseId={horseId}
        checks={readiness.requirements}
      />
      <details open={detailed}>
        <summary style={{ cursor: 'pointer', paddingBlock: 10 }}>Buyer packet preparation</summary>
        <p>These are XBAR’s packet checks. The sale and pickup rules above are separate.</p>
        {readiness.topActions.length ? (
          <div className="xs-toolbar" style={{ marginTop: 12, flexWrap: 'wrap' }}>
            {readiness.topActions.map((action) => (
              <ActionButton
                key={action.key}
                size="sm"
                icon={<ArrowUpRight size={14} />}
                disabled={!allowed(action) || (action.target === 'add-photo' && !onAddPhoto)}
                onClick={() => run(action)}
              >
                {action.label}
              </ActionButton>
            ))}
          </div>
        ) : null}
        {deniedMessages.length ? (
          <p className="xs-field-hint" style={{ margin: '8px 0 0' }}>
            {deniedMessages.join(' ')} Ask an Admin to take the greyed-out steps.
          </p>
        ) : null}
        <div className="xs-toolbar" style={{ marginTop: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <ActionButton
            variant="primary"
            icon={<FileText size={15} />}
            disabled={!readiness.proofPacketReady}
            onClick={() => navigate(`/sale-packets?horse=${encodeURIComponent(horseId)}`)}
          >
            Generate proof packet
          </ActionButton>
          <span className="xs-field-hint" style={{ margin: 0 }}>
            {readiness.proofPacketBlocker ??
              `Opens the sale packet builder for this horse to review the intended contents.`}
          </span>
        </div>
      </details>
    </Card>
  );
}
