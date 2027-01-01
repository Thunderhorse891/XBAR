import { saveTextAsFile, type FileSaveResult } from './fileDownload.js';

export type LegalDocumentId =
  'terms' | 'privacy' | 'subscription-billing' | 'equine-records-disclaimer' | 'trademark-notice' | 'acceptable-use';

export type LegalDocumentSection = {
  title: string;
  body: string[];
};

export type LegalDocument = {
  id: LegalDocumentId;
  title: string;
  shortTitle: string;
  purpose: string;
  lastUpdated: string;
  suggestedFileName: string;
  /**
   * Internal founder guidance about a document's readiness (for example,
   * "have counsel review before launch"). Never printed in customer-facing
   * output. Both the public page and printable copy omit it.
   */
  notice: string;
  sections: LegalDocumentSection[];
};

export const legalLastUpdated = 'September 24, 2026';

/**
 * Single source of truth for the support contact block printed on every legal
 * document. The email is Erin's current support address ("for now" — not
 * necessarily permanent). No company/postal address has been provided yet;
 * the printable documents use the email only until one is supplied.
 */
export const SUPPORT_CONTACT = {
  email: 'Xbarje@gmail.com',
  address: '[COMPANY ADDRESS]',
};

const contactParagraph = (topic: string) =>
  `For questions about ${topic}, contact XBAR LLC at ${SUPPORT_CONTACT.email}.`;

// Founder guidance (not printed on customer documents): venue and dispute
// language should be reviewed by counsel before final launch. UI follow-up:
// consider wiring a "have counsel review these documents" banner in the
// settings/legal area for the rancher; none exists yet, so the guidance lives
// here instead of in printable output.

export const legalDocuments: LegalDocument[] = [
  {
    id: 'terms',
    title: 'XBAR LLC Terms of Service and SaaS Agreement',
    shortTitle: 'Terms of Service',
    purpose:
      'These terms cover your XBAR account, subscriptions, ownership of your records, buyer packets and limits on liability.',
    lastUpdated: legalLastUpdated,
    suggestedFileName: 'xbar-llc-terms-of-service-saas-agreement.html',
    notice: 'Operational baseline only. Have counsel review before relying on this as the final customer agreement.',
    sections: [
      {
        title: 'Acceptance',
        body: [
          'These Terms govern access to and use of the XBAR LLC platform, applications, document tools, buyer packet workflows, and related services.',
          'By creating an account, accessing a workspace, starting a subscription, or using the service, the user agrees to these Terms.',
        ],
      },
      {
        title: 'Service description',
        body: [
          'XBAR LLC provides ranch and horse operation software for horse records, proof control, title and transfer posture, care status, buyer movement, operating ledger workflows, document intake, and buyer packet preparation.',
          'The service is an operational records platform. It is not a law firm, veterinary practice, accounting firm, insurance agency, livestock broker, escrow service, registry authority, or payment processor.',
        ],
      },
      {
        title: 'Subscriptions and payment',
        body: [
          'Paid plans are subscription services. Unless otherwise stated at checkout, subscriptions renew automatically until canceled.',
          'The user authorizes recurring charges for the selected plan and approved add-ons, seats, storage, or usage-based charges. Stripe or another payment processor may handle payment processing.',
        ],
      },
      {
        title: 'Customer data',
        body: [
          'The customer retains ownership of ranch, horse, document, buyer, ownership, medical, expense, and operational data entered into the service.',
          'XBAR LLC may host, process, transmit, display, secure, back up, and use that data as needed to provide and improve the service.',
        ],
      },
      {
        title: 'No professional advice',
        body: [
          'XBAR does not provide legal, veterinary, medical, tax, accounting, insurance, registry, appraisal, brokerage, or financial advice.',
          'Generated forms, templates, alerts, readiness scores, proof summaries, and buyer packet workflows are operational aids only. Users should consult qualified professionals before relying on them.',
        ],
      },
      {
        title: 'Buyer packets',
        body: [
          'Buyer-facing profiles, sale packets, shared links, public packets, and generated documents contain information supplied, selected, approved, or released by the user.',
          'XBAR LLC does not independently verify horse identity, registration status, title, ownership, lien status, medical condition, sale terms, or health records. Buyers and sellers must independently verify all information.',
        ],
      },
      {
        title: 'Limitation of liability',
        body: [
          'To the maximum extent permitted by law, XBAR LLC is not liable for lost profits, lost sales, horse injury, buyer disputes, registration issues, transfer disputes, veterinary decisions, inaccurate user data, third-party service failures, data loss, indirect damages, consequential damages, special damages, or punitive damages.',
          'To the maximum extent permitted by law, XBAR LLC total liability for claims arising from the service is limited to the amount paid by the customer to XBAR during the three months before the event giving rise to the claim.',
        ],
      },
      {
        title: 'Term, suspension, and termination',
        body: [
          'The agreement begins when the user first accesses the service and continues while the account and any subscription remain active.',
          'XBAR LLC may suspend or terminate access for violation of these Terms or the acceptable use policy, failure to pay, or suspected security issues, with or without notice as circumstances require.',
          'The customer may end the agreement at any time by canceling the subscription and deleting the account through the workflows made available in the service. Customers should export critical records before deleting data or closing an account.',
          'Sections covering customer data, limitation of liability, and governing law survive termination or expiration of the agreement.',
        ],
      },
      {
        title: 'Assignment',
        body: [
          'The customer may not assign these Terms or transfer the account without the prior written consent of XBAR LLC.',
          'XBAR LLC may assign these Terms in connection with a merger, acquisition, or sale of all or substantially all of its assets, with notice to the customer.',
        ],
      },
      {
        title: 'Entire agreement',
        body: [
          'These Terms, together with the privacy policy, billing policy, and acceptable use policy referenced in the service, constitute the entire agreement between the customer and XBAR LLC regarding the service.',
          'These Terms supersede prior oral or written understandings between the customer and XBAR LLC on the same subject.',
        ],
      },
      {
        title: 'Governing law',
        body: [
          // Founder guidance (not printed): venue and dispute language should be reviewed by counsel before final launch.
          'Unless a separate written agreement states otherwise, these Terms are governed by the laws of the State of Texas, without regard to conflict-of-law rules.',
        ],
      },
      {
        title: 'Contact us',
        body: [contactParagraph('these Terms')],
      },
    ],
  },
  {
    id: 'privacy',
    title: 'XBAR LLC Privacy Policy',
    shortTitle: 'Privacy Policy',
    purpose:
      'Learn what XBAR collects, who can see your records and how to manage shared links, device permissions and account data.',
    lastUpdated: 'January 1, 2027',
    suggestedFileName: 'xbar-llc-privacy-policy.html',
    notice: 'Operational baseline only. Confirm final privacy obligations with counsel before public launch.',
    sections: [
      {
        title: 'Information collected',
        body: [
          'XBAR LLC collects the name, email address and sign-in details you provide for your account, along with your ranch profile, workspace invitations, roles and support messages. If you use a sign-in provider such as Google, XBAR receives account information from that provider to sign you in.',
          'Records you enter or upload may include names and contact details of owners, buyers and staff, horse registration and care records, ownership documents, signatures, photos and videos. XBAR can read text from documents and photos to suggest record details for your review.',
          'When you record a sale, bill, payment or expense, XBAR uses the amounts, dates, receipts and other details you enter to prepare ranch records and reports. Keep unrelated personal financial and medical information out of uploads.',
          'For paid subscriptions, XBAR uses plan details, billing identifiers and payment status to manage access. Payment processors such as Stripe handle card details. XBAR does not store full payment card numbers in the application database.',
        ],
      },
      {
        title: 'How information is used',
        body: [
          'XBAR uses information to provide the service, authenticate users, sync workspaces, generate documents, organize proof records, create buyer packets, process subscriptions, provide support, improve reliability, maintain security, and comply with legal obligations.',
          'XBAR does not sell ranch, horse, buyer, ownership, medical, or document data to advertisers.',
        ],
      },
      {
        title: 'Who can see your records',
        body: [
          'Workspace roles determine which records members can access. In Settings, authorized users can review roles, choose access when inviting someone and revoke pending invitations.',
          'When you share a listing or buyer packet, recipients may see horse details, sale information, photos and any documents included in the packet. Review the content first, including names, signatures and contact details visible in images. Share information about other people only with their permission.',
          'Anyone with a public listing link can view it. A private link includes an access token and can also be forwarded. In Sale listings, choose Require token to restrict a public link. For a private listing, choose Rotate token from its menu to replace the current token. Changing access cannot recall copies already downloaded, emailed or saved elsewhere.',
          'If you use a social sharing option, the social network receives the link to prepare your post. Keep private links out of public posts.',
        ],
      },
      {
        title: 'When you view a listing or contact a seller',
        body: [
          'XBAR may count visits to a listing. When you send a question, request a call or records, make an offer or use the packet download form, the seller’s workspace receives your name, any contact details, message or offer you provide, and the action you took. The seller can use this information to follow up.',
        ],
      },
      {
        title: 'Camera, files and location',
        body: [
          'When you take a photo or select a file, XBAR uses it for the record or document you are working on. You can select an existing file instead of using the camera and manage camera access in your browser or device settings.',
          'Weather sends your place search and forecast coordinates to Open-Meteo. If you choose Use my location and grant location permission, the forecast request includes your device coordinates. You can search by town instead and turn off location permission in your browser or device settings.',
        ],
      },
      {
        title: 'Third-party providers',
        body: [
          'XBAR uses Vercel to host the website and Supabase for sign-in, cloud records and file storage. Providers may process the information needed to deliver email, handle payments, process documents, monitor errors or measure usage. Hosting providers may receive technical details such as IP address and browser type when you connect.',
        ],
      },
      {
        title: 'Storage on your device and in the cloud',
        body: [
          'XBAR uses browser storage on your device for preferences, sessions, records and files. In a connected workspace, XBAR also sends records and files to cloud services for storage and sync. Some files may exist only on one device.',
          'Clearing site data can remove local records and files without deleting cloud copies. Before clearing storage or closing your account, save your originals. If your role allows it, use Export backup under Backups in Settings. Check which files the export includes and keep a separate copy of original horse photos.',
        ],
      },
      {
        title: 'Retention and deletion',
        body: [
          'XBAR generally retains data while the account or workspace is active and as needed for backups, legal obligations, security, billing and dispute resolution.',
          'When signed in to a cloud account, use Delete account in Settings to request permanent deletion. This can erase workspaces you own. If other members share a workspace you own, deletion may be blocked until ownership is resolved. Records in workspaces owned by others may remain.',
        ],
      },
      {
        title: 'Your choices and rights',
        body: [
          'You can review and edit records within your workspace permissions. To request access, correction or deletion, or to ask us to stop sharing your personal information, use the contact below. You can also contact us if a listing or document includes your information and you do not have an XBAR account. Do not send passwords or private access tokens.',
          'XBAR handles such requests within a reasonable time and as required by applicable law. Deleting data may limit or end use of the service.',
        ],
      },
      {
        title: 'Cookies and similar technologies',
        body: [
          'XBAR may use cookies or similar technologies for authentication, preferences, and security. Users can control cookies through their browser settings. Some features of the service may not work if cookies are disabled.',
          'The public website measures page visits, referring sites and clicks on sign-in, sign-up and sample packet links. Its analytics script skips those events when your browser signals Do Not Track or Global Privacy Control.',
          'Separately, XBAR may record app activity and errors to diagnose problems. These events can include your user and workspace identifiers.',
        ],
      },
      {
        title: "Children's privacy",
        body: [
          'The service is intended for adults and is not directed to children. XBAR does not knowingly collect personal information from children. If XBAR learns that it has collected personal information from a child, XBAR will take steps to delete it.',
        ],
      },
      {
        title: 'Security',
        body: [
          'XBAR uses reasonable safeguards, including HTTPS for connections to the hosted service, sign-in checks and workspace access controls. No online system can be guaranteed completely secure. Users are responsible for protecting passwords and controlling workspace invitations. Protect your device, backup files and private links too.',
        ],
      },
      {
        title: 'Contact us',
        body: [contactParagraph('this Privacy Policy')],
      },
    ],
  },
  {
    id: 'subscription-billing',
    title: 'XBAR LLC Subscription, Billing, Cancellation, and Refund Policy',
    shortTitle: 'Billing Policy',
    purpose:
      'Commercial charging language for paid plans, recurring billing, cancellations, refunds, plan changes, taxes, and payment processors.',
    lastUpdated: legalLastUpdated,
    suggestedFileName: 'xbar-llc-subscription-billing-refund-policy.html',
    notice: 'Use this as billing transparency language and confirm refund rules before launch.',
    sections: [
      {
        title: 'Paid plans',
        body: [
          'XBAR offers paid subscription plans for ranch, barn, breeder, and horse operation workflows. Features, limits, seats, storage, templates, buyer packet tools, and advanced workflows may vary by plan.',
        ],
      },
      {
        title: 'Automatic renewal',
        body: [
          'Unless otherwise stated at checkout, paid subscriptions renew automatically for successive terms of the same length (monthly or annual, as selected) until canceled. By subscribing, the customer authorizes recurring charges to the payment method on file.',
        ],
      },
      {
        title: 'Cancellation and refunds',
        body: [
          'Customers may cancel future renewal through the billing portal or support workflow made available by XBAR. Unless required by law or separately agreed in writing, XBAR does not provide refunds or credits for partial months, unused features, inactive accounts, plan downgrades, unused storage, or failure to cancel before renewal.',
        ],
      },
      {
        title: 'Taxes and processors',
        body: [
          'Taxes, payment authorization, invoices, receipts, and payment method updates may be handled by Stripe or another payment processor. Customers are responsible for applicable taxes, bank charges, failed payment fees, chargebacks, and amounts required by the selected subscription.',
        ],
      },
      {
        title: 'Contact us',
        body: [contactParagraph('this billing policy')],
      },
    ],
  },
  {
    id: 'equine-records-disclaimer',
    title: 'XBAR LLC Equine Records, Listings, and Professional Advice Disclaimer',
    shortTitle: 'Equine Disclaimer',
    purpose:
      'Specific disclaimer for horse records, buyer packets, Coggins, veterinary data, title transfer, ownership claims, and generated documents.',
    lastUpdated: legalLastUpdated,
    suggestedFileName: 'xbar-llc-equine-records-buyer-packet-disclaimer.html',
    notice: 'This is a product disclaimer, not a substitute for transaction-specific contracts or professional advice.',
    sections: [
      {
        title: 'User-supplied records',
        body: [
          'Horse records, buyer packets, sale information, medical notes, veterinary data, ownership fields, title records, documents, images, and generated summaries are supplied, uploaded, selected, or approved by users. XBAR LLC does not independently inspect horses, verify registry records, confirm lien status, validate veterinary conclusions, authenticate signatures, or guarantee that user-supplied records are complete or accurate.',
        ],
      },
      {
        title: 'Buyer verification required',
        body: [
          'Buyer-facing packets are informational tools only. Buyers should independently verify registration, identity, ownership, liens, health status, Coggins, veterinary history, soundness, performance claims, breeding status, insurance status, possession, and sale terms before payment or transfer.',
        ],
      },
      {
        title: 'No veterinary or transfer advice',
        body: [
          'XBAR care status and transfer workflows are operational tracking tools only. XBAR does not determine veterinary treatment, legal ownership, lien priority, registry eligibility, escrow status, or transfer validity.',
        ],
      },
      {
        title: 'Generated documents',
        body: [
          'Generated documents, templates, packets, and pre-filled forms are drafting aids. Users must review all generated content before signing, sending, filing, or relying on it.',
        ],
      },
      {
        title: 'Contact us',
        body: [contactParagraph('this disclaimer')],
      },
    ],
  },
  {
    id: 'trademark-notice',
    title: 'XBAR LLC Trademark, Brand, and Attribution Notice',
    shortTitle: 'Trademark Notice',
    purpose:
      'Trademark and brand notice for XBAR LLC, XBAR, product names, logo, app marks, and buyer packet attribution.',
    lastUpdated: legalLastUpdated,
    suggestedFileName: 'xbar-llc-trademark-brand-notice.html',
    notice: 'Brand notice for XBAR LLC marks and buyer packet attribution.',
    // Founder guidance (not printed on customer documents): use TM for
    // unregistered marks. Do not use the registered trademark symbol unless
    // registration is complete.
    sections: [
      {
        title: 'XBAR marks',
        body: [
          'XBAR LLC™ and XBAR™ are trademarks of XBAR LLC unless otherwise stated. The XBAR logo, product and feature names, graphics, icons, and trade dress may also be trademarks, service marks, or brand identifiers of XBAR LLC.',
          'The ™ symbol gives notice that XBAR LLC claims trademark rights. The registered trademark symbol should not be used unless and until a mark is registered with the appropriate trademark office.',
        ],
      },
      {
        title: 'No license without permission',
        body: [
          'Use of the XBAR name, logo, screenshots, product interface, buyer packet marks, marketing copy, or brand assets does not grant ownership or a license except as expressly allowed in writing by XBAR LLC.',
        ],
      },
      {
        title: 'Buyer packet attribution',
        body: [
          'Buyer packets, generated documents, and shared links may identify that they were generated using XBAR. That attribution does not mean XBAR verified the horse, seller, buyer, price, ownership, health, title, or transaction terms.',
        ],
      },
      {
        title: 'Contact us',
        body: [contactParagraph('this trademark notice')],
      },
    ],
  },
  {
    id: 'acceptable-use',
    title: 'XBAR LLC Acceptable Use and Content Policy',
    shortTitle: 'Acceptable Use',
    purpose: 'Rules for uploads, buyer packets, records, misuse, account security, and prohibited content.',
    lastUpdated: legalLastUpdated,
    suggestedFileName: 'xbar-llc-acceptable-use-content-policy.html',
    notice: 'Operational baseline for account enforcement and content standards.',
    sections: [
      {
        title: 'Accurate records',
        body: [
          'Users may not knowingly upload, create, approve, or share false, altered, misleading, unauthorized, or incomplete records intended to mislead buyers, owners, registries, veterinarians, insurers, lenders, courts, tax authorities, or other third parties.',
        ],
      },
      {
        title: 'Authorized content only',
        body: [
          'Users should upload only documents, images, records, and personal information they have the right to store, process, and share. This includes buyer information, owner information, veterinary documents, contracts, signatures, and financial records.',
        ],
      },
      {
        title: 'Shared links and public content',
        body: [
          'Users are responsible for reviewing buyer-facing content before sharing any link. Public or token-based links may be forwarded beyond the original recipient. Sensitive internal notes, medical details, financial records, private owner information, and unverified documents should not be released unless the user has authority and a legitimate reason to share them.',
        ],
      },
      {
        title: 'Contact us',
        body: [contactParagraph('this policy')],
      },
    ],
  },
];

export const legalDocumentById: Record<LegalDocumentId, LegalDocument> = legalDocuments.reduce(
  (accumulator, legalDoc) => {
    accumulator[legalDoc.id] = legalDoc;
    return accumulator;
  },
  {} as Record<LegalDocumentId, LegalDocument>,
);

export function getLegalDocument(id: LegalDocumentId) {
  return legalDocumentById[id];
}

function escapeHtml(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function legalDocumentToHtml(legalDoc: LegalDocument) {
  // The printable document carries no draft metadata: the internal `notice`
  // field is founder guidance and is intentionally not rendered here.
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(legalDoc.title)}</title><style>body{font-family:Arial,sans-serif;margin:42px;color:#17202a;line-height:1.55}header{border-bottom:2px solid #17202a;margin-bottom:24px;padding-bottom:16px}h1{font-size:26px;margin:0 0 8px}h2{font-size:15px;margin-top:24px;text-transform:uppercase;letter-spacing:.08em}p{font-size:13px}.footer{margin-top:28px;color:#667;font-size:12px;border-top:1px solid #d8dee6;padding-top:12px}</style></head><body><header><h1>${escapeHtml(legalDoc.title)}</h1><div>XBAR LLC™ · Last updated ${escapeHtml(legalDoc.lastUpdated)}</div></header>${legalDoc.sections.map((section) => `<section><h2>${escapeHtml(section.title)}</h2>${section.body.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')}</section>`).join('')}<div class="footer">XBAR LLC™. XBAR™ and related marks are trademarks or service marks of XBAR LLC. Generated by XBAR LLC.</div></body></html>`;
}

export function openPrintableLegalDocument(legalDoc: LegalDocument) {
  const preview = window.open('', '_blank', 'noopener,noreferrer');
  if (!preview) return false;
  preview.document.write(legalDocumentToHtml(legalDoc));
  preview.document.close();
  preview.focus();
  return true;
}

export function downloadLegalHtml(legalDoc: LegalDocument): Promise<FileSaveResult> {
  return saveTextAsFile(legalDoc.suggestedFileName, legalDocumentToHtml(legalDoc), 'text/html;charset=utf-8');
}
