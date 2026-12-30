import { apiConfig } from './platformConfig.js';

/*
 * Client for the XBAR backend pipeline (Vercel serverless api/). These calls
 * produce real artifacts — watermarked sale packet PDFs and pre-filled
 * document PDFs — against the cloud workspace. Every result is typed so a
 * tier refusal can be converted into an upgrade moment instead of a dead end.
 */

export type TierBlock = {
  requiredPlan: string;
  currentPlan: string;
};

export type BackendResult<T> =
  ({ ok: true } & T) | { ok: false; message: string; tierBlock?: TierBlock; status?: number; code?: string };

type AuthParams = {
  workspaceId: string;
  accessToken: string;
};

export function buildApiUrl(path: string) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (apiConfig.baseUrl) {
    return `${apiConfig.baseUrl.replace(/\/$/, '')}${normalizedPath}`;
  }
  if (typeof window !== 'undefined') {
    return `${window.location.origin}${normalizedPath}`;
  }
  return normalizedPath;
}

export function hasBackendIdentity(params: Partial<AuthParams>): params is AuthParams {
  return Boolean(params.workspaceId && params.accessToken);
}

async function postJson<T>(path: string, auth: AuthParams, body: Record<string, unknown>): Promise<BackendResult<T>> {
  try {
    const response = await fetch(buildApiUrl(path), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth.accessToken}`,
      },
      body: JSON.stringify({ workspaceId: auth.workspaceId, ...body }),
    });

    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown> & {
      ok?: boolean;
      message?: string;
      code?: string;
      requiredPlan?: string;
      currentPlan?: string;
    };

    if (!response.ok || !payload.ok) {
      const result: BackendResult<T> = {
        ok: false,
        status: response.status,
        code: typeof payload.code === 'string' ? payload.code : undefined,
        message: payload.message ?? `The workspace service returned ${response.status}.`,
      };
      if (payload.code === 'tier_required' && payload.requiredPlan) {
        result.tierBlock = {
          requiredPlan: String(payload.requiredPlan),
          currentPlan: String(payload.currentPlan ?? ''),
        };
      }
      return result;
    }

    return { ok: true, ...(payload as T) };
  } catch {
    return {
      ok: false,
      message: 'The workspace service is unreachable. Try again, or check your connection.',
    };
  }
}

/** Server-anchored seal returned with a cloud packet. Computed on the server
 * from authoritative records, so it is tamper-PROOF, not just tamper-evident. */
export type RemoteSalePacketSeal = {
  version: number;
  anchor: 'server';
  digest: string;
  sealCode: string;
  sealedAt: string;
  payload: string;
};

export type RemoteSalePacket = {
  packetId: string;
  horseId: string;
  downloadUrl: string;
  expiresInSeconds: number;
  watermarkText: string;
  includedDocumentIds: string[];
  unavailableDocuments: string[];
  emailed: boolean;
  /** Absolute (or root-relative) URL a buyer can open to verify this packet
   * against XBAR's server-anchored seal. Present for cloud packets. */
  verifyUrl?: string;
  seal?: RemoteSalePacketSeal;
};

export async function createSalePacketRemote(
  auth: AuthParams,
  input: {
    horseId: string;
    buyerName?: string;
    buyerEmail?: string;
    watermarkText?: string;
    documentIds: string[];
  },
): Promise<BackendResult<RemoteSalePacket>> {
  const result = await postJson<RemoteSalePacket>('/api/sale-packets', auth, input);
  // A dropped response may follow a committed save. Never recommend another
  // generation or expose a link without a receipt for this horse and selection.
  const unconfirmed = {
    ok: false,
    code: 'packet_save_unconfirmed',
    message: 'XBAR could not confirm what was saved. No link is available here.',
  } as const;
  if (!result.ok) {
    if (!result.status || result.status < 400 || result.status === 408 || (result.status >= 500 && !result.code))
      return unconfirmed;
    return result;
  }
  const ids = result.includedDocumentIds;
  if (
    result.ok !== true ||
    result.horseId !== input.horseId ||
    typeof result.packetId !== 'string' ||
    !result.packetId.trim() ||
    !Number.isFinite(result.expiresInSeconds) ||
    result.expiresInSeconds <= 0 ||
    !Array.isArray(ids) ||
    !ids.length ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !input.documentIds.includes(id)) ||
    !Array.isArray(result.unavailableDocuments) ||
    result.unavailableDocuments.some((reason) => typeof reason !== 'string') ||
    ids.length + result.unavailableDocuments.length !== input.documentIds.length
  )
    return unconfirmed;
  return result;
}
