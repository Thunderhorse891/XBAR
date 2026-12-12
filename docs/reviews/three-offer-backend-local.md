# Backend three-offer candidate — local only

Objective: enforce the shared $0/no-card, $19.99 and $29.99 monthly new-customer contract while preserving existing subscriptions.
Verification: exact configured chain 184/184 steps, 3110 reported tests; final focused billing suite121/121; synthetic provider boundaries only.
Rollback: retain both old/new Price recognition and webhook/profile code, preserving subscriptions/data; close new sales through the existing server pause gate only under release-owner authorization.

## Exact base and ownership

Parent frontend commit faf2cadc3e68584efe9113ac5e1b36163c461d96, on live source baseline2cf186454c9a16c9f870affac4df63128716f8bc. Held main6d548c4ccc7e19864566847774316b6b0a575ecd is deliberately excluded. Separate local repository/branch codex/backend-three-offers-local; no edits to other worktrees, frontend files or shared/new-customer-offers.json.
No push, PR publication, deployment, live provider call/settings/data/SQL mutation, paid resource or subscriber change.

## Changes

- Node server imports the exact shared JSON offer catalog; legacy entitlement tier/limit definitions remain unchanged.
- Checkout and feature-upgrade endpoints sell only Professional1999 cents and Ranch Ops2999 cents, monthly, full price, no introductory coupon. Free/Starter, Enterprise and annual requests cannot open a new session.
- Checkout quantity is1 regardless of client seatCount; included plan seats do not multiply the monthly price.
- Exact integer-cent verification preserves account/mode/product/cadence validation and avoids multiplying decimal dollar rates by100.
- Dedicated new-sale bindings prevent overwriting historical Price identities. Both generations and explicit legacy mappings continue to resolve tier/period with sales paused. Conflicting mappings fail closed.
- New-price webhook profiles record19.99/29.99. Historical provider Price amounts can be recorded at the actual contracted monthly/annual rate; no Stripe subscription is rewritten. Existing limits, cadence identity, trial record, usage and sibling-subscription protections remain.
- Existing card-only payment behavior and release gates are preserved; no asynchronous method, automatic tax, coupon or new portal configuration is enabled.

## Required configuration handoff — not applied

Billing Lead already created the two Prices. Do not create more.
Bind those exact already-verified Price IDs under:

- STRIPE_NEW_PRICE_ID_PROFESSIONAL_MONTHLY
- STRIPE_NEW_PRICE_ID_RANCH_OPS_MONTHLY
  Keep every existing STRIPE_PRICE_ID_* and STRIPE_LEGACY_PRICE_IDS unchanged. These bindings are Price IDs, not keys; this candidate stores neither actual live IDs nor secrets.
  Unconfigured new bindings fail closed; there is no old-price fallback. Root/Billing Lead must verify account, live/test mode, active Product/Price, USD1999/2999 and monthly interval, and use their existing explicit configuration/release approval process.
  No authorization to alter tax settings: final hosted totals/tax treatment remain Billing Lead verification gates. No tax setup or provider mutation occurred.

## Tests and honest boundaries

Direct npm test was attempted. Local tsx CLI Unix-socket creation failed EPERM; no test assertion was suppressed.
The frontend handoff's runner was adapted only for local path, shell and node --import=tsx. Every configured step ran sequentially with provider environment scrubbed:184/184,3110 tests, no failures. Original command and executed command plus output/exit are retained.
Final focused tests121/121 include actual endpoint price verification, unsigned/tampered/signed synthetic webhooks, old/new rates, duplicate preflight and parallel checkout under an atomic-lease fixture. These are local fixture results, not provider/database concurrency certification.
TypeScript passes. ESLint zero errors/four existing Fast Refresh warnings. Whole-tree Prettier passes.
Production tsc/Vite build passes; original postbuild hit the same tsx IPC restriction. The unchanged marketing postbuild passed via node --import=tsx. No deployment performed.

## Separate exact-once blocker

Isolated PGlite0.3.14 with repository20260926003000_atomic_trial_event_merge.sql:
older event denied; transaction rollback leaves no event and retry succeeds.
Same event applied twice returns true twice, produces1 event row but2 profile writes. Concurrent actual-handler synthetic requests can both reach the atomic RPC boundary.
Thus the handler's preflight replay read does not establish exactly-once behavior. This code does NOT fix or waive that database gap. PGlite is single-session; actual multi-connection PostgreSQL concurrency remains unverified here. A separately reviewed under-lock same-event correction and isolated real-session proof are required; no SQL file changed/applied.

## Free capacity blockers — no invented limits

The seed declares5GB and1 shared-access seat; Starter enforcement/catalog declares25GB and0 shared-access seats, sharing disabled. Common5horses/1team seat/250documents/2packets retained. Do not advertise a resolved storage/sharing allowance from this patch.
Supabase's published Free infrastructure quota is1GB file storage and50MB maximum per file. Those platform-wide resources are distinct from product workspace limits; existing25/100/500GB product capacities do not themselves provision that storage. Current utilization/remaining quota was not read. No paid upgrade, provider alternative or new capacity policy was chosen.
Sources: https://supabase.com/docs/guides/storage/pricing and https://supabase.com/docs/guides/storage/uploads/file-limits

## Rollback and rollout contract

The old baseline backend alone is NOT a safe rollback after new-price purchases.
The supplied recognition rollback patch restores only this backend compatibility layer and shared JSON onto2cf1864, preserving the old frontend tree. It is review-only and not a deployable approved rollback.
For a rollback deployment, keep both new-sale bindings plus all historical/legacy bindings, webhook signing configuration, and this Price/profile recognition code. Never cancel subscriptions, erase events, relabel paid customers Free or clear mappings as a rollback.
Closing sales uses MANAGED_BILLING_ENABLED=false while mappings/webhooks remain. On an old frontend, separately verify any fallback Payment Links cannot still sell legacy prices; this candidate cannot disable remote links. A frontend-only rollback must not restore an old unaware backend.
Verify fresh-session existing monthly/annual/Enterprise and new-price subscribers, cancellation/retry and failed events against the exact paired rollback artifact before release. No rollback executed.

## Release blockers

1. Approved binding of the two existing Prices; no fallback or duplicate catalog creation.
2. Exact-once database correction/concurrency disposition in separate reviewed work.
3. Free product/platform-capacity conflict decision.
4. Exact-head independent review/CI, serverless packaging of imported shared JSON, staging/approved Stripe test-mode lifecycle and rollback acceptance.
5. Coordinated real production proof: public prices, no-card Free signup/inbox/activation, durable workspace/horse/PDF/JPEG fresh-context readback, hosted totals and server-confirmed paid unlock when separately authorized as a genuine purchase. No live testing charge is authorized here.
6. Existing production advisor and other release holds remain; no waiver.
