import { assemblePacketPdf, createSectionedPdf } from '../../api/_lib/pdf.js';
import { normalizePacketBranding } from '../../api/_lib/packet-branding.js';
import type { HorseRecord, OwnershipRecord, WorkspaceProfile } from '../types/xbar';
import type { LocalPacketAttachment, UnattachedDocument } from './localPacketAttachments';
import { base64ToBytes } from './localFileVault';
import { loadReportBranding } from './reportBranding';
import { PacketSourceError } from './salePacketGuidance';
import { toPacketDisclosure } from './salePacketDisclosure';

// Use only the already resolved, reviewed files. Never pass through a whole
// horse, an internal document summary or a URL into the PDF renderer.
export async function renderBuyerPdf(input: {
  horse: HorseRecord;
  ownershipRecord?: OwnershipRecord;
  profile: WorkspaceProfile;
  buyer: string;
  watermark: string;
  missingCoggins: boolean;
  careHold: boolean;
  files: LocalPacketAttachment[];
  missing: UnattachedDocument[];
}) {
  const { identity, ownership } = toPacketDisclosure(input.horse, input.ownershipRecord);
  const seller = normalizePacketBranding(input.profile);
  const notices = input.missing.map((file) => file.title);
  const attachments = input.files.map((file) => ({
    label: file.label,
    mimeType: file.dataUrl.slice(5, file.dataUrl.indexOf(';')),
    bytes: base64ToBytes(file.dataUrl.slice(file.dataUrl.indexOf(',') + 1)),
  }));
  const textFiles = attachments.filter((file) => file.mimeType === 'text/plain');
  const coverBytes = await createSectionedPdf({
    title: identity.name,
    branding: await loadReportBranding(),
    letterhead: seller.displayName,
    customerLogoDataUrl: seller.logoDataUrl,
    continuationHeaders: true,
    footer: 'XBAR · Buyer packet',
    sections: [
      {
        heading: 'Horse details',
        lines: [
          identity.breed && 'Breed: ' + identity.breed,
          identity.sex && 'Sex: ' + identity.sex,
          identity.color && 'Color: ' + identity.color,
          identity.foaledOn && 'Foaled: ' + identity.foaledOn,
          identity.registrationNumber &&
            'Registration: ' + [identity.registry, identity.registrationNumber].filter(Boolean).join(' '),
          identity.microchipId && 'Microchip: ' + identity.microchipId,
          ownership.legalOwner && 'Recorded owner: ' + ownership.legalOwner,
          'The seller supplied these records. Confirm ownership, health and transfer requirements independently.',
          input.missingCoggins ? 'No current Coggins test is on file.' : '',
          input.careHold ? 'This horse is under medical review.' : '',
        ].filter(Boolean),
      },
      {
        heading: 'Prepared for ' + (input.buyer || 'prospective buyer'),
        lines: [
          seller.name,
          seller.displayName,
          seller.email,
          seller.phone,
          seller.website,
          'Prepared on: ' + new Date().toISOString().slice(0, 10),
        ].filter(Boolean),
      },
      {
        heading: 'Selected documents',
        lines: attachments.length ? attachments.map((item) => item.label) : ['No originals attached.'],
      },
      ...(notices.length ? [{ heading: 'Files unavailable', lines: [...notices] }] : []),
      ...textFiles.map((item) => ({ heading: item.label, lines: new TextDecoder().decode(item.bytes).split(/\r?\n/) })),
    ],
  });
  const bytes = await assemblePacketPdf({
    coverBytes,
    attachments: attachments.filter((item) => item.mimeType !== 'text/plain'),
    watermarkText: input.watermark,
    onOmission: () => {
      throw new PacketSourceError('A selected original could not be added to the PDF. Check its format and try again.');
    },
  });
  return { blob: new Blob([bytes], { type: 'application/pdf' }), notices };
}
