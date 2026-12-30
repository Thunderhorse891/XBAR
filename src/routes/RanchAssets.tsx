import { ASSET_CATEGORIES } from '@/lib/recordOptions';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CommandBrief } from '@/components/CommandBrief';
import { ConfirmActionDialog } from '@/components/ConfirmActionDialog';
import { ContextMenu } from '@/components/ContextMenu';
import { Panel, Pill } from '@/components/app-ui';
import { formatDateLabel } from '@/lib/format';
import { useUiStore } from '@/store/useUiStore';
import { useCurrentRoleCapability, useXbarStore } from '@/store/useXbarStore';
import type { AssetCategory, AssetCondition, AssetStatus, RanchAsset } from '@/types/xbar';
import './RanchAssets.css';

const statuses: AssetStatus[] = ['Available', 'Assigned', 'In Service'];
const conditions: AssetCondition[] = ['Excellent', 'Service Soon', 'Attention Required'];
const assetCategories = ASSET_CATEGORIES;

export default function RanchAssets() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requestedAssetId = params.get('asset');
  const ranchAssets = useXbarStore((state) => state.ranchAssets);
  const addRanchAsset = useXbarStore((state) => state.addRanchAsset);
  const updateAsset = useXbarStore((state) => state.updateAsset);
  const deleteAsset = useXbarStore((state) => state.deleteAsset);
  const pushToast = useUiStore((state) => state.pushToast);
  const canManageAssets = useCurrentRoleCapability('manageAssets');
  const assigned = ranchAssets.filter((asset) => asset.status === 'Assigned');
  const inService = ranchAssets.filter((asset) => asset.status === 'In Service');
  const serviceSoon = ranchAssets.filter((asset) => asset.condition !== 'Excellent');
  const [selectedAssetId, setSelectedAssetId] = useState(requestedAssetId ?? ranchAssets[0]?.id ?? '');
  const [assetQuery, setAssetQuery] = useState('');
  const query = assetQuery.trim().toLowerCase();
  const matches = query
    ? ranchAssets.filter(
        (a) =>
          a.name.toLowerCase().includes(query) ||
          a.category.toLowerCase().includes(query) ||
          a.assignedTo.toLowerCase().includes(query),
      )
    : ranchAssets;
  const [newAsset, setNewAsset] = useState({ name: '', category: 'Equipment' as AssetCategory, location: '' });
  const [newAssetError, setNewAssetError] = useState('');
  const [assetPendingDelete, setAssetPendingDelete] = useState<RanchAsset | null>(null);
  const addAssetFormRef = useRef<HTMLDivElement | null>(null);
  const attentionRequired = ranchAssets.filter((asset) => asset.condition === 'Attention Required');
  const [menuState, setMenuState] = useState<{ assetId: string; x: number; y: number } | null>(null);

  const selectedAsset = ranchAssets.find((asset) => asset.id === selectedAssetId);
  const menuAsset = ranchAssets.find((asset) => asset.id === menuState?.assetId);
  const [form, setForm] = useState({
    status: selectedAsset?.status ?? 'Available',
    condition: selectedAsset?.condition ?? 'Excellent',
    assignedTo: selectedAsset?.assignedTo ?? '',
    location: selectedAsset?.location ?? '',
    nextService: selectedAsset?.nextService ?? '',
    notes: selectedAsset?.notes ?? '',
  });

  const handleAssetSelection = (assetId: string) => {
    const next = new URLSearchParams(params);
    next.set('asset', assetId);
    setParams(next);
    setSelectedAssetId(assetId);
    const asset = useXbarStore.getState().ranchAssets.find((item) => item.id === assetId);
    if (asset) {
      setForm({
        status: asset.status,
        condition: asset.condition,
        assignedTo: asset.assignedTo,
        location: asset.location,
        nextService: asset.nextService,
        notes: asset.notes,
      });
    }
  };

  const appliedRequest = useRef<string | null>(null);
  useEffect(() => {
    if (!requestedAssetId) {
      appliedRequest.current = null;
      return;
    }
    if (appliedRequest.current === requestedAssetId) return;
    const asset = ranchAssets.find((item) => item.id === requestedAssetId);
    setSelectedAssetId(requestedAssetId);
    if (!asset) {
      appliedRequest.current = null;
      setForm({
        status: 'Available',
        condition: 'Excellent',
        assignedTo: '',
        location: '',
        nextService: '',
        notes: '',
      });
      return;
    }
    appliedRequest.current = requestedAssetId;
    setForm({
      status: asset.status,
      condition: asset.condition,
      assignedTo: asset.assignedTo,
      location: asset.location,
      nextService: asset.nextService,
      notes: asset.notes,
    });
  }, [requestedAssetId, ranchAssets]);

  const needsAssignee = form.status === 'Assigned' || form.status === 'In Service';
  const needsDate = form.status === 'In Service' || form.condition !== 'Excellent';
  const handleSave = () => {
    const result = updateAsset(selectedAssetId, form);
    pushToast({
      title: result.ok ? 'Asset updated' : 'Asset update blocked',
      message: result.message,
      tone: result.ok ? 'success' : 'error',
    });
  };

  const menuItems = menuAsset
    ? [
        {
          id: 'select-asset',
          label: 'Select asset',
          onSelect: () => handleAssetSelection(menuAsset.id),
        },
        ...(canManageAssets
          ? [
              {
                id: 'mark-available',
                label: 'Mark available',
                onSelect: () => {
                  const result = updateAsset(menuAsset.id, { status: 'Available' });
                  pushToast({
                    title: result.ok ? 'Asset updated' : 'Asset update blocked',
                    message: result.message,
                    tone: result.ok ? 'success' : 'error',
                  });
                },
              },
            ]
          : []),
        ...(menuAsset.category === 'Medical Kit'
          ? [
              {
                id: 'open-medical',
                label: 'Open medical workspace',
                onSelect: () => navigate('/medical'),
              },
            ]
          : []),
      ]
    : [];

  return (
    <>
      <CommandBrief
        variant="compact"
        eyebrow="Inventory"
        entity="Equipment"
        status={
          !ranchAssets.length
            ? undefined
            : attentionRequired.length
              ? { label: 'Attention required', tone: 'rose' }
              : serviceSoon.length
                ? { label: 'Service due', tone: 'amber' }
                : inService.length
                  ? { label: 'In service', tone: 'steel' }
                  : undefined
        }
        summary={
          !ranchAssets.length && !canManageAssets ? 'No equipment yet. An admin can add the first item.' : undefined
        }
        evidence={
          ranchAssets.length
            ? [
                { label: 'Assets', value: String(ranchAssets.length) },
                { label: 'Assigned', value: String(assigned.length) },
                { label: 'In service', value: String(inService.length) },
                {
                  label: 'Available',
                  value: String(ranchAssets.filter((asset) => asset.status === 'Available').length),
                },
              ]
            : []
        }
        risks={[
          ...attentionRequired
            .slice(0, 2)
            .map((asset) => ({ label: `${asset.name}: attention required`, severity: 'rose' as const })),
          ...serviceSoon
            .filter((asset) => asset.condition === 'Service Soon')
            .slice(0, 2)
            .map((asset) => ({ label: `${asset.name}: service soon`, severity: 'amber' as const })),
        ]}
        nextAction={
          ranchAssets.length
            ? {
                label: 'Add an asset',
                onClick: () => {
                  addAssetFormRef.current?.scrollIntoView({
                    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
                    block: 'center',
                  });
                  addAssetFormRef.current?.querySelector('input')?.focus();
                },
                disabledReason: canManageAssets
                  ? undefined
                  : 'Your role cannot manage equipment. Ask an Admin for access.',
              }
            : undefined
        }
      />

      {requestedAssetId && !ranchAssets.length && <p role="status">This asset is unavailable.</p>}
      {ranchAssets.length > 0 && (
        <div className="dashboard-grid dashboard-grid--primary ranch-assets-layout">
          <Panel title="Equipment list">
            <div style={{ marginBottom: '14px' }}>
              <input
                className="field-input"
                aria-label="Search equipment"
                type="search"
                placeholder="Name, category or assignment"
                value={assetQuery}
                onChange={(e) => setAssetQuery(e.target.value)}
                style={{ maxWidth: '380px' }}
              />
            </div>
            {matches.length ? (
              <div className="table-shell" role="region" aria-label="Asset register" tabIndex={0}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Asset</th>
                      <th>Category</th>
                      <th>Status</th>
                      <th>Condition</th>
                      <th>Assigned to</th>
                      <th>Next service</th>
                    </tr>
                  </thead>
                  <tbody>
                    {matches.map((asset) => (
                      <tr
                        key={asset.id}
                        tabIndex={0}
                        aria-label={`Select ${asset.name}`}
                        title="Press Enter to select. Press Shift+F10 for actions."
                        onClick={() => handleAssetSelection(asset.id)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            handleAssetSelection(asset.id);
                          }
                          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                            event.preventDefault();
                            const bounds = event.currentTarget.getBoundingClientRect();
                            handleAssetSelection(asset.id);
                            setMenuState({ assetId: asset.id, x: bounds.left + 32, y: bounds.top + 32 });
                          }
                        }}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          handleAssetSelection(asset.id);
                          setMenuState({ assetId: asset.id, x: event.clientX, y: event.clientY });
                        }}
                        className={`${asset.id === selectedAssetId ? 'table-row--selected ' : ''}table-row--interactive`.trim()}
                      >
                        <td>{asset.name}</td>
                        <td>{asset.category}</td>
                        <td>{asset.status}</td>
                        <td>
                          <Pill
                            tone={
                              asset.condition === 'Attention Required'
                                ? 'rose'
                                : asset.condition === 'Service Soon'
                                  ? 'amber'
                                  : 'emerald'
                            }
                          >
                            {asset.condition}
                          </Pill>
                        </td>
                        <td>{asset.assignedTo}</td>
                        <td>{formatDateLabel(asset.nextService)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <button className="button button--ghost" type="button" onClick={() => setAssetQuery('')}>
                No matches · Clear search
              </button>
            )}
          </Panel>

          <Panel title="Assignment and service">
            {!selectedAsset ? <p role="status">This asset is unavailable. Select an existing asset to edit.</p> : null}
            <div className="form-grid form-grid--tight">
              <label className="field-stack">
                <span className="field-label">Asset</span>
                <select
                  className="field-input"
                  value={selectedAsset?.id ?? ''}
                  onChange={(event) => handleAssetSelection(event.target.value)}
                  disabled={!canManageAssets}
                >
                  {!selectedAsset && (
                    <option value="" disabled>
                      Select an asset
                    </option>
                  )}
                  {ranchAssets.map((asset) => (
                    <option key={asset.id} value={asset.id}>
                      {asset.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field-stack">
                <span className="field-label">Status</span>
                <select
                  className="field-input"
                  value={form.status}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, status: event.target.value as AssetStatus }))
                  }
                  disabled={!canManageAssets}
                >
                  {statuses.map((status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field-stack">
                <span className="field-label">Condition</span>
                <select
                  className="field-input"
                  value={form.condition}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, condition: event.target.value as AssetCondition }))
                  }
                  disabled={!canManageAssets}
                >
                  {conditions.map((condition) => (
                    <option key={condition} value={condition}>
                      {condition}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field-stack">
                <span className="field-label">Assigned to{needsAssignee && <span aria-hidden="true"> *</span>}</span>
                <input
                  className="field-input"
                  required={needsAssignee}
                  value={form.assignedTo}
                  onChange={(event) => setForm((current) => ({ ...current, assignedTo: event.target.value }))}
                  disabled={!canManageAssets}
                />
              </label>
              <label className="field-stack">
                <span className="field-label">
                  Location<span aria-hidden="true"> *</span>
                </span>
                <input
                  className="field-input"
                  required
                  value={form.location}
                  onChange={(event) => setForm((current) => ({ ...current, location: event.target.value }))}
                  disabled={!canManageAssets}
                />
              </label>
              <label className="field-stack">
                <span className="field-label">Next service{needsDate && <span aria-hidden="true"> *</span>}</span>
                <input
                  className="field-input"
                  type="date"
                  required={needsDate}
                  value={form.nextService}
                  onChange={(event) => setForm((current) => ({ ...current, nextService: event.target.value }))}
                  disabled={!canManageAssets}
                />
              </label>
              <label className="field-stack field-stack--wide">
                <span className="field-label">Notes</span>
                <textarea
                  className="field-textarea"
                  rows={4}
                  value={form.notes}
                  onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))}
                  disabled={!canManageAssets}
                />
              </label>
            </div>
            <div className="inline-actions">
              <button
                className="button button--primary button--compact"
                type="button"
                onClick={handleSave}
                disabled={!canManageAssets || !selectedAsset}
              >
                Save asset changes
              </button>
              <button
                className="button button--ghost button--compact"
                type="button"
                style={{ color: 'var(--rose)', borderColor: 'rgba(191,64,64,0.3)' }}
                onClick={() => {
                  if (selectedAsset) setAssetPendingDelete(selectedAsset);
                }}
                disabled={!canManageAssets || !selectedAssetId}
              >
                Delete asset
              </button>
            </div>
          </Panel>
        </div>
      )}

      {canManageAssets && (
        <div ref={addAssetFormRef}>
          <Panel title="New asset">
            <div className="form-grid form-grid--tight">
              <label className="field-stack field-stack--wide">
                <span className="field-label">Asset name</span>
                <input
                  className="field-input"
                  value={newAsset.name}
                  onChange={(e) => {
                    setNewAsset((f) => ({ ...f, name: e.target.value }));
                    setNewAssetError('');
                  }}
                  placeholder="e.g. Western Saddle #3"
                  disabled={!canManageAssets}
                />
              </label>
              <label className="field-stack">
                <span className="field-label">Category</span>
                <select
                  className="field-input"
                  value={newAsset.category}
                  onChange={(e) => setNewAsset((f) => ({ ...f, category: e.target.value as AssetCategory }))}
                  disabled={!canManageAssets}
                >
                  {assetCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field-stack">
                <span className="field-label">Location</span>
                <input
                  className="field-input"
                  value={newAsset.location}
                  onChange={(e) => setNewAsset((f) => ({ ...f, location: e.target.value }))}
                  placeholder="e.g. Tack room"
                  disabled={!canManageAssets}
                />
              </label>
            </div>
            {newAssetError ? <div className="field-error">{newAssetError}</div> : null}
            <div className="inline-actions">
              <button
                className="button button--primary button--compact"
                type="button"
                disabled={!canManageAssets}
                onClick={() => {
                  if (!newAsset.name.trim()) {
                    setNewAssetError('Asset name is required.');
                    return;
                  }
                  const result = addRanchAsset(newAsset);
                  pushToast({
                    title: result.ok ? 'Asset added' : 'Add blocked',
                    message: result.message,
                    tone: result.ok ? 'success' : 'error',
                  });
                  if (result.ok) {
                    setNewAsset({ name: '', category: 'Equipment', location: '' });
                    setNewAssetError('');
                    if (result.id) handleAssetSelection(result.id);
                  }
                }}
              >
                Add asset
              </button>
            </div>
          </Panel>
        </div>
      )}

      <ConfirmActionDialog
        open={Boolean(assetPendingDelete)}
        tone="danger"
        title={`Delete asset — ${assetPendingDelete?.name ?? ''}`}
        consequences={[
          `${assetPendingDelete?.name ?? 'This asset'} is removed from the equipment registry.`,
          'Assignment and service history for this asset are no longer tracked.',
          'The deletion is written to the audit log.',
          'This cannot be undone.',
        ]}
        requireText={assetPendingDelete?.name ?? ''}
        confirmLabel="Delete asset"
        onCancel={() => setAssetPendingDelete(null)}
        onConfirm={() => {
          if (!assetPendingDelete) return;
          const result = deleteAsset(assetPendingDelete.id);
          pushToast({
            title: result.ok ? 'Asset removed' : 'Remove blocked',
            message: result.message,
            tone: result.ok ? 'warning' : 'error',
          });
          if (result.ok && selectedAssetId === assetPendingDelete.id) setSelectedAssetId('');
          setAssetPendingDelete(null);
        }}
      />

      <ContextMenu
        open={Boolean(menuAsset)}
        x={menuState?.x ?? 0}
        y={menuState?.y ?? 0}
        items={menuItems}
        onClose={() => setMenuState(null)}
      />
    </>
  );
}
