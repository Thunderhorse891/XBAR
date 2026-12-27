import { useMemo } from 'react';
import { ChevronDown, ScanLine } from 'lucide-react';
import type { DocumentRecord, HorseRecord, ReviewedDates } from '@/types/xbar';
import { dateLabels, documentDateSourceKey, validReviewedDates } from '@/lib/documentDateReview';
import { extractDocumentEntities } from '@/lib/xbarRuntime';
import './documentEvidence.css';

const labels = {
  horseName: 'Horse',
  registry: 'Registry',
  registrationNumber: 'Registration',
  microchipId: 'Microchip',
  ...dateLabels,
  examDate: 'Exam date',
  sex: 'Sex',
  color: 'Color',
  breed: 'Breed',
  foaledOn: 'Foaled',
  sire: 'Sire',
  sireRegistration: 'Sire registration',
  dam: 'Dam',
  damRegistration: 'Dam registration',
  ownerName: 'Owner',
  veterinarian: 'Veterinarian',
} as const;

type Props = {
  document: DocumentRecord;
  horse?: HorseRecord;
  disabled: boolean;
  edits?: ReviewedDates;
  onEdit: (draft: ReviewedDates) => void;
};

/** Seller-only source details. Preserve every page, including the second
 * identity in an ambiguous file, instead of displaying the first guess alone. */
export function DocumentEvidence({ document, horse, disabled, edits, onEdit }: Props) {
  const { type } = document;
  const extractedTextPreview = document.extractedTextPreview ?? '';
  const pages = useMemo(
    () =>
      extractedTextPreview.split('\f').map((text, index) => ({
        number: index + 1,
        text: text.trim(),
        fields: extractDocumentEntities({ fileName: '', previewText: text, inferredType: type }),
      })),
    [extractedTextPreview, type],
  );
  const sourceKey = documentDateSourceKey(document);
  const review = edits ?? document.reviewedDates;
  const values = review && validReviewedDates(document, review) ? review.values : {};
  const healthRecord = type === 'Coggins' || type === 'Vet Record';
  return (
    <details className="document-evidence">
      <summary>
        <ScanLine size={17} aria-hidden="true" />
        Check source and dates
        <ChevronDown size={17} aria-hidden="true" />
      </summary>
      {horse && (
        <p>
          <strong>Selected profile</strong>
          <br />
          {horse.name} · {horse.registrationNumber || horse.aqhaNumber || 'No registration'} ·{' '}
          {horse.microchipId || 'No microchip'}
        </p>
      )}
      {pages.map((page) => (
        <section key={page.number}>
          <strong>Page {page.number}</strong>
          <dl>
            {(Object.keys(labels) as (keyof typeof labels)[]).map((field) => {
              const value = page.fields[field];
              if (!value || (field === 'examDate' && type === 'Coggins')) return null;
              return (
                <div key={field}>
                  <dt>{labels[field]}</dt>
                  <dd>{value}</dd>
                </div>
              );
            })}
          </dl>
          <blockquote>{page.text || 'No readable text. Open the original to check this page.'}</blockquote>
        </section>
      ))}
      {document.identityReviewRequired ? (
        <p className="field-error">Separate conflicting sources before approval.</p>
      ) : (
        <>
          <p>Leave unreadable dates blank. Approve to save corrections.</p>
          {(Object.keys(dateLabels) as Array<keyof typeof dateLabels>).map((field) => {
            if (!healthRecord && (field === 'collectionDate' || field === 'testDate')) return null;
            return (
              <label key={field}>
                {dateLabels[field]}
                {Object.prototype.hasOwnProperty.call(values, field)
                  ? ' · Seller correction'
                  : !document.entities[field]
                    ? ' · Unknown'
                    : ''}
                <input
                  className="field-input"
                  type="date"
                  aria-label={dateLabels[field]}
                  value={values[field] ?? document.entities[field] ?? ''}
                  disabled={disabled}
                  onChange={(event) => onEdit({ sourceKey, values: { ...values, [field]: event.currentTarget.value } })}
                />
              </label>
            );
          })}
        </>
      )}
    </details>
  );
}
