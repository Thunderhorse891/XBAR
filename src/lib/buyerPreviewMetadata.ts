export const NEUTRAL_BUYER_PREVIEW = {
  title: 'XBAR',
  description: 'XBAR - one record per horse.',
  image: 'https://xbar-horse-management-app.vercel.app/brand/og-card.jpg',
};
type Input = {
  shareToken: string;
  sharePath: string;
  loaded: boolean;
  listing?: { accessMode?: string; sharePath?: string };
  horse?: { name: string; breed: string; sex: string; age: number; color: string };
  image?: string | null;
};
export function buyerPreviewMetadata(input: Input) {
  // Token-bearing, unresolved and stale-route payloads never contribute metadata.
  if (
    input.shareToken ||
    !input.loaded ||
    input.listing?.accessMode !== 'Public Link' ||
    input.listing.sharePath !== input.sharePath ||
    !input.horse
  )
    return NEUTRAL_BUYER_PREVIEW;
  const horse = input.horse;
  return {
    title: `${horse.name} - XBAR Horse Profile`,
    description: [horse.breed, horse.sex, horse.age > 0 ? `${horse.age} yrs` : null, horse.color]
      .filter(Boolean)
      .join(' · '),
    image: input.image || NEUTRAL_BUYER_PREVIEW.image,
  };
}
export function applyBuyerPreviewMetadata(doc: Document, value = NEUTRAL_BUYER_PREVIEW) {
  doc.title = value.title;
  const set = (attribute: 'name' | 'property', key: string, content: string) => {
    const nodes = [...doc.querySelectorAll<HTMLMetaElement>(`meta[${attribute}="${key}"]`)];
    const node = nodes.shift() || doc.createElement('meta');
    for (const duplicate of nodes) duplicate.remove();
    node.setAttribute(attribute, key);
    node.setAttribute('content', content);
    if (!node.parentNode) doc.head.appendChild(node);
  };
  set('name', 'description', value.description);
  for (const [key, content] of Object.entries({
    'og:title': value.title,
    'og:description': value.description,
    'og:type': 'website',
    'og:image': value.image,
    'og:image:alt': value.title,
  }))
    set('property', key, content);
  for (const [key, content] of Object.entries({
    'twitter:card': 'summary_large_image',
    'twitter:title': value.title,
    'twitter:description': value.description,
    'twitter:image': value.image,
    'twitter:image:alt': value.title,
  }))
    set('name', key, content);
  // Never retain another route's token-bearing metadata URL.
  doc.querySelectorAll('meta[property="og:url"], meta[name="twitter:url"]').forEach((node) => node.remove());
}
