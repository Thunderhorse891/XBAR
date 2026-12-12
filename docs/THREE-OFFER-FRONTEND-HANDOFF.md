# Three-offer frontend handoff

This is an isolated local frontend candidate based on public source
`2cf186454c9a16c9f870affac4df63128716f8bc`, not a production release.
Billing Lead owns integration and the single reviewed release. No Stripe,
provider, database, DNS, subscription or production settings were changed.
Held main #413 and the separate authentication/mobile branches are excluded.

## Shared new-sales contract

`shared/new-customer-offers.json` is the proposed public, dependency-free shared
catalog. Marketing and the application both consume it. Backend should import
this same file rather than copy its prices. Amounts are integer USD cents:

| Existing entitlement identity | Public name  | Monthly cents | Checkout       |
| ----------------------------- | ------------ | ------------: | -------------- |
| Starter                       | Free         |             0 | Never          |
| Professional                  | Professional |          1999 | Server-managed |
| Ranch Ops                     | Ranch Ops    |          2999 | Server-managed |

The former $49.99 offer is superseded. No new Starter paid, Enterprise, annual,
discounted first-period or legacy payment-link offer is presented. Existing
subscription prices, cadence, entitlement definitions, historical mappings,
trial history and pending-purchase recovery remain intact. Free navigation
never starts a trial, grants access, cancels a subscription or calls payment.

## Frontend behavior

- Public home, pricing cards, comparison table, metadata and structured offers
  use the three-offer catalog. Generic signup actions do not preselect a paid
  plan. Free links to ordinary account signup, with no payment query.
- Billing shows Free plus two monthly paid choices. Money uses cent precision.
  Obsolete plan/cadence query values cannot expose an obsolete choice. Checkout
  sends a tier, workspace, monthly cadence and return URL, never a client price
  or amount. Server authorization, account/mode/price checks remain mandatory.
- Existing active/recoverable contracts show their actual stored cadence and
  rate separately and retain duplicate-subscription protection and portal
  controls. New offer pricing is explicitly not a change to an existing rate.
- Upgrade quotes must match the new catalog, full monthly price and zero
  discount before the customer can see or accept them. Legacy or unknown
  quotes fail closed into comparison rather than displaying a wrong price.
- Zero-rate Starter displays as Free in the workspace shell; paid Starter
  retains its identity. Cost comparisons use the new offer price for unpaid
  plans and the actual contract rate for paying monthly/annual subscribers.
- Pricing grids fit three offers; Billing purchase/Free controls have a 44px
  minimum height. Brand artwork, PWA identity and offline stores are unchanged.

## Exact remaining integration decisions and gates

1. **Backend/Billing Lead:** consume the catalog and enforce the two paid monthly
   tiers at both checkout and feature-upgrade endpoints. Preserve historical
   Price recognition and contracts. This frontend alone does not fix the live
   checkout endpoint or its integer-cents verification bug. The live endpoint
   was observed offering all four old tiers and annual billing on November 29.
2. **Free capacity:** the seed has 5 GB and one shared-access seat; the existing
   Starter enforcement/config has 25 GB and zero shared-access seats with
   sharing disabled. No new policy is invented here. Free storage/sharing
   numbers are not advertised. The common 5 horses, 1 team seat, 250 documents
   and 2 packets are retained. Resolve the discrepancy explicitly before
   claiming consistent cross-device allowance. Paid limits remain unchanged
   and are checked against current server and client definitions.
3. **Feature policy:** white-label reporting remains Enterprise-only in existing
   enforcement. No new Enterprise sale is offered and no promise that Ranch Ops
   includes that capability is added. Existing Enterprise access is preserved.
4. **Auth/persistence owners:** prove actual confirmation and durable Free
   workspace, first horse and PDF/JPEG readback on the integrated candidate.
   This patch does not include held #422 persistence or #428 recovery work.
5. **Release owner/QA:** exact-head review, CI, staged tests and applicable
   production gates still apply. Verify actual checkout totals, server-side
   activation, duplicate/cancel/failure lifecycle in approved test mode, and
   only a separately authorized genuine purchase for live paid-unlock proof.
   Physical iPhone signup/Home Screen behavior remains unverified here.

## Rollback

The unchanged public baseline is deployment
`dpl_dZt7VDnE67NDMyGK17pwd63GAhwj` at the SHA above. Before any new purchase, it
is the recorded customer-facing rollback anchor, subject to release-owner
verification of the exact current alias and environment compatibility.

**After new-price purchases, a whole-deployment rollback to that old backend
must not be assumed safe.** Prepare and review a rollback artifact retaining
new/historical Price recognition, webhook handling and durable paid entitlement
reads while restoring the previous frontend or closing new sales. Preserve all
subscription rows, payment events and records; do not cancel, rewrite rates or
revoke already-paid access. Verify existing and new-price customers in a fresh
session against that rollback artifact before launch. Billing Lead owns this
paired rollback prerequisite. No rollback was executed.

## Acceptance evidence required on production

Pin public URL, deployment and SHA, then record PASS / FAIL / NOT VERIFIED for
exactly three monthly offers; Free iPhone signup and actual inbox confirmation;
login and durable workspace; horse/PDF/JPEG save and fresh-session opening;
both paid checkout totals before payment; authorized genuine purchase and
server-confirmed unlock after a fresh session. Local fixtures, screenshots,
green tests or configuration flags do not pass that launch gate.
