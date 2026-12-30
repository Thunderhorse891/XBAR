import { isHorsePhotoAsset } from './animalPassport.js';
import { getSupabaseClient } from '@/lib/supabaseClient';
import { isSupabaseConfigured } from '@/lib/platformConfig';
import type { HorseRecord, OwnershipRecord, SharedListingRecord } from '@/types/xbar';

// insuredValue, summary, segment, status, ownership, medicalNotes, and full alerts are
// intentionally omitted — they are internal fields that must not reach the public buyer view.
export type PublicHorseDTO = Pick<
  HorseRecord,
  | 'id'
  | 'name'
  | 'barnName'
  | 'breed'
  | 'registry'
  | 'aqhaNumber'
  | 'registrationNumber'
  | 'registered'
  | 'age'
  | 'foaledOn'
  | 'sex'
  | 'color'
  | 'markings'
  | 'profileImage'
  | 'bloodline'
  | 'gallery'
  | 'sale'
>;

export type PublicOwnershipDTO = Pick<OwnershipRecord, 'id' | 'horseId' | 'transferStatus' | 'confidence'>;

export type PublicSharedListingDTO = Pick<
  SharedListingRecord,
  'id' | 'horseId' | 'sharePath' | 'accessMode' | 'state' | 'channels' | 'updatedAt'
> & {
  shareToken?: string;
};

export type PublicBuyerProfilePayload = {
  horse: PublicHorseDTO;
  documents: readonly [];
  ownershipRecord?: PublicOwnershipDTO;
  sharedListing?: PublicSharedListingDTO;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function parsePublicBuyerProfilePayload(value: unknown): PublicBuyerProfilePayload | null {
  if (!isRecord(value)) {
    return null;
  }

  const horse = value.horse;
  if (!isRecord(horse) || typeof horse.id !== 'string' || !isRecord(horse.sale) || !isRecord(horse.bloodline)) {
    return null;
  }

  // Sanitize RPC response — treat incoming data as untrusted HorseRecord shape
  // and strip any sensitive fields before use.
  return {
    horse: sanitizePublicHorse(horse as unknown as HorseRecord),
    // A legacy listing authorizes the horse profile only. Ready documents,
    // including any returned by older servers, have no per-link approval.
    documents: [],
    ownershipRecord: sanitizePublicOwnership(value.ownershipRecord),
    sharedListing: sanitizePublicSharedListing(value.sharedListing),
  };
}

function sanitizePublicHorse(horse: HorseRecord): PublicHorseDTO {
  const gallery = (Array.isArray(horse.gallery) ? horse.gallery : [])
    .filter((asset) => asset?.status === 'Approved' && isHorsePhotoAsset(asset))
    .map(({ id, label, kind, url, storagePath, status, isPrimary }) => ({
      id,
      label,
      kind,
      url,
      storagePath,
      status,
      isPrimary,
    }));
  const primary =
    gallery.find((asset) => asset.isPrimary === true) ??
    gallery.find((asset) => asset.url === horse.profileImage) ??
    gallery[0];
  return {
    id: horse.id,
    name: horse.name,
    barnName: horse.barnName,
    breed: horse.breed,
    registry: horse.registry,
    aqhaNumber: horse.aqhaNumber,
    registrationNumber: horse.registrationNumber,
    registered: horse.registered,
    age: horse.age,
    foaledOn: horse.foaledOn,
    sex: horse.sex,
    color: horse.color,
    markings: horse.markings,
    profileImage: primary?.url ?? '',
    bloodline: { sire: horse.bloodline.sire, dam: horse.bloodline.dam, family: horse.bloodline.family },
    gallery,
    // Only expose the listing state and asking price — not internal confidence or inquiry counts.
    sale: {
      listingState: horse.sale.listingState,
      askPrice: horse.sale.askPrice,
      buyerConfidence: 0,
      inquiryCount: 0,
      watchlistCount: 0,
      socialReady: horse.sale.socialReady,
    },
  };
}

function sanitizePublicOwnership(value: unknown): PublicOwnershipDTO | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const record = value as unknown as OwnershipRecord;
  return {
    id: record.id,
    horseId: record.horseId,
    transferStatus: record.transferStatus,
    confidence: record.confidence,
  };
}

function sanitizePublicSharedListing(value: unknown): PublicSharedListingDTO | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const listing = value as unknown as SharedListingRecord;
  return {
    id: listing.id,
    horseId: listing.horseId,
    sharePath: listing.sharePath,
    accessMode: listing.accessMode,
    state: listing.state,
    channels: listing.channels,
    updatedAt: listing.updatedAt,
    shareToken: listing.accessMode === 'Private Token' ? listing.shareToken : undefined,
  };
}

type PublicBuyerProfileResult =
  | {
      ok: true;
      payload: PublicBuyerProfilePayload;
      source: 'rpc';
    }
  | {
      ok: false;
      message: string;
    };

export async function loadPublicBuyerProfile(params: {
  sharePath: string;
  shareToken?: string;
}): Promise<PublicBuyerProfileResult> {
  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      message: 'Cloud share access is not configured for this build.',
    };
  }

  const client = getSupabaseClient();
  if (!client) {
    return {
      ok: false,
      message: 'Cloud share access is not available in this build.',
    };
  }

  const { data, error } = await client.rpc('xbar_resolve_public_listing', {
    p_share_path: params.sharePath,
    p_share_token: params.shareToken?.trim() || null,
  });

  if (error) {
    return {
      ok: false,
      message: error.message,
    };
  }

  const payload = parsePublicBuyerProfilePayload(data);
  const listing = payload?.sharedListing;
  if (
    !payload ||
    !listing ||
    listing.state !== 'Live' ||
    listing.sharePath !== params.sharePath ||
    listing.horseId !== payload.horse.id ||
    (listing.accessMode !== 'Public Link' &&
      (listing.accessMode !== 'Private Token' ||
        !listing.shareToken ||
        listing.shareToken !== params.shareToken?.trim()))
  ) {
    return {
      ok: false,
      message: 'Sale listing data is unavailable for this link.',
    };
  }

  return {
    ok: true,
    payload,
    source: 'rpc',
  };
}

export async function trackPublicBuyerProfileView(params: { sharePath: string; shareToken?: string }) {
  if (!isSupabaseConfigured()) {
    return;
  }

  const client = getSupabaseClient();
  if (!client) {
    return;
  }

  try {
    await client.rpc('xbar_track_public_share_view', {
      p_share_path: params.sharePath,
      p_share_token: params.shareToken?.trim() || null,
    });
  } catch {
    // Ignore analytics failures on public buyer views.
  }
}
