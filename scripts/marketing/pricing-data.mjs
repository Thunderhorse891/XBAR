import offers from '../../shared/new-customer-offers.json' with { type: 'json' };

const capacityPlans = [
  {
    tier: 'Starter',
    fit: 'For smaller records-driven operations getting out of spreadsheets.',
    features: [
      'Keep clean records — horses, care, documents, expenses, reminders',
      'Documents with OCR intake and review',
      '1 seat — just you',
      '250 documents and 25 GB storage',
    ],
    limits: {
      horseLimit: 5,
      seatLimit: 1,
      documentLimit: 250,
      salePacketLimit: 2,
      storageLimitGb: 25,
      sharedAccessSeatLimit: 0,
    },
  },
  {
    tier: 'Professional',
    featured: true,
    fit: 'For active breeding and sale businesses that need stronger workflows.',
    features: [
      'Everything in Starter',
      'Share approved sale packets and keep buyer follow-up in one place',
      'Sale listings for buyer-ready horse profiles',
      '5 team seats and 10 client seats',
      '1,000 documents and 100 GB storage',
    ],
    limits: {
      horseLimit: 30,
      seatLimit: 5,
      documentLimit: 1000,
      salePacketLimit: 30,
      storageLimitGb: 100,
      sharedAccessSeatLimit: 10,
    },
  },
  {
    tier: 'Ranch Ops',
    fit: 'For multi-user operations with significant record volume.',
    features: [
      'Everything in Professional',
      'Run the operation: team roles, breeding, equipment, and supplies',
      '20 team seats and 40 client seats',
      '5,000 documents and 500 GB storage',
    ],
    limits: {
      horseLimit: 200,
      seatLimit: 20,
      documentLimit: 5000,
      salePacketLimit: 250,
      storageLimitGb: 500,
      sharedAccessSeatLimit: 40,
    },
  },
];

export const marketingPlans = offers.map((offer) => {
  const capacity = capacityPlans.find((plan) => plan.tier === offer.tier);
  if (!capacity) throw new Error(`Missing capacity copy for ${offer.tier}`);
  const free = !offer.requiresCheckout;
  return {
    ...offer,
    monthlyRate: offer.monthlyAmountCents / 100,
    fit: capacity.fit,
    featured: capacity.featured,
    features: free
      ? ['Horse records, photos, paperwork and care notes', 'No card required', 'No automatic paid conversion']
      : capacity.features.map((feature) => feature.replace('Everything in Starter', 'Everything in Free')),
    limits: free
      ? {
          horseLimit: 5,
          seatLimit: 1,
          documentLimit: 250,
          salePacketLimit: 2,
          storageLimitGb: null,
          sharedAccessSeatLimit: null,
        }
      : capacity.limits,
  };
});
