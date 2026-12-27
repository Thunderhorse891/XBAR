export type UserRole = 'Admin' | 'Ranch Manager' | 'Owner' | 'Medical Lead' | 'Sales Lead';
/** UI-only unresolved access; never a persisted membership/invitation role. */
export type WorkspaceAccessRole = UserRole | 'Pending access';
export type RoleCapability =
  | 'createHorse'
  | 'editHorse'
  | 'uploadDocuments'
  | 'reviewDocuments'
  | 'uploadMedia'
  | 'manageMedical'
  | 'manageBreeding'
  | 'manageSales'
  | 'manageOwnership'
  | 'manageAssets'
  | 'manageSharedAccess'
  | 'manageSettings'
  | 'manageBilling'
  | 'syncCloud';

export type HorseSegment = 'Broodmare' | 'Stud' | 'Show String' | 'Sale Prospect' | 'Young Stock' | 'Retired';

export type HorseStatus = 'In Training' | 'Broodmare Program' | 'Sale Prep' | 'Medical Review' | 'Pasture' | 'Retired';

export type HorseSex = 'Mare' | 'Stud' | 'Gelding' | 'Filly' | 'Colt';

export type DocumentType =
  | 'Registration'
  | 'Bill of Sale'
  | 'Vet Record'
  | 'Coggins'
  | 'Breeding Contract'
  | 'Insurance'
  | 'Transfer Packet'
  | 'Media Kit'
  | 'Ownership Memo';

export type DocumentSource = 'Manual Upload' | 'Bulk Intake' | 'Shared Upload' | 'Sales Packet';

export type ProcessingState = 'Queued' | 'Needs Review' | 'Matched' | 'Ready' | 'Archived';

export type Severity = 'low' | 'medium' | 'high';

export type MedicalEventType =
  'Vet visit' | 'Vaccine' | 'Coggins' | 'Injury' | 'Dental' | 'Deworming' | 'Treatment' | 'Historical note';

export type TransferStatus = 'Clear' | 'Pending Signatures' | 'AQHA Review' | 'Attention Required';

export type SubscriptionTier = 'Starter' | 'Professional' | 'Ranch Ops' | 'Enterprise';

export type AssetCategory = 'Tack' | 'Equipment' | 'Medical Kit' | 'Feed & Supply' | 'Transport';

export type AssetStatus = 'Available' | 'Assigned' | 'In Service';

export type AssetCondition = 'Excellent' | 'Service Soon' | 'Attention Required';

export type ExpenseCategory =
  'Feed' | 'Wormer' | 'Dental Float' | 'Farrier' | 'Vet Care' | 'Supplements' | 'Bedding' | 'Travel';

export interface GalleryAsset {
  id: string;
  label: string;
  kind: 'Hero' | 'Conformation' | 'Sale Still' | 'Pedigree' | 'Document Cover';
  url: string;
  storagePath?: string;
  status: 'Approved' | 'Draft' | 'Pending' | 'Archived';
  /** Retained for reversible removal; storage bytes are never deleted here. */
  previousStatus?: 'Approved' | 'Draft' | 'Pending';
  isPrimary?: boolean;
}

export interface BloodlineProfile {
  sire: string;
  dam: string;
  family: string;
}

export interface HorseLocation {
  ranch: string;
  barn: string;
  pasture: string;
  stall: string;
}

export interface HorseAssignments {
  trainer: string;
  ranchManager: string;
  veterinarian: string;
  farrier: string;
}

export interface OwnershipStake {
  id: string;
  name: string;
  share: number;
  role: 'Legal Owner' | 'Co-Owner' | 'Managing Partner' | 'Prospective Buyer';
  contact: string;
}

export type ProofStatus = 'missing' | 'linked' | 'verified';

export type OwnershipProofKind =
  'bill_of_sale' | 'registration_certificate' | 'transfer_form' | 'signature_page' | 'supporting';

export interface OwnershipProofRequirement {
  id: string;
  kind: OwnershipProofKind;
  label: string;
  status: ProofStatus;
  documentId?: string;
  documentTitle?: string;
  linkedAt?: string;
  verifiedAt?: string;
  verifiedBy?: string;
  /** Explicit human source-review acknowledgment, not independent verification. */
  reviewAttestedAt?: string;
  reviewedSourceKey?: string;
  note?: string;
}

export type AuditEntityType =
  'ownership' | 'document' | 'horse' | 'medical' | 'breeding' | 'sale-packet' | 'asset' | 'shared-access';

export type AuditAction =
  | 'created'
  | 'updated'
  | 'linked-proof'
  | 'unlinked-proof'
  | 'verified-proof'
  | 'status-change'
  | 'deleted'
  | 'shared'
  | 'generated';

export interface AuditEvent {
  id: string;
  at: string; // ISO
  actor: string;
  action: AuditAction;
  entityType: AuditEntityType;
  entityId: string;
  summary: string;
  context?: Record<string, string>;
}

export type BuyerRoomEventKind =
  | 'packet-shared'
  | 'packet-viewed'
  | 'packet-downloaded'
  | 'question'
  | 'call-requested'
  | 'proof-requested'
  | 'offer'
  | 'seller-response'
  | 'deal-status';

export type DealStatus = 'open' | 'offer' | 'under-contract' | 'closed-won' | 'closed-lost';

export interface BuyerRoomEvent {
  id: string;
  horseId: string;
  packetId?: string;
  kind: BuyerRoomEventKind;
  at: string; // ISO
  actor: string; // buyer name/email or seller role
  note?: string;
  amount?: number; // offers and responses
  dealStatus?: DealStatus;
  replyToEventId?: string;
}

export interface SalePacketBuild {
  id: string;
  horseId: string;
  createdAt: string;
  createdBy: string;
  buyerName?: string;
  buyerEmail?: string;
  watermark: string;
  documentIds: string[];
  includesBillOfSale: boolean;
  status: 'draft' | 'generated' | 'shared';
  fileName?: string;
  downloadUrl?: string;
  /**
   * Key into the on-device file vault holding the generated packet.
   *
   * Set when the packet was rendered in the browser rather than by the cloud
   * PDF service. Persisted deliberately: an object URL dies with the page, so a
   * packet whose only address was a `blob:` URL was a broken link on the next
   * reload — which is every time the seller went back to send it.
   */
  localFileKey?: string;
  /** Verifiable Sale Credential sealed at generation time — a tamper-evident
   * fingerprint of every buyer-facing fact in the packet. Present on packets
   * generated after the credential shipped; older records may omit it. */
  credential?: SaleCredentialSeal;
}

/** Persisted form of a packet's Verifiable Sale Credential. Holds exactly what
 * is needed to display the seal and re-verify it (payload + digest). Mirrors the
 * display/verify surface of SaleCredential in src/lib/saleCredential.ts.
 *
 * `anchor` records how strong the seal is:
 *   - 'local'  — computed client-side; tamper-EVIDENT (detects alteration of the
 *     bundle, compared against an independently-communicated seal code).
 *   - 'server' — computed server-side from XBAR's authoritative records and
 *     stored by XBAR; tamper-PROOF, verifiable against that record.
 * passportId / sealedBy / manifest are present on local seals; a server seal
 * seals its own authoritative fact set and omits them. */
export interface SaleCredentialSeal {
  version: number;
  anchor: 'local' | 'server';
  sealCode: string;
  digest: string;
  sealedAt: string;
  payload: string;
  passportId?: string;
  sealedBy?: string;
  manifest?: string[];
}

export interface MedicalRecordDetails {
  recordType: 'exam' | 'vaccination' | 'deworming' | 'dental' | 'farrier' | 'injury' | 'medication';
  practitioner?: string;
  medication?: string;
  dosage?: string;
  followUpDue?: string;
  documentId?: string;
}

export interface BreedingRecordDetails {
  // 'note' is a breeding note the person said is not a cover, check or
  // foaling, so its wording is never read as one.
  recordType: 'breeding' | 'pregnancy-check' | 'foaling' | 'weaning' | 'contract' | 'note';
  mateName?: string;
  method?: 'live-cover' | 'ai-fresh' | 'ai-frozen' | 'embryo-transfer';
  result?: string;
  dueDate?: string;
  documentId?: string;
  /** Explicitly reviewed contract evidence, linked to one cover, never inferred from a birth. */
  liveFoalGuarantee?: {
    breedingEventId: string;
    counterparty: string;
    terms: string;
    coverage: 'included' | 'conditional' | 'excluded';
    conditionsReview: 'unreviewed' | 'satisfied' | 'not-satisfied';
    reviewedBy?: string;
    reviewedOn?: string;
    claimDeadline?: string;
  };
}

export interface TimelineEvent {
  /** Absent on legacy records: completion is unconfirmed. */
  completionState?: 'planned' | 'completed' | 'cancelled';
  id: string;
  date: string;
  title: string;
  summary: string;
  owner: string;
  category: 'Medical' | 'Breeding' | 'Ownership' | 'Sales' | 'Operations';
  status?: string;
  severity?: Severity;
  details?: MedicalRecordDetails | BreedingRecordDetails;
}

export interface DocumentFact {
  id: string;
  label: string;
  value: string;
  confidence: number;
  sourceDocumentId: string;
  decision?: 'Accepted' | 'Rejected';
}

export interface HorseNote {
  id: string;
  title: string;
  body: string;
  author: string;
  createdAt: string;
  tone: 'info' | 'watch' | 'opportunity';
}

export type SaleDocument = Extract<
  DocumentType,
  'Coggins' | 'Registration' | 'Vet Record' | 'Transfer Packet' | 'Bill of Sale'
>;
export type SaleDeadline = 'sale' | 'pickup';

/** Seller-supplied checks for this horse. These do not confer permission to publish. */
export interface SaleRequirements {
  saleDate: string;
  pickupDate?: string;
  required: Partial<Record<SaleDocument, SaleDeadline>>;
  cogginsMonths?: 6 | 12;
  warningDays?: number;
}

export interface SaleProfile {
  requirements?: SaleRequirements;
  listingState: 'Private' | 'Buyer Review' | 'Market Ready' | 'Hold';
  askPrice: number;
  buyerConfidence: number;
  inquiryCount: number;
  watchlistCount: number;
  socialReady: boolean;
}

export interface SaleReadiness {
  score: number;
  blockers: string[];
  packetStatus: 'Ready' | 'Needs Photos' | 'Needs Transfer Docs' | 'Needs Vet Review';
}

export interface HorseAlert {
  id: string;
  title: string;
  summary: string;
  severity: Severity;
  module: 'Medical' | 'Ownership' | 'Sales' | 'Breeding' | 'Documents';
}

export interface HorseRecord {
  id: string;
  /** Roster visibility only; related records, care, listings and usage are retained. */
  archive?: { id: string; archivedAt: string };
  name: string;
  barnName: string;
  summary: string;
  segment: HorseSegment;
  status: HorseStatus;
  breed: string;
  registry: string;
  aqhaNumber: string;
  registrationNumber: string;
  registered: boolean;
  age: number;
  foaledOn: string;
  sex: HorseSex;
  color: string;
  markings: string;
  microchipId: string;
  owner: string;
  ownerEntity: string;
  insuredValue: number;
  costBasis?: number;
  profileImage: string;
  tags: string[];
  bloodline: BloodlineProfile;
  location: HorseLocation;
  assignments: HorseAssignments;
  ownership: OwnershipStake[];
  gallery: GalleryAsset[];
  sale: SaleProfile;
  readiness: SaleReadiness;
  medicalNotes: string;
  lastVetVisit: string;
  documents: string[];
  medicalTimeline: TimelineEvent[];
  breedingTimeline: TimelineEvent[];
  breedingEconomics?: BreedingEconomics;
  activity: TimelineEvent[];
  documentFacts: DocumentFact[];
  alerts: HorseAlert[];
  notes: HorseNote[];
}

export interface DocumentEntities {
  horseName?: string;
  registrationNumber?: string;
  registry?: string;
  sex?: string;
  color?: string;
  breed?: string;
  foaledOn?: string;
  sire?: string;
  sireRegistration?: string;
  dam?: string;
  damRegistration?: string;
  ownerName?: string;
  microchipId?: string;
  collectionDate?: string;
  testDate?: string;
  issueDate?: string;
  expirationDate?: string;
  examDate?: string;
  veterinarian?: string;
  transferStatus?: string;
}

export interface ReviewedDates {
  sourceKey: string;
  /** An explicitly blank value means the reviewer could not verify this date. */
  values: Partial<Pick<DocumentEntities, 'collectionDate' | 'testDate' | 'issueDate' | 'expirationDate'>>;
}

export interface DocumentRecord {
  reviewedDates?: ReviewedDates;
  id: string;
  batchId?: string;
  title: string;
  type: DocumentType;
  horseId?: string;
  uploadedBy: string;
  uploadedAt: string;
  source: DocumentSource;
  state: ProcessingState;
  confidence: number;
  duplicateRisk: 'Low' | 'Review' | 'Possible Duplicate';
  /** SHA-256 of the complete original file bytes, never of OCR text. */
  contentSha256?: string;
  duplicateOfId?: string;
  duplicateReason?: string;
  duplicateReviewedAt?: string;
  extractedTextPreview: string;
  /**
   * What the reader could NOT examine, when it could not examine all of it.
   * Empty or absent means the whole file was read. See
   * lib/documentIntelligence.ts describeDocumentCoverage.
   */
  processingNote?: string;
  /** Conflicting subject fields require separate/corrected source papers. */
  identityReviewRequired?: boolean;
  /** Contradictory facts across related sources from one intake batch. */
  batchReviewNote?: string;
  summary: string;
  entities: DocumentEntities;
  fileUrl?: string;
  storagePath?: string;
  /** Key into the on-device file vault, when the bytes are held locally. */
  localFileKey?: string;
  fileName?: string;
  mimeType?: string;
  fileSizeBytes?: number;
}

export interface IntakeBatch {
  id: string;
  label: string;
  receivedAt: string;
  source: string;
  fileCount: number;
  processedCount: number;
  needsReviewCount: number;
  matchedCount: number;
  state: 'Queued' | 'Reviewing' | 'Completed';
}

export interface OwnershipRecord {
  id: string;
  horseId: string;
  legalOwner: string;
  transferStatus: TransferStatus;
  pendingDocuments: string[];
  complianceDeadline: string;
  confidence: number;
  auditTrail: string[];
  proofRequirements?: OwnershipProofRequirement[];
  auditEvents?: AuditEvent[];
}

export interface RanchAsset {
  id: string;
  name: string;
  category: AssetCategory;
  status: AssetStatus;
  condition: AssetCondition;
  assignedTo: string;
  location: string;
  nextService: string;
  notes: string;
}

export interface ExpenseReceipt {
  id: string;
  horseId?: string;
  title: string;
  category: ExpenseCategory;
  vendor: string;
  amount: number;
  receiptDate: string;
  /**
   * Units bought, with `unit` — set together or not at all. What makes one
   * supplier's feed price comparable from delivery to delivery.
   */
  quantity?: number;
  /** What one unit is: "bale", "ton", "50 lb bag". */
  unit?: string;
  notes?: string;
  uploadedAt: string;
  uploadedBy: string;
  fileUrl?: string;
  storagePath?: string;
  /** Key into the on-device file vault, when the bytes are held locally. */
  localFileKey?: string;
  fileName?: string;
  mimeType?: string;
  fileSizeBytes?: number;
}

export interface SubscriptionUsage {
  horsesUsed: number;
  horseLimit: number;
  seatsUsed: number;
  seatLimit: number;
  documentsProcessed: number;
  documentLimit: number;
  salePacketsGenerated: number;
  salePacketLimit: number;
  storageUsedGb: number;
  storageLimitGb: number;
  sharedAccessSeatsUsed: number;
  sharedAccessSeatLimit: number;
}

export interface SubscriptionProfile {
  // What this workspace may use right now. For a lapsed subscription this is
  // the baseline, not what was bought — every feature gate reads it, so it must
  // never carry entitlements the billing state does not support.
  tier: SubscriptionTier;
  // What was bought, kept so billing screens can name the plan that lapsed.
  // Deliberately not consulted by any gate.
  purchasedTier?: SubscriptionTier;
  monthlyRate: number;
  // The cadence the purchase is billed on. 'annual' charges annualRate once a
  // year. Absent when it is not known -- a profile written before the period
  // was recorded, or an unrecognized price -- and never to be read as monthly.
  billingPeriod?: 'monthly' | 'annual';
  annualRate?: number;
  renewalDate: string;
  // 'Inactive' covers canceled, paused, unpaid and never-completed
  // subscriptions. It exists so those cannot be filed under 'Manual
  // Billing', which is an operator grant that carries the paid tier.
  billingState: 'Active' | 'Manual Billing' | 'Past Due' | 'Inactive';
  // True when a Stripe subscription still exists that could bill again —
  // past_due, unpaid, paused, or a first payment that never completed.
  //
  // billingState cannot answer this. 'Inactive' covers a canceled subscription,
  // which is gone, and a paused or unpaid one, which resumes once payment is
  // sorted out. Buying a plan on the second kind opens a second subscription
  // beside the live one, so the billing screen routes those to recovery instead
  // of checkout. Absent on profiles written before this field existed, which is
  // read as "no live subscription" — the same answer as a workspace that never
  // had one.
  subscriptionRecoverable?: boolean;
  // ISO timestamp of when this workspace started its 14-day Professional trial,
  // if it ever did. Written by the server on trial start and kept forever —
  // an expired trial cannot be restarted. Gates never read the raw string;
  // they go through getTrialState / applyTrialToProfile in trialSubscription.
  trialStart?: string;
  sharedAccessEnabled: boolean;
  featureFlags: string[];
  usage: SubscriptionUsage;
}

export interface RoleWorkspace {
  role: UserRole;
  label: string;
  summary: string;
  primaryModules: string[];
  permissions: string[];
}

export interface SalesLead {
  id: string;
  name: string;
  channel: 'Facebook' | 'Instagram' | 'Referral' | 'Site Inquiry';
  horseId: string;
  stage: 'New' | 'Qualified' | 'Offer' | 'Closed';
  lastTouch: string;
  nextFollowUp?: string;
  notes?: string;
  offerAmount?: number;
  counterOfferAmount?: number;
  offerStatus?: 'Draft' | 'Submitted' | 'Countered' | 'Accepted' | 'Rejected' | 'Deposit Due' | 'Deposit Paid';
  depositAmount?: number;
  depositStatus?: 'Not Requested' | 'Due' | 'Paid';
  offerUpdatedAt?: string;
  outcome?: 'Won' | 'Lost';
  savedListing: boolean;
  shareReady: boolean;
}

export type SharedChannel = 'Direct Link' | 'Facebook';
export type SharedAccessMode = 'Public Link' | 'Private Token';

export interface SharedListingRecord {
  id: string;
  horseId: string;
  sharePath: string;
  accessMode: SharedAccessMode;
  shareToken: string;
  tokenIssuedAt: string;
  state: 'Draft' | 'Live' | 'Archived';
  channels: SharedChannel[];
  createdAt: string;
  updatedAt: string;
  lastSharedAt?: string;
  releaseConfirmedAt?: string;
  releaseConfirmedBy?: string;
  releaseConfirmationVersion?: string;
}

export interface BreedingEconomics {
  studFee: number;
  bookedMares: number;
  breedingCosts: number;
  mareProductionValue: number;
  foalProjectedValue: number;
}

export interface SharedAccessSnapshot {
  invitedOwners: number;
  activeOwners: number;
  savedHorses: number;
  openInquiries: number;
}

export interface WorkspaceMemberRecord {
  id: string;
  email: string;
  role: UserRole;
  status: 'Active' | 'Inactive';
  invitedAt?: string;
  joinedAt: string;
  source: 'Owner' | 'Invite';
}

export interface WorkspaceInvitationRecord {
  id: string;
  email: string;
  role: UserRole;
  status: 'Pending' | 'Accepted' | 'Revoked';
  invitedBy: string;
  invitedAt: string;
  acceptedAt?: string;
  revokedAt?: string;
}

export interface WorkspaceProfile {
  ranchName: string;
  businessName: string;
  defaultOwnerName: string;
  defaultOwnerEntity: string;
  ranchManagerName: string;
  operationsEmail: string;
  /** Buyer-facing ranch branding, stored with the existing workspace profile. */
  packetLogoDataUrl?: string;
  contactPhone?: string;
  website?: string;
  defaultBarn: string;
  defaultPasture: string;
  workspaceShortcuts: string[];
  setupCompleteAt: string;
}
