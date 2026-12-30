# Legacy buyer links | Private QA only

**Release hold · December 29, 2026.** Older links have no seller-approved document list. An internal Ready state cannot authorize a release. The October projection still returned summaries. The December revision returns an empty documents array for every legacy link, including registration papers. The seller's explicit packet selection is a separate workflow. Files already downloaded cannot be recalled.

## What was verified

- The private QA database already had the exact resolver body from `20261226180500_private_legacy_document_fields.sql` (also prepared in #435). No migration was reapplied. This changes only the implementation of the legacy function. Its signature, access grants, tables, wrapper and token checks stay intact.
- Ran `tests/database/legacy-listing-no-documents.sql` as a rollback-only transaction on private QA using two synthetic workspaces sharing a horse key. Checks called the public wrapper under the anonymous role.
- One public and two token links returned their own listing and horse. Every response returned an empty documents array. None contained the markers for three Ready files, their metadata or private owner values.
- Six denials covered a missing token, an empty token, both cross-workspace token swaps, a missing path and a draft. Archiving a previously working listing also denied its original token.
- A separate read after rollback counted zero matching test horses, documents and listings. No customer records were used. These tests do not measure historical access, prove all packet paths or certify production.

## Release conditions

The private QA migration is not authorized for production. Do not run the old projection, restore a raw-record response or rely on client filtering. Keep this patch separate from unrelated migrations. If production is later authorized, compare the installed definition and grants with the reviewed version, require passing checks on that exact commit, and verify the raw response, rendered listing and generated buyer file with isolated authorized fixtures. Verify selected packets separately. Stop on any unapproved field or broken denial.

If emergency containment is separately authorized, `supabase/checks/public-listing-projection.fail-closed.sql` disables listing resolution. Restore service only with the reviewed document-free definition and repeated checks. Do not restore an unsafe version.
