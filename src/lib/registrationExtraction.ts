// Pure text → structured-field extraction for equine registration papers.
//
// Registration certificates (AQHA, APHA, Jockey Club, etc.) carry the facts a
// horse profile needs — registered name, registration number, sex, color,
// sire and dam with their own registration numbers — but OCR flattens the form
// into one noisy line of text. This module turns that text back into fields.
//
// It is deliberately dependency-free (no browser, no tesseract) so it can be
// unit tested directly and reused anywhere. The browser OCR/PDF plumbing lives
// in documentIntelligence.ts and hands its output here.
import type { HorseSex } from '../types/xbar.js';
import { readLabeledDate } from '../../api/_lib/printed-date.js';
import { readRegistryIdentifiers } from '../../api/_lib/registry-identifiers.js';

export interface RegistrationFields {
  identityReviewRequired?: boolean;
  horseName?: string;
  registrationNumber?: string;
  registry?: string;
  sex?: HorseSex;
  color?: string;
  breed?: string;
  foaledOn?: string;
  sire?: string;
  sireRegistration?: string;
  dam?: string;
  damRegistration?: string;
  ownerName?: string;
}

// Registry bodies whose presence identifies the paper and whose codes prefix
// registration numbers. Longest-first so "APHC" wins over "AHA" etc.
const REGISTRIES = ['AQHA', 'APHA', 'ApHC', 'APHC', 'JC', 'USEF', 'AHA', 'ABRA', 'PtHA', 'IBHA', 'PHBA', 'APHASSOC'];

// Known coat colors, longest phrases first so "blue roan" beats "roan" and
// "red dun" beats "dun". Matched case-insensitively as whole words.
const COLORS = [
  'blue roan',
  'red roan',
  'bay roan',
  'strawberry roan',
  'red dun',
  'dark bay',
  'dark brown',
  'liver chestnut',
  'flea-bitten gray',
  'flea bitten gray',
  'dapple gray',
  'dapple grey',
  'grullo',
  'grulla',
  'palomino',
  'buckskin',
  'cremello',
  'perlino',
  'champagne',
  'chestnut',
  'sorrel',
  'chocolate',
  'brown',
  'black',
  'bay',
  'gray',
  'grey',
  'roan',
  'dun',
  'white',
  'gold',
  'cream',
  'pinto',
  'tobiano',
  'overo',
  'paint',
];

const OWNER_LABELS = 'current\\s+owner|recorded\\s+owner|owner\\s+of\\s+record|owner';

/*
 * A line holding nothing but a word that qualifies a following `Name` field.
 * Used to tell a label OCR split across a line break ("Association" / "Name:
 * AQHA") from letterhead sitting above a genuine field ("Blue River Farm" /
 * "Name: BLUE MOON"), which carries more than the bare qualifier.
 */
const QUALIFIER_ONLY_LINE =
  /^(?:association|farm|ranch|stable|stables|barn|registry|company|corporation|club|owner|breeder|sire|dam)$/i;

/** Missing pedigree sentinels are absence, never a parent identity. */
export function normalizePedigreeValue(value?: string): string | undefined {
  const trimmed = value?.trim();
  return trimmed && !/^(?:unknown|n\/?a|not\s+recorded|pending)\.?$/i.test(trimmed) ? trimmed : undefined;
}

function parentLabel(label: 'sire' | 'dam') {
  return `${label}(?:['’]s)?(?:\\s+name)?|name\\s+of\\s+${label}`;
}

// Match qualified ancestors as a whole so their inner Sire/Dam token cannot
// become a top-level parent. They still delimit the subject and parent values.
const PEDIGREE_LABEL = `(?:name\\s+of\\s+)?(?:sire|dam)\\s+of\\s+(?:the\\s+)?(?:sire|dam)|(?:sire|dam)(?:['’]s)\\s+(?:sire|dam)|(?:paternal|maternal)\\s+(?:grand\\s*)?(?:sire|dam)|grand\\s*(?:sire|dam)|${parentLabel('sire')}|${parentLabel('dam')}`;

// Label tokens that mark the start of the *next* field. A captured value stops
// when one of these appears, so "Sire: SHINING SPARK Dam: ..." splits cleanly.
const STOP_LABELS = [
  'registered\\s+name',
  'name\\s+of\\s+horse',
  "horse(?:['’]s)?\\s+name",
  'animal\\s+name',
  'registration',
  'reg\\.?\\s*(?:no|number|#)',
  'certificate',
  'registry',
  'association',
  'foaled',
  'foaling',
  'date\\s+foaled',
  'birth',
  'sex',
  'gender',
  'colou?r',
  'breed',
  PEDIGREE_LABEL,
  'breeder',
  OWNER_LABELS,
  'microchip',
  'markings?',
  'tattoo',
  'height',
  'dna',
  'panel',
  'signature',
  // NB: no bare 'number'. A real registered name can contain "Number" ("LUCKY
  // NUMBER SEVEN"), and a bare stop there truncated it to "LUCKY". The horse's
  // own "Registration Number" field is already caught by 'registration' and
  // 'reg no/number' above, so the bare token only ever did harm.
];

const STOP_GROUP = STOP_LABELS.join('|');
/** Canonical neighboring field labels for source identity readers. */
export const registrationFieldLabelPattern = STOP_GROUP;
const SEX_VALUE = '(?:gelding|stallion|stud|colt|filly|mare)';
const COLOR_VALUE = `(?:${COLORS.map((color) => color.replace(/[-\s]/g, '[-\\s]')).join('|')})`;

function normalizeWhitespace(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}

// Remove field dividers and scan rules, preserving attached punctuation such
// as *RAFFLES, -STAR, quoted names and apostrophes. A single dot or dash is a
// divider only when followed by whitespace; repeated runs represent rules.
const LEADING_SEPARATORS = /^(?:(?:[|;,:#=\u2022\u00b7]+|[_.\-\u2013\u2014~]{2,}|[_.\-\u2013\u2014~](?=\s))\s*)+/;

function cleanFieldValue(value: string | undefined): string | undefined {
  return value
    ?.trim()
    .replace(LEADING_SEPARATORS, '')
    .replace(/[|;,:_.\-\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Capture the text that follows a label, up to (but not including) the next
 * known field label or the end of the string.
 */
interface LabeledField {
  value: string;
  start: number;
  end: number;
}

function labeledField(text: string, labelPattern: string, stopGroup = STOP_GROUP): LabeledField | undefined {
  const label = text.match(new RegExp(`\\b(?:${labelPattern})\\b`, 'i'));
  if (!label || label.index === undefined) return undefined;
  const labelEnd = label.index + label[0].length;
  const rawRemainder = text.slice(labelEnd);
  const remainder = cleanFieldValue(rawRemainder);
  if (!remainder) return undefined;
  // A complete next-field label means the current field is empty. A bare
  // label word can still be data, as in COLOR ME BLUE or OWNER OF THE RANCH.
  if (new RegExp(`^(?:${stopGroup})\\s*[:#=|]`, 'i').test(remainder)) return undefined;
  if (stopGroup === STOP_GROUP && /^(?:registration|reg\.?)\s*(?:(?:number|no\.?)\b|#)/i.test(remainder)) {
    return undefined;
  }
  // Ruled blanks can be followed by labels with no colon. Recognize a whole
  // field/value pair, not a label word alone (COLOR ME BLUE is still a name).
  const ruled = /^\s*[:#]?\s*(?:[|;=\u2022\u00b7]+|[_.\-\u2013\u2014~]{2,})/.test(rawRemainder);
  if (ruled) {
    /*
     * A sex/colour pair means the labelled field was EMPTY only when the pair
     * is the whole of what follows -- that is, when another field or the end of
     * the text comes next. Matching the pair alone discards real names that
     * merely begin with a field word: "COLOR BAY DREAM" is a horse, and the
     * only thing separating it from an empty name field above a "Color Bay"
     * field is that "DREAM" follows.
     */
    if (
      new RegExp(
        `^(?:(?:sex|gender)\\s+${SEX_VALUE}|colou?r\\s+${COLOR_VALUE})\\b(?=\\s*$|\\s+(?:${STOP_GROUP})\\b)`,
        'i',
      ).test(remainder)
    ) {
      return undefined;
    }
    if (
      stopGroup === PARENT_STOP_GROUP &&
      new RegExp(`^(?:${parentLabel('sire')}|${parentLabel('dam')})\\b`, 'i').test(remainder)
    ) {
      return undefined;
    }
  }
  const match = remainder.match(new RegExp(`^(.+?)(?=\\s+(?:${stopGroup})\\b|$)`, 'i'));
  const value = cleanFieldValue(match?.[1]);
  if (!value || value.length < 2) return undefined;
  const start = text.indexOf(value, labelEnd);
  return start >= 0 ? { value, start, end: start + value.length } : undefined;
}

function labeledValue(text: string, labelPattern: string, stopGroup = STOP_GROUP): string | undefined {
  return labeledField(text, labelPattern, stopGroup)?.value;
}

/** Registry-prefixed or bare registration number, e.g. "AQHA 5551234" or "X0123456". */
const STANDARD_REGISTRATION =
  /\b(?:registration|reg\.?)\s*(?:no|number|#)?\.?\s*[:#-]?\s*([A-Z]{0,5}\s*-?\s*\d[\d\s-]{3,}\d[A-Z]*)/i;
// Four digits can be a year or part of a pedigree. Accept a short ID only
// with an explicit number label and a prefix printed with the digits.
const SHORT_REGISTRATION =
  /\b(?:registration|reg\.?)\s*(?:number|no\.?|#)\s*[:#-]?\s*([A-Z]{1,4}\d{4}[A-Z]*)\b(?![-/]\d)/i;
const REGISTRATION_NUMBER_FIELD = new RegExp([STANDARD_REGISTRATION.source, SHORT_REGISTRATION.source].join('|'), 'i');

export function normalizeDocumentIdentityText(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findRegistrationNumber(text: string): { number?: string; registry?: string } {
  const prefixed = readRegistryIdentifiers(text, REGISTRIES);
  if (prefixed.some((entry) => entry.ambiguous)) return {};
  // Labeled form keeps whatever token follows the label, so "AQHA1234567" is
  // preserved whole while a bare "5551234" stays numeric.
  const labeled = text.match(REGISTRATION_NUMBER_FIELD);
  if (labeled) {
    const raw = (labeled[1] ?? labeled[2]).replace(/[\s-]/g, '').toUpperCase();
    const prefix = raw.match(/^[A-Z]{2,5}/)?.[0];
    const registry = prefix && REGISTRIES.map((r) => r.toUpperCase()).includes(prefix) ? prefix : undefined;
    // Keep the registration number registry-free; the registry is its own field.
    return { number: registry ? raw.slice(registry.length) : raw, registry };
  }

  const distinct = new Set(prefixed.map((entry) => entry.registry + entry.number));
  // Unlabeled pedigree charts carry several ancestors. The first ID is not
  // evidence of the subject horse's identity.
  return distinct.size === 1 ? prefixed[0] : {};
}

function mapSex(raw: string | undefined): HorseSex | undefined {
  if (!raw) return undefined;
  const value = raw.toLowerCase();
  if (/\bgeld/.test(value)) return 'Gelding';
  if (/\b(stallion|stud)\b/.test(value)) return 'Stud';
  if (/\bcolt\b/.test(value)) return 'Colt';
  if (/\bfill/.test(value)) return 'Filly';
  if (/\bmare\b/.test(value)) return 'Mare';
  return undefined;
}

function findSex(text: string, allowUnlabeled = true): HorseSex | undefined {
  const labeled = mapSex(labeledValue(text, 'sex|gender'));
  if (labeled) return labeled;
  if (!allowUnlabeled) return undefined;
  // Unlabeled prose is usable only within an unambiguous subject section.
  return mapSex(text.match(/\b(gelding|stallion|stud|colt|filly|mare)\b/i)?.[0]);
}

function findColor(text: string, allowUnlabeled = true): string | undefined {
  const labeled = labeledValue(text, 'colou?r');
  if (labeled) {
    const known = COLORS.find((color) => new RegExp(`\\b${color.replace(/[-\s]/g, '[-\\s]')}\\b`, 'i').test(labeled));
    const value = known ?? labeled.split(/\s+/).slice(0, 2).join(' ');
    return titleCase(value);
  }
  if (!allowUnlabeled) return undefined;
  const found = COLORS.find((color) => new RegExp(`\\b${color.replace(/[-\s]/g, '[-\\s]')}\\b`, 'i').test(text));
  return found ? titleCase(found) : undefined;
}

function findFoaledOn(text: string): string | undefined {
  return readLabeledDate(text, [
    'foaled|foaling(?:\\s+date)?|date\\s+foaled|foal\\s+date|born|birth\\s*date|date\\s+of\\s+birth',
  ])?.value;
}

// Boundaries that end a sire/dam entry. Deliberately excludes reg/registration
// so a parent's own "Reg No 0011223" tail stays inside the captured chunk.
// Pedigree labels are bounded by the assertion scan, not bare words in a name.
const PARENT_STOP_GROUP = [
  'breeder',
  OWNER_LABELS,
  'foaled',
  'foaling',
  'colou?r',
  'sex',
  'gender',
  'markings?',
  'microchip',
  'tattoo',
  'height',
  'dna',
  'panel',
  'signature',
  'breed',
].join('|');

// Numeric metadata belongs to its own field, never to the parent's registration.
// Before a parent ID, require field punctuation so CALL MY PHONE remains a
// name. After an ID, a labeled numeric field is clear without punctuation.
// Keep these boundaries parent-local: bare STOP_LABELS additions would change
// the horse-name and microchip readers. Reg/registration stay inside the entry
// because they can introduce the parent's own identifier.
const PARENT_METADATA_LABEL =
  `(?:phone|telephone|tel|(?:mobile|cell)(?:\\s+phone)?|fax|contact|` +
  `ueln|universal\\s+equine\\s+life\\s+number|passport|` +
  `date\\s+of\\s+birth|birth\\s*date|dob|date\\s+foaled|year\\s+foaled|date|born|weight|` +
  `invoice|lot|batch|account|member|reference|document|certificate|registry|association|postal|zip` +
  `)(?:\\s+(?:number|no|id|code))?\\.?`;
const PARENT_METADATA_FIELD = new RegExp(`(?:^|[\\s|;,:])${PARENT_METADATA_LABEL}\\s*[:#=]`, 'i');
const PARENT_NUMERIC_METADATA_FIELD = new RegExp(`(?:^|[\\s|;,:])${PARENT_METADATA_LABEL}\\s+(?=[+(]?\\d)`, 'i');

const PARENT_REGISTRATION_PATTERN = `\\b(?:(${REGISTRIES.join('|')})\\s*[:#-]?\\s*)?([A-Z]?\\d[\\d\\s-]{3,}\\d[A-Z]*)\\b`;
const PARENT_REGISTRATION_END = new RegExp(`${PARENT_REGISTRATION_PATTERN}\\s*$`, 'i');

/** Collect every top-level parent assertion; contradictions always need review. */
function findParent(text: string, label: 'sire' | 'dam', hasSubjectSection: boolean) {
  const names = new Map<string, string>();
  const registrations = new Set<string>();
  const scopedRegistrations = new Set<string>();
  const registries = new Set<string>();
  const matches: RegExpExecArray[] = [];
  for (const match of text.matchAll(new RegExp(`\\b(?:${PEDIGREE_LABEL})\\b`, 'ig'))) {
    const previous = matches[matches.length - 1];
    if (!previous) {
      matches.push(match);
      continue;
    }
    const between = text.slice(previous.index + previous[0].length, match.index);
    const valuePrefix = cleanFieldValue(between)?.replace(/^["'‘’“”*–—]+$/, '');
    const ruledBlank = !valuePrefix && /^\s*[:#]?\s*(?:[|;=•·]+|[_.\-–—~]{2,})/.test(between);
    const explicitLabel = /^\s*[:#=|]/.test(text.slice(match.index + match[0].length));
    const assertionBoundary =
      valuePrefix &&
      (!/^(?:sire|dam)(?:['’]s)?$/i.test(match[0]) ||
        /[\n|;]\s*$/.test(between) ||
        PARENT_REGISTRATION_END.test(valuePrefix) ||
        !normalizePedigreeValue(valuePrefix));
    // A bare Sire/Dam inside MY SIRE IS GREAT is name data. A later assertion
    // needs label syntax, a row/column boundary, or a completed ID/sentinel.
    // Compare against the last accepted label, never an ignored name token.
    if (explicitLabel || ruledBlank || assertionBoundary) matches.push(match);
  }
  for (const [index, match] of matches.entries()) {
    if (!new RegExp(`^(?:${parentLabel(label)})$`, 'i').test(match[0])) continue;
    const rawEntry = text.slice(match.index, matches[index + 1]?.index);
    const valueSource = rawEntry.slice(match[0].length);
    // A generic full registration field after a parent's name, or a separate
    // Reg No row, may belong to the subject. Do not assign that uncertain first
    // identifier to the parent. A qualified "Dam Registration Number" and the
    // established inline parent-ID forms still carry explicit parent evidence.
    const unscopedField = valueSource.match(
      /\bregistration\s*(?:number\b|no\b\.?|#)\s*[:#-]?|(?:\n|[|;])\s*reg\.?\s*(?:number\b|no\b\.?|#)\s*[:#-]?/i,
    );
    const prefix = unscopedField ? valueSource.slice(0, unscopedField.index) : '';
    const unscopedFirstId =
      hasSubjectSection &&
      Boolean(cleanFieldValue(prefix)) &&
      !new RegExp(PARENT_REGISTRATION_PATTERN, 'i').test(prefix);
    const entry = normalizeWhitespace(rawEntry);
    const nextField = entry.match(PARENT_METADATA_FIELD);
    const chunk = labeledValue(entry.slice(0, nextField?.index), parentLabel(label), PARENT_STOP_GROUP);
    if (!chunk) continue;
    const regPattern = new RegExp(PARENT_REGISTRATION_PATTERN, 'ig');
    const regMatches = [...chunk.matchAll(regPattern)];
    const firstRegistration = regMatches[0];
    const firstEnd = firstRegistration ? firstRegistration.index + firstRegistration[0].length : chunk.length;
    // Once an ID is established, Phone 5551234567 is a neighboring numeric
    // field even without punctuation. Before that ID, PHONE can be the name.
    const numericField = chunk.slice(firstEnd).match(PARENT_NUMERIC_METADATA_FIELD);
    const identityEnd = numericField?.index === undefined ? chunk.length : firstEnd + numericField.index;
    for (const registration of regMatches) {
      if (registration.index >= identityEnd) break;
      const identifier = registration[2].replace(/[\s-]/g, '').toUpperCase();
      registrations.add(identifier);
      if (!unscopedFirstId) scopedRegistrations.add(identifier);
      if (registration[1]) registries.add(registration[1].toUpperCase());
    }
    const name = normalizePedigreeValue(
      chunk
        .slice(0, regMatches[0]?.index ?? chunk.length)
        .replace(/\s*(?:registration|reg\.?)(?:\s*(?:number|no|#))?\.?\s*[:#-]?\s*$/i, '')
        .replace(/[|;,:#.\-\s]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    );
    if (name && name.length >= 2) {
      const key = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
      if (!names.has(key)) names.set(key, name);
    }
  }
  const ambiguous = names.size > 1 || registrations.size > 1 || registries.size > 1;
  return {
    name: ambiguous ? undefined : names.values().next().value,
    registration: ambiguous ? undefined : scopedRegistrations.values().next().value,
    ambiguous,
  };
}

function findRegistry(text: string, fallback?: string): string | undefined {
  const found = REGISTRIES.find((registry) => new RegExp(`\\b${registry}\\b`, 'i').test(text));
  return found ? found.toUpperCase() : fallback;
}

function findHorseNames(text: string, lineStarts: Set<number>): LabeledField[] {
  // Keep candidates until the parent boundary is known. An explicit name in
  // the sire section must not displace the horse's earlier bare Name field.
  const candidates: LabeledField[] = [];
  // When OCR preserved the form's line breaks, a labeled name ends at its own
  // line. Flattening joins lines with a space, so without this a following
  // field whose label isn't in STOP_LABELS (e.g. "Year Foaled") leaks its
  // leading word into the name ("STAR Year"). Bound the value at the next real
  // line start; fall back to the flattened slice when the value is empty on the
  // label's line, so a value OCR wrapped onto the next line is still read.
  const orderedLineStarts = [...lineStarts].sort((a, b) => a - b);
  const lineBoundedField = (index: number, labelPattern: string): LabeledField | undefined => {
    const lineEnd = orderedLineStarts.find((start) => start > index) ?? text.length;
    // Only end the name at the line break when the NEXT line begins a new field
    // -- it carries field syntax (a colon/hash/equals) or a known label. A next
    // line with neither is a value OCR wrapped across the break ("LUCKY" /
    // "NUMBER SEVEN"), so read across it. This is what tells "STAR" above a
    // "Year Foaled:" field from "LUCKY" above its own continuation.
    if (lineEnd < text.length) {
      const nextEnd = orderedLineStarts.find((start) => start > lineEnd) ?? text.length;
      const nextLine = text.slice(lineEnd, nextEnd);
      const nextLineIsField = /[:#=]/.test(nextLine) || new RegExp(`\\b(?:${STOP_GROUP})\\b`, 'i').test(nextLine);
      if (nextLineIsField) {
        const bounded = labeledField(text.slice(index, lineEnd), labelPattern);
        if (bounded) return bounded;
      }
    }
    return labeledField(text.slice(index), labelPattern);
  };

  // Registries label the horse's name several ways. "Animal Name" and "Horse's
  // Name" are as explicit as "Registered Name"; missing them left the bare-Name
  // scan to reject the label as a qualifier and the horse came out unnamed.
  const explicitPattern = "registered\\s+name|name\\s+of\\s+horse|horse(?:['’]s)?\\s+name|animal\\s+name";
  for (const match of text.matchAll(new RegExp(`\\b(?:${explicitPattern})\\b`, 'ig'))) {
    const field = lineBoundedField(match.index!, explicitPattern);
    if (field) candidates.push({ ...field, start: field.start + match.index!, end: field.end + match.index! });
  }

  for (const match of text.matchAll(/\bname\b/gi)) {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index! + match[0].length);
    // Do not turn another qualified field (Association Name, Farm Name, etc.)
    // into horse data. A bare Name starts a field or follows a numeric value.
    const prefix = before.trim();
    const followsHeading =
      /\bcertificate\s+of\s+registration$/i.test(prefix) ||
      REGISTRIES.some((registry) => registry.toLowerCase() === prefix.toLowerCase());
    const followsCompleteField = new RegExp(
      `\\b(?:(?:sex|gender)\\s*[:#=-]?\\s*${SEX_VALUE}|colou?r\\s*[:#=-]?\\s*${COLOR_VALUE})$`,
      'i',
    ).test(prefix);
    if (!lineStarts.has(match.index!) && prefix && !/[\d|;]$/.test(prefix) && !followsHeading && !followsCompleteField)
      continue;
    if (/^\s+of\b/i.test(after)) continue;
    if (new RegExp(`\\b(?:sire|dam|${OWNER_LABELS}|breeder)(?:['’]s)?\\s*$`, 'i').test(before)) continue;
    if (new RegExp(`^\\s+(?:of\\s+)?(?:sire|dam|${OWNER_LABELS}|breeder)\\b`, 'i').test(after)) continue;
    const field = lineBoundedField(match.index!, 'name');
    if (field) candidates.push({ ...field, start: field.start + match.index!, end: field.end + match.index! });
  }
  return candidates;
}

function titleCase(value: string) {
  return value.replace(/\b\w/g, (char) => char.toUpperCase());
}

/**
 * Extract every field a registration paper can supply from raw (OCR'd) text.
 * The horse's own registration number is read from the text *above* the first
 * "sire"/"dam" label so it is never confused with a parent's number.
 */
export function extractRegistrationFields(rawText: string): RegistrationFields {
  // Retain line starts while flattening OCR whitespace. A bare Name below a
  // certificate heading is a field; Association Name on one line is not.
  const lines = rawText
    .split(/\r\n?|\n/)
    .map(normalizeWhitespace)
    .filter(Boolean);
  const lineStarts = new Set<number>();
  let offset = 0;
  lines.forEach((line, index) => {
    /*
     * A line start normally means "this is a field of its own", which is what
     * lets a bare `Name:` under a certificate heading be the horse's name.
     *
     * It must NOT do so when OCR has split a qualified label across the break:
     * "Association / Name: AQHA" is one label, and treating the second line as
     * a field names the horse after the association. The distinguishing signal
     * is that the previous line is the qualifier and NOTHING else -- real
     * letterhead reads "Blue River Farm", never a naked "Farm" -- so only a
     * bare qualifier line withholds the free pass.
     */
    const previous = index > 0 ? lines[index - 1] : undefined;
    const splitQualifiedLabel = previous !== undefined && QUALIFIER_ONLY_LINE.test(previous);
    if (!splitQualifiedLabel) lineStarts.add(offset);
    offset += line.length + 1;
  });
  const text = lines.join(' ');
  if (!text) return {};

  const horseNames = findHorseNames(text, lineStarts);
  // A labeled name such as DAM GOOD contains data, not a parent-field label.
  const parentIndex =
    [...text.matchAll(new RegExp(`\\b(?:${PEDIGREE_LABEL})\\b`, 'ig'))].find(
      (match) => !horseNames.some((name) => match.index >= name.start && match.index < name.end),
    )?.index ?? -1;
  const headText = parentIndex >= 0 ? text.slice(0, parentIndex) : text;
  // Newlines and spaces have equal width, so preserve parent row boundaries
  // without changing the offsets identified in the flattened subject text.
  const parentText = parentIndex >= 0 ? lines.join('\n').slice(parentIndex) : '';
  const horseName = horseNames.find((name) => parentIndex < 0 || name.start < parentIndex);

  const own = findRegistrationNumber(headText);
  const sire = findParent(parentText, 'sire', Boolean(headText.trim()));
  const dam = findParent(parentText, 'dam', Boolean(headText.trim()));

  const subjectNames = new Set(
    horseNames
      .filter((name) => parentIndex < 0 || name.start < parentIndex)
      .map((name) => normalizeDocumentIdentityText(name.value)),
  );
  const prefixedIds = readRegistryIdentifiers(headText, REGISTRIES);
  const unscopedIdentities =
    prefixedIds.some((entry) => entry.ambiguous) ||
    new Set(prefixedIds.map((entry) => entry.registry + entry.number)).size > 1;
  const subjectIds = [
    ...[...headText.matchAll(new RegExp(REGISTRATION_NUMBER_FIELD.source, 'gi'))].map((match) =>
      findRegistrationNumber(match[0]),
    ),
    ...prefixedIds,
  ];
  const subjectRegistrations = new Set(subjectIds.map((entry) => entry.number).filter(Boolean));
  const subjectRegistries = new Set(subjectIds.map((entry) => entry.registry).filter(Boolean));
  const identityReviewRequired =
    unscopedIdentities ||
    subjectNames.size > 1 ||
    subjectRegistrations.size > 1 ||
    subjectRegistries.size > 1 ||
    sire.ambiguous ||
    dam.ambiguous;

  const fields: RegistrationFields = {
    identityReviewRequired: identityReviewRequired || undefined,
    horseName: horseName?.value,
    registrationNumber: own.number,
    registry: findRegistry(text, own.registry),
    sex: findSex(headText, !unscopedIdentities),
    color: findColor(headText, !unscopedIdentities),
    breed: labeledValue(text, 'breed'),
    foaledOn: findFoaledOn(headText),
    sire: sire.name,
    sireRegistration: sire.registration,
    dam: dam.name,
    damRegistration: dam.registration,
    ownerName: labeledValue(text, OWNER_LABELS),
  };

  // Drop empty keys so callers can use `?? fallback` cleanly.
  (Object.keys(fields) as (keyof RegistrationFields)[]).forEach((key) => {
    if (!fields[key]) delete fields[key];
  });
  return fields;
}
