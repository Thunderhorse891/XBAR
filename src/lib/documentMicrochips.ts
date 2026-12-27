import { registrationFieldLabelPattern } from './registrationExtraction.js';

export function microchipKey(value: string): string | undefined {
  // Recognize complete ISO and legacy identifiers, including scanner separators.
  // Words such as UNKNOWN or scanned are missing information, not conflicting IDs.
  const key = value
    .replace(/^AVID\*/i, '')
    .replace(/[.*\s-]/g, '')
    .toLowerCase();
  // Some readers prefix the 15-digit ISO display with its application bit.
  if (/^0\d{15}$/.test(key)) return key.slice(1);
  return /^(?:\d{9}|\d{15}|1\d{15}|[a-f0-9]{10})$/.test(key) ? key : undefined;
}

function sourceMicrochipKeys(value: string): string[] {
  const tokens = value.trim().split(/\s+/);
  while (tokens.length && !/^(?:AVID\*)?[a-f0-9.*-]+$/i.test(tokens[tokens.length - 1])) tokens.pop();
  // A bare year after a complete ISO identifier is metadata, not an extra
  // scanner group that can repartition that identifier into shorter chips.
  if (
    /^(?:19|20)\d{2}$/.test(tokens[tokens.length - 1] ?? '') &&
    microchipKey(tokens.slice(0, -1).join(' '))?.length === 15
  )
    tokens.pop();
  type Parsed = { keys: string[]; complete: boolean };
  const parsed: Parsed[] = Array.from({ length: tokens.length + 1 }, () => ({ keys: [], complete: true }));
  // Retain every complete scanner-group partition. If more than one identity
  // interpretation is possible, their union forces review instead of choosing
  // the most convenient first/last value or maximizing consumed characters.
  for (let start = tokens.length - 1; start >= 0; start -= 1) {
    const candidates: Parsed[] = [];
    let joined = '';
    let previousKey: string | undefined;
    for (let end = start; end < tokens.length; end += 1) {
      const token = tokens[end];
      if (!/^(?:AVID\*)?[a-f0-9.*-]+$/i.test(token)) break;
      // A trailing prose "A" must not turn a complete legacy ID into hex.
      if (previousKey?.length === 9 && /^[a-z]/i.test(token)) break;
      joined += token;
      const compact = joined.replace(/^AVID\*/i, '').replace(/[.*-]/g, '');
      if (compact.length > 16) break;
      const key = microchipKey(joined);
      previousKey = key;
      if (!key) continue;
      const next = tokens[end + 1];
      const malformedContinuation =
        key.length === 9 && next && /^\d/.test(next) && /[a-z_]/i.test(next) && !microchipKey(next);
      if (!malformedContinuation) {
        const remaining = parsed[end + 1];
        candidates.push({ keys: [key, ...remaining.keys], complete: remaining.complete });
      }
      if (key.length >= 15) break;
    }
    const complete = candidates.filter((candidate) => candidate.complete);
    if (complete.length) {
      parsed[start] = { keys: [...new Set(complete.flatMap((candidate) => candidate.keys))], complete: true };
    } else if (candidates.length) {
      // Preserve a complete leading identifier even when OCR appends an
      // unrelated date/count that is not another complete identifier.
      parsed[start] = candidates[candidates.length - 1];
    } else {
      const remaining = parsed[start + 1];
      parsed[start] = {
        keys: remaining.keys,
        complete: !/^(?:AVID\*)?[a-f0-9.*-]+$/i.test(tokens[start]) && remaining.complete,
      };
    }
  }
  return parsed[0].keys;
}

const chipFieldAliasPattern = String.raw`(?:micro[ \t-]*chip|chip|transponder)`;

/** Keep candidate detection and accepted fields on the same source boundaries. */
function sourceChipSpan(text: string, start: number, limit: number): string {
  const neighboringField = `${registrationFieldLabelPattern}|buyer|seller|date|dob|born|weight|batch|lot|invoice|phone|reg\\.?`;
  const metadataField = String.raw`(?:ueln(?:\s+(?:number|no\.?|id))?|universal\s+equine\s+life\s+number|passport(?:\s+(?:number|no\.?|id))?)`;
  let span = text.slice(start, limit).split(/\r?\n[ \t]*\r?\n/)[0];
  span = span.split(new RegExp(String.raw`\b(?:${neighboringField})\b[^:#=\r\n]{0,30}[:#=]`, 'i'))[0];
  span = span.split(
    new RegExp(String.raw`\b(?:${neighboringField})(?:\s+(?:number|no\.?))?\s+(?=[+]?(?:[a-z]{0,5})\d)`, 'i'),
  )[0];
  span = span.split(new RegExp(String.raw`\b${metadataField}\s*[:#=]`, 'i'))[0];
  return span.split(new RegExp(String.raw`\b${metadataField}\s+(?=[+]?(?:[a-z]{0,5})\d)`, 'i'))[0];
}

function sourceChipLabels(text: string) {
  // Bare mentions and subject names such as CHIP SHOT or BLUE CHIP 123 are
  // not fields. Unfamiliar wording at a line/list start needs plausible chip
  // evidence before another field, not merely a later party/registration colon.
  const candidates = [...text.matchAll(new RegExp(String.raw`\b${chipFieldAliasPattern}\b`, 'gi'))];
  return candidates.filter((label, index) => {
    const prefix =
      text
        .slice(0, label.index)
        .split(/\r\n?|\n/)
        .at(-1)
        ?.trim() ?? '';
    const suffix = sourceChipSpan(text, label.index + label[0].length, candidates[index + 1]?.index ?? text.length);
    return (
      /^\s*(?:(?:id|number|no)\b\.?\s*)?[:#=]/i.test(suffix) ||
      /^\s+(?:(?:id|number|no)\b\.?\s+)?(?:was\s+)?(?:scanned|read|detected|verified)\b/i.test(suffix) ||
      /^\s+(?:(?:id|number|no)\b\.?\s+)?(?:AVID\*|(?=(?:\d[.*\s-]*){9})\d|(?:[a-f0-9][.*\s-]*){10}|unknown\b|pending\b|n\/a\b|none\b|not recorded\b|unavailable\b)/i.test(
        suffix,
      ) ||
      ((!prefix || /[,;|]$/.test(prefix)) && /(?:\d[.*\s-]*){9}|(?:[a-f0-9][.*\s-]*){10}/i.test(suffix))
    );
  });
}

// Use the same evidence for initial assignment and subsequent human review.
export function readDocumentMicrochips(text: string) {
  const labels = sourceChipLabels(text);
  // The canonical registration/fact reader already bounds Microchip fields.
  // Normalize only recognized aliases in this transient view, never the source.
  const chipNormalized = labels.reduceRight(
    (value, label) => `${value.slice(0, label.index)}Microchip${value.slice(label.index + label[0].length)}`,
    text,
  );
  // Read the whole labeled field independent of status wording or wrapping.
  // Only a paragraph break, another chip label, or an explicit neighboring
  // field ends it; unfamiliar/malformed continuation is evidence, not absence.
  const chipSpans = labels.map((label, index) =>
    sourceChipSpan(text, label.index + label[0].length, labels[index + 1]?.index ?? text.length),
  );
  const sourceChips = chipSpans
    .flatMap((span) => span.split(/\s*(?:[,;:#=/|&()]|\band\b|\bor\b)\s*/i))
    .flatMap(sourceMicrochipKeys);
  // Unusual punctuation can prevent token attribution. Never turn a complete
  // identifier-shaped value in the chip field into silent absence.
  const unparsedChipEvidence = chipSpans.some((span) => {
    if (/\b\d{9}\s+\d+[a-z_][a-z0-9_]*/i.test(span)) return true;
    if (
      [...span.matchAll(/[a-z0-9_*.-]+/gi)].some(
        ([token]) => (token.match(/\d/g)?.length ?? 0) >= 9 && !microchipKey(token),
      )
    )
      return true;
    return [...span.matchAll(/\b(?:\d{15,16}|\d{9}|[a-f0-9]{10})\b/gi)].some((match) => {
      const key = microchipKey(match[0]);
      const continuation = span.slice(match.index + match[0].length).match(/^\s+(\d{6})\b/)?.[1];
      const grouped = key?.length === 9 && continuation ? microchipKey(`${key}${continuation}`) : undefined;
      return key && !sourceChips.includes(key) && !(grouped && sourceChips.includes(grouped));
    });
  });
  const distinct = new Set(sourceChips);
  return {
    chipNormalized,
    sourceChips,
    ambiguous: unparsedChipEvidence || distinct.size > 1,
    microchipId: !unparsedChipEvidence && distinct.size === 1 ? sourceChips[0] : undefined,
    unparsedChipEvidence,
  };
}
