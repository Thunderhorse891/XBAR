import type { DocumentRecord, HorseRecord, SharedListingRecord } from '../types/xbar.js';
import { canSaveFilesLocally, saveBlobAsFile, type FileSaveResult } from './fileDownload.js';
import { loadReportBranding } from './reportBranding.js';

export type PublicBuyerPacketArtifact = {
  fileName: string;
  title: string;
  sections: Array<{ heading: string; lines: string[] }>;
};
export type PublicBuyerPacketHorse = Pick<
  HorseRecord,
  'name' | 'breed' | 'sex' | 'age' | 'color' | 'registry' | 'registrationNumber' | 'aqhaNumber' | 'sale'
>;
export type PublicBuyerPacketDocument = Pick<DocumentRecord, 'title' | 'type' | 'summary'>;
export type PublicBuyerPacketListing = Pick<SharedListingRecord, 'accessMode'>;

/** Only fields already approved for the public profile enter this document. */
export function buildPublicBuyerPacketArtifact(params: {
  horse: PublicBuyerPacketHorse;
  documents: PublicBuyerPacketDocument[];
  sharedListing?: PublicBuyerPacketListing;
  generatedAt?: Date;
}): PublicBuyerPacketArtifact {
  const horse = params.horse;
  const name =
    horse.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'horse';
  return {
    fileName: `xbar-buyer-packet-${name}.pdf`,
    title: `Buyer packet — ${horse.name}`,
    sections: [
      {
        heading: 'Horse profile',
        lines: [
          `Breed / sex: ${[horse.breed, horse.sex].filter(Boolean).join(' / ') || 'Not provided'}`,
          `Age: ${horse.age > 0 ? horse.age : 'Not provided'}`,
          `Color: ${horse.color || 'Not provided'}`,
          `Registry: ${horse.registry || 'Not provided'}`,
          `Registration: ${horse.registrationNumber || horse.aqhaNumber || 'Not provided'}`,
          `Asking price: ${horse.sale.askPrice ? `$${horse.sale.askPrice.toLocaleString('en-US')}` : 'Contact seller'}`,
        ],
      },
      {
        heading: 'Approved document summaries',
        lines: params.documents.length
          ? params.documents.map(
              (document) =>
                `${document.title} (${document.type}): ${document.summary || 'Approved buyer-facing record.'}`,
            )
          : ['No approved buyer-facing documents are included.'],
      },
      {
        heading: 'Buyer review',
        lines: [
          `Generated ${(params.generatedAt ?? new Date()).toISOString().slice(0, 10)} from the seller-approved public profile.`,
          'This summary does not include original private files or certify registration, ownership, health status, or sale terms. Buyers should independently verify those records with the seller.',
        ],
      },
    ],
  };
}

export async function downloadPublicBuyerPacketArtifact(
  artifact: PublicBuyerPacketArtifact,
  isCurrent: () => boolean = () => true,
): Promise<FileSaveResult> {
  if (!canSaveFilesLocally()) return { ok: false, reason: 'This device cannot save files from XBAR right now.' };
  try {
    const [{ createSectionedPdf }, branding] = await Promise.all([
      import('../../api/_lib/pdf.js'),
      loadReportBranding(undefined, (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(15_000) })),
    ]);
    if (!isCurrent()) return { ok: false, reason: 'The share link changed. Open the packet again.' };
    const bytes = await createSectionedPdf({ ...artifact, branding, footer: 'XBAR buyer profile summary' });
    if (!isCurrent()) return { ok: false, reason: 'The share link changed. Open the packet again.' };
    return await saveBlobAsFile(
      artifact.fileName,
      new Blob([new Uint8Array(bytes).buffer], { type: 'application/pdf' }),
    );
  } catch {
    return { ok: false, reason: 'The buyer PDF could not be prepared. Check your connection and try again.' };
  }
}
