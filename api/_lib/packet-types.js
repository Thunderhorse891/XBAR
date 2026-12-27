/**
 * Document types a buyer may see.
 *
 * An allowlist, not a blocklist: a type nobody has classified is withheld
 * rather than sent. `Breeding Contract` is deliberately absent — it is a
 * commercial agreement between the owner and a third party, and the buyer of
 * the horse is not a party to it.
 */
const buyerSafeDocumentTypes = new Set([
  'Registration',
  'Bill of Sale',
  'Vet Record',
  'Coggins',
  'Transfer Packet',
  'Media Kit',
  'Insurance',
  'Ownership Memo',
]);

export function isBuyerSafeDocumentType(type) {
  return buyerSafeDocumentTypes.has(type);
}
