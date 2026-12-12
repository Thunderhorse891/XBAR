# Billing reconciliation (local release review)

Base: 9274c11cf4af26ca03ede27f7ba163ce29848146. No hosted changes performed.

The restored atomic-claim body is byte-identical to eedf57b20f5e715b7a0ec8505b80a2778edd0df7's 20261129150421 draft (source SHA-256 9d7fafdf2185ae0f03990ff470a00f9bf418afe3f5021a22e19612fbd8c37948). Read-only production metadata on December 12 identifies the existing migration as version 20261129163847, name atomic_subscription_event_claim. The candidate uses that installed identity rather than introducing a duplicate migration. The function body MD5 is 5946e67ef310b37162728323127036f9 on both sides; the signature is unchanged, SECURITY DEFINER, search_path public, EXECUTE only postgres/service_role. This is source/history reconciliation, not permission to replay SQL. QA parity and fresh-schema bootstrap remain separate gates.

The unique event receipt is claimed under the existing workspace advisory transaction lock before either entitlement write. A duplicate returns false. Distinct same-second events still pass the strict-older comparison; speculative sibling ties retain their existing guard. Errors propagate to roll back both claim and writes. Trial preservation and checkout locks remain unchanged.

The focused JavaScript tests exercise the actual signed handler with synthetic Stripe/Supabase boundaries, including duplicate deliveries and fixed signature/processing responses. The SQL tests pin the exact observed body and claim ordering; they do not execute PostgreSQL or prove transactional concurrency/rollback. Those runtime cases remain NOT TESTED in this checkout.

New sales use STRIPE_NEW_PRICE_ID_PROFESSIONAL_MONTHLY and STRIPE_NEW_PRICE_ID_RANCH_OPS_MONTHLY, with $19.99/$29.99 enforcement and Free no-card outside checkout. Legacy monthly/annual identifiers and limits remain unchanged. No actual binding values were read or changed.

Rollback remains BLOCKED until an exact artifact/configuration can recognize both new paid IDs and their correct rates while preserving legacy contracts. The 6ff643c3 resolver does not recognize new-only bindings; legacy aliases alone misstate rates and conflict with the current new-sale resolver. Do not substitute guessed aliases.
