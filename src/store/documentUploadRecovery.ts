import { hasRoleCapability } from '@/lib/permissions';
import { documentIntakeGate } from '@/lib/subscriptionGates';
import { fingerprintDocument } from '@/lib/documentDuplicates';
import { buildDocumentStoragePath } from '@/lib/documentStoragePath';
import { finishPendingDocument, listLocalFiles, readLocalFile } from '@/lib/localFileVault';
import {
  loadWorkspaceStorageBytes,
  uploadDocumentAssetToCloud,
  waitForUploadedRecordReferences,
} from '@/lib/cloudWorkspace';
import { buildDocumentRecord } from '@/lib/xbarRuntime';
import { readRecordsOwner } from '@/lib/recordsOwner';
import { workspaceWriteBlockReason } from '@/lib/workspaceWriteGate';
import { useCloudStore } from '@/store/useCloudStore';
import { normalizeUsage } from '@/store/xbarStoreHelpers';
import type { ActionResult, XbarStore } from '@/store/xbarStoreTypes';
import type { DocumentRecord } from '@/types/xbar';

export async function pendingDocuments(userId: string, workspaceId: string) {
  if (!userId || !workspaceId) return [];
  return (await listLocalFiles()).filter(
    (entry) => entry.workspaceId === workspaceId && entry.pendingUpload?.userId === userId,
  );
}

/**
 * Runs on the same serial queue as a new intake. A missing row means the
 * interruption was before the intake committed. Recover that file into manual
 * review; never replay a batch's horse creation or a seller's review decisions.
 */
export async function recoverDocument(
  key: string,
  get: () => XbarStore,
  set: (change: Partial<XbarStore>) => void,
): Promise<ActionResult> {
  const failed = (message: string) => ({ ok: false, warning: true, cloudSaved: false, message });
  try {
    const entry = await readLocalFile(key);
    const pending = entry?.pendingUpload;
    if (!entry?.workspaceId || !pending?.userId || !pending.documentId || entry.generated) {
      return failed(
        'No pending original was found in this browser. Check the original device and the document library.',
      );
    }
    const { userId, documentId, horseId, source, uploadedBy } = pending;
    const identity = { userId, workspaceId: entry.workspaceId };
    const path = buildDocumentStoragePath({
      workspaceId: entry.workspaceId,
      horseId,
      objectId: documentId,
      originalFileName: entry.name,
    });
    const find = () => get().documents.find((d) => d.id === documentId);
    const initial = find();
    const canContinue = () => {
      const cloud = useCloudStore.getState();
      const current = find();
      const owner = readRecordsOwner();
      return (
        path &&
        cloud.session?.user.id === userId &&
        cloud.workspaceId === entry.workspaceId &&
        cloud.status === 'signed-in' &&
        owner === entry.workspaceId &&
        !workspaceWriteBlockReason(cloud, owner) &&
        hasRoleCapability(cloud.workspaceRole, 'uploadDocuments') &&
        hasRoleCapability(get().currentRole, 'uploadDocuments') &&
        get().documents.filter((d) => d.id === documentId).length === (initial ? 1 : 0) &&
        current?.state !== 'Archived' &&
        !current?.fileUrl &&
        (!current ||
          (current.contentSha256 === initial?.contentSha256 &&
            (current.storagePath ? current.storagePath === path : current.localFileKey === key))) &&
        (current?.state !== 'Ready' ||
          current.storagePath ||
          (hasRoleCapability(cloud.workspaceRole, 'reviewDocuments') &&
            hasRoleCapability(get().currentRole, 'reviewDocuments')))
      );
    };
    const blocked = 'Reopen the original ranch with upload access and check the document before retrying.';
    if (!canContinue()) return failed(blocked);
    const file = new File([entry.blob], entry.name, { type: entry.type });
    let draft: DocumentRecord | undefined;
    if (initial) {
      if (!initial.contentSha256 || (await fingerprintDocument(file)) !== initial.contentSha256)
        return failed('This copy does not match the document. Check the original before retrying.');
    } else {
      const count = get().documents.filter((d) => d.state !== 'Archived').length;
      const limit = documentIntakeGate(get().subscription, count, 1);
      if (limit) return failed(limit);
      const extracted = await buildDocumentRecord({
        file,
        source,
        uploadedBy,
        selectedHorse: get().horses.find((h) => h.id === horseId),
        horses: get().horses,
        existingDocuments: get().documents,
      });
      draft = {
        ...extracted,
        id: documentId,
        fileName: entry.name,
        mimeType: entry.type,
        state: 'Needs Review',
        summary: 'Recovered after an interruption. Check this original and its horse before approving.',
      };
    }

    if (!initial?.storagePath) {
      const total = await loadWorkspaceStorageBytes();
      if (
        total + useCloudStore.getState().stagedStorageBytes + entry.size >
        get().subscription.usage.storageLimitGb * 1024 ** 3
      )
        return failed('Storage limit reached. The original is still on this device.');
    }
    if (!canContinue()) return failed(blocked);
    const asset = await uploadDocumentAssetToCloud({
      file,
      horseId,
      documentId,
      expectedIdentity: identity,
      reconcile: true,
    });
    if (!asset || !canContinue() || asset.storagePath !== path)
      return failed('The original could not be confirmed. Check your connection and retry from this device.');

    // Only patch storage fields on an existing row. Review edits made while
    // the network request was in flight must survive.
    const current = find();
    if (!current?.storagePath) {
      const restored = {
        ...(current ?? draft!),
        storagePath: path,
        fileSizeBytes: entry.size,
        localFileKey: undefined,
      };
      const documents = current
        ? get().documents.map((d) => (d.id === documentId ? restored : d))
        : [restored, ...get().documents];
      const subscription = get().subscription;
      useCloudStore.getState().noteStagedStorageBytes(entry.size);
      set({
        documents,
        subscription: {
          ...subscription,
          usage: {
            ...subscription.usage,
            documentsProcessed: documents.filter((d) => d.state !== 'Archived').length,
            storageUsedGb: normalizeUsage(subscription.usage.storageUsedGb + entry.size / 1024 ** 3),
          },
        },
      });
    }
    const confirmed = await waitForUploadedRecordReferences({
      identity,
      kind: 'documents',
      records: [{ id: documentId, storagePath: path }],
    });
    if (!confirmed || find()?.storagePath !== path || find()?.state === 'Archived')
      return failed(
        'The original matched, but the cloud record is pending. Check Cloud status, then retry confirmation.',
      );
    await finishPendingDocument(key, identity.workspaceId, userId, documentId);
    return { ok: true, cloudSaved: true, id: documentId, message: 'Original file and cloud record confirmed.' };
  } catch {
    return failed('Could not confirm this file. Reconnect and retry without picking the file again.');
  }
}
