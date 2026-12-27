import type {
  AuditAction,
  AuditEntityType,
  AuditEvent,
  BreedingEconomics,
  BuyerRoomEvent,
  DocumentRecord,
  ReviewedDates,
  ExpenseReceipt,
  HorseNote,
  HorseRecord,
  IntakeBatch,
  MedicalEventType,
  OwnershipRecord,
  OwnershipStake,
  RanchAsset,
  RoleWorkspace,
  SaleCredentialSeal,
  SalePacketBuild,
  SalesLead,
  SharedAccessSnapshot,
  SharedChannel,
  SharedListingRecord,
  SubscriptionProfile,
  SubscriptionTier,
  TimelineEvent,
  UserRole,
  WorkspaceAccessRole,
  WorkspaceInvitationRecord,
  WorkspaceMemberRecord,
  WorkspaceProfile,
} from '@/types/xbar';
import type {
  AssetPatch,
  DocumentIntakeInput,
  ExpenseReceiptInput,
  LeadInput,
  LocationPatch,
  MediaUploadInput,
  NewHorseInput,
} from '@/store/xbarStoreLogic';

export type DocumentFileProgress = {
  id: string;
  name: string;
  status:
    'Preparing' | 'Uploading' | 'Checking saved file' | 'Saved' | 'Only on this device' | 'Retry' | 'Record pending';
  review?: DocumentRecord['state'];
};
export type ActionResult = {
  files?: DocumentFileProgress[];
  ok: boolean;
  message: string;
  /** Records were retained, but original files or their cloud references need attention. */
  warning?: boolean;
  /** True only after original-file Storage acknowledgement and scoped relational readback. */
  cloudSaved?: boolean;
  id?: string;
  createdHorseIds?: string[];
  duplicateCount?: number;
  /** Unassigned sources still needing review after automatic creation and matching. */
  heldForReviewCount?: number;
};

export type HorsePatch = Partial<
  Pick<
    HorseRecord,
    | 'name'
    | 'barnName'
    | 'breed'
    | 'color'
    | 'sex'
    | 'foaledOn'
    | 'registrationNumber'
    | 'registry'
    | 'aqhaNumber'
    | 'owner'
    | 'ownerEntity'
    | 'segment'
    | 'status'
    | 'costBasis'
    | 'microchipId'
    | 'markings'
  >
> & { askPrice?: number; sire?: string; dam?: string };

export type DocumentIntakeProgress = {
  retryKey?: string;
  files?: DocumentFileProgress[];
  processed: number;
  total: number;
  phase: string;
};

export type XbarStore = {
  currentRole: WorkspaceAccessRole;
  horses: HorseRecord[];
  documents: DocumentRecord[];
  intakeBatches: IntakeBatch[];
  // Live progress for an in-flight document intake (on-device OCR of a batch).
  // null when no intake is running.
  documentIntakeProgress: DocumentIntakeProgress | null;
  ownershipRecords: OwnershipRecord[];
  auditEvents: AuditEvent[];
  salePacketBuilds: SalePacketBuild[];
  buyerRoomEvents: BuyerRoomEvent[];
  expenseReceipts: ExpenseReceipt[];
  ranchAssets: RanchAsset[];
  subscription: SubscriptionProfile;
  roleWorkspaces: RoleWorkspace[];
  salesLeads: SalesLead[];
  sharedListings: SharedListingRecord[];
  sharedAccess: SharedAccessSnapshot;
  workspaceMembers: WorkspaceMemberRecord[];
  workspaceInvitations: WorkspaceInvitationRecord[];
  workspaceProfile: WorkspaceProfile;
  setCurrentRole: (role: WorkspaceAccessRole) => void;
  /** Reset every workspace data slice back to the empty initial state (used on
   *  account deletion so no data lingers in memory or gets re-persisted). */
  resetWorkspace: () => void;
  initializeWorkspace: (profile: Partial<WorkspaceProfile>) => ActionResult;
  updateWorkspaceProfile: (patch: Partial<WorkspaceProfile>) => ActionResult;
  applySubscriptionTier: (
    tier: SubscriptionTier,
    options?: { billingState?: SubscriptionProfile['billingState'] },
  ) => ActionResult;
  /**
   * Record a 14-day Professional trial start on this workspace.
   *
   * The server is what writes the trial for cloud workspaces
   * (api/account/[action].js, action trial-start); this applies the returned start time locally so the
   * workspace sees Professional immediately, and it is also the whole path
   * for local-only workspaces with no server to call. One trial per
   * workspace: a recorded start can never be restarted.
   */
  startTrialSubscription: (trialStart: string) => ActionResult;
  toggleSharedListing: (horseId: string) => Promise<ActionResult>;
  confirmSharedListingRelease: (horseId: string, confirmedBy: string) => Promise<ActionResult>;
  recordSharedChannel: (horseId: string, channel: SharedChannel) => Promise<ActionResult>;
  rotateSharedListingToken: (horseId: string) => Promise<ActionResult>;
  updateSharedListingAccessMode: (
    horseId: string,
    accessMode: SharedListingRecord['accessMode'],
  ) => Promise<ActionResult>;
  inviteWorkspaceMember: (email: string, role: UserRole) => Promise<ActionResult>;
  revokeWorkspaceInvitation: (invitationId: string) => Promise<ActionResult>;
  activateWorkspaceInvitation: (invitationId: string) => ActionResult;
  removeWorkspaceMember: (memberId: string) => Promise<ActionResult>;
  addHorse: (input: NewHorseInput) => ActionResult;
  createDocumentIntake: (input: DocumentIntakeInput) => Promise<ActionResult>;
  retryDocumentUpload: (key: string) => Promise<ActionResult>;
  reviewDocument: (
    documentId: string,
    horseId?: string,
    keepDuplicate?: boolean,
    dates?: ReviewedDates,
  ) => ActionResult;
  createHorseFromDocument: (documentId: string) => ActionResult;
  discardDocument: (documentId: string) => ActionResult;
  uploadHorseMedia: (input: MediaUploadInput) => Promise<ActionResult>;
  reviewHorseMedia: (horseId: string, assetId: string, approved: boolean) => Promise<ActionResult>;
  changeHorsePhoto: (
    horseId: string,
    assetId: string,
    action: import('../lib/horsePhotoGallery').HorsePhotoAction,
  ) => ActionResult;
  addExpenseReceipt: (input: ExpenseReceiptInput) => Promise<ActionResult>;
  createSalesLead: (input: LeadInput) => ActionResult;
  updateSalesLead: (
    leadId: string,
    patch: Partial<
      Pick<
        SalesLead,
        | 'stage'
        | 'lastTouch'
        | 'nextFollowUp'
        | 'notes'
        | 'offerAmount'
        | 'counterOfferAmount'
        | 'offerStatus'
        | 'depositAmount'
        | 'depositStatus'
        | 'offerUpdatedAt'
        | 'savedListing'
        | 'shareReady'
        | 'outcome'
      >
    >,
  ) => ActionResult;
  addRanchAsset: (asset: Pick<RanchAsset, 'name' | 'category' | 'location'>) => ActionResult;
  updateAsset: (assetId: string, patch: AssetPatch) => ActionResult;
  deleteAsset: (assetId: string) => ActionResult;
  addHorseNote: (horseId: string, note: Pick<HorseNote, 'title' | 'body' | 'author' | 'tone'>) => ActionResult;
  addMedicalEvent: (
    horseId: string,
    event: Pick<HorseNote, 'title' | 'body' | 'author'> & {
      date: string;
      type: MedicalEventType;
      completionState?: 'planned' | 'completed';
    },
  ) => ActionResult;
  addBreedingEvent: (
    horseId: string,
    event: Pick<HorseNote, 'title' | 'body' | 'author'> & { date: string },
  ) => ActionResult;
  updateBreedingEconomics: (horseId: string, economics: BreedingEconomics) => ActionResult;
  deleteBreedingEvent: (horseId: string, eventId: string) => ActionResult;
  updateHorseLocation: (horseId: string, patch: LocationPatch) => ActionResult;
  updateHorse: (horseId: string, patch: HorsePatch) => ActionResult;
  setSaleRequirements: (
    horseId: string,
    requirements: NonNullable<HorseRecord['sale']['requirements']>,
    previous: HorseRecord['sale']['requirements'],
  ) => ActionResult;
  /*
   * Give back the names of horses that were created named by their
   * registration number. Takes the ids to repair, never the names: the
   * replacement is recomputed from the papers still attached, so nothing can
   * push an arbitrary name through this path.
   */
  applyHorseNameRepairs: (horseIds: readonly string[]) => ActionResult;
  archiveHorse: (horseId: string) => ActionResult & { archiveId?: string };
  restoreHorse: (horseId: string, archiveId: string, expectedOwnerId?: string) => ActionResult;
  deleteHorse: (horseId: string) => ActionResult;
  updateMedicalEvent: (
    horseId: string,
    eventId: string,
    patch: Partial<Pick<TimelineEvent, 'title' | 'summary' | 'date' | 'status' | 'completionState'>>,
  ) => ActionResult;
  deleteMedicalEvent: (horseId: string, eventId: string) => ActionResult;
  updateOwnershipRecord: (
    recordId: string,
    patch: Partial<Pick<OwnershipRecord, 'legalOwner' | 'transferStatus' | 'complianceDeadline' | 'pendingDocuments'>>,
  ) => ActionResult;
  addOwnershipAuditEntry: (recordId: string, entry: string) => ActionResult;
  recordAuditEvent: (input: {
    actor: string;
    action: AuditAction;
    entityType: AuditEntityType;
    entityId: string;
    summary: string;
    context?: Record<string, string>;
  }) => void;
  linkOwnershipProof: (recordId: string, requirementId: string, documentId: string) => ActionResult;
  verifyOwnershipProof: (
    recordId: string,
    requirementId: string,
    verifiedBy: string,
    reviewConfirmed?: { documentId: string; sourceKey: string },
  ) => ActionResult;
  unlinkOwnershipProof: (recordId: string, requirementId: string) => ActionResult;
  setTransferStatus: (recordId: string, status: OwnershipRecord['transferStatus'], actor: string) => ActionResult;
  createSalePacketBuild: (input: {
    horseId: string;
    buyerName?: string;
    buyerEmail?: string;
    watermark: string;
    documentIds: string[];
    includesBillOfSale: boolean;
    createdBy: string;
    downloadUrl?: string;
    /** When a cloud PDF was generated, the server-anchored (tamper-proof) seal
     * returned with it. If present it is stored as the packet's credential in
     * place of the client-side one. */
    serverSeal?: SaleCredentialSeal;
    /**
     * When the packet was rendered in the browser, the seal that was rendered
     * INTO it, plus where its bytes were kept and what they are called.
     *
     * The seal is passed rather than recomputed: sealing twice from the same
     * records still produces two different digests, because `sealedAt` differs
     * by however long generation took. A stored seal that does not match the
     * one printed on the packet defeats the only thing the seal is for.
     */
    localSeal?: SaleCredentialSeal;
    localFileKey?: string;
    fileName?: string;
  }) => ActionResult & { packet?: SalePacketBuild };
  logBuyerRoomEvent: (input: {
    horseId: string;
    kind: BuyerRoomEvent['kind'];
    actor: string;
    packetId?: string;
    note?: string;
    amount?: number;
    dealStatus?: BuyerRoomEvent['dealStatus'];
    replyToEventId?: string;
  }) => ActionResult & { event?: BuyerRoomEvent };
  mergeBuyerRoomEvents: (events: BuyerRoomEvent[]) => ActionResult;
  captureBuyerRoomOffer: (eventId: string) => ActionResult;
  captureBuyerRoomFollowUp: (eventId: string) => ActionResult;
  addOwnershipStake: (horseId: string, stake: Omit<OwnershipStake, 'id'>) => ActionResult;
  removeOwnershipStake: (horseId: string, stakeId: string) => ActionResult;
  ensureOwnershipRecord: (horseId: string) => ActionResult & { recordId?: string };
  decideDocumentFact: (horseId: string, factId: string, decision: 'Accepted' | 'Rejected') => ActionResult;
  exportWorkspaceBackup: () => WorkspaceBackup;
  importWorkspaceBackup: (backup: unknown) => ActionResult;
};

export type PersistedXbarState = Pick<
  XbarStore,
  | 'horses'
  | 'documents'
  | 'intakeBatches'
  | 'ownershipRecords'
  | 'auditEvents'
  | 'salePacketBuilds'
  | 'buyerRoomEvents'
  | 'expenseReceipts'
  | 'ranchAssets'
  | 'subscription'
  | 'roleWorkspaces'
  | 'salesLeads'
  | 'sharedListings'
  | 'sharedAccess'
  | 'workspaceMembers'
  | 'workspaceInvitations'
  | 'workspaceProfile'
>;

export type WorkspaceBackup = {
  app: 'XBAR';
  version: number;
  exportedAt: string;
  workspace: PersistedXbarState;
};
