-- Private QA only. Run as a standalone transaction on the patched schema.
-- Setup needs fixture insert rights and SET ROLE anon. No live identifiers.
begin;
set local statement_timeout = '15s';
set local lock_timeout = '3s';

do $qa$
declare
  owner_a uuid := gen_random_uuid();
  owner_b uuid := gen_random_uuid();
  ranch_a uuid := gen_random_uuid();
  ranch_b uuid := gen_random_uuid();
  horse_key text := 'qa-horse-' || gen_random_uuid()::text;
  prefix text := 'qa-link-' || gen_random_uuid()::text;
  token_a text := gen_random_uuid()::text;
  token_b text := gen_random_uuid()::text;
  released jsonb := jsonb_build_object('releaseConfirmedAt', now(), 'releaseConfirmedBy', 'QA_OWNER_ONLY');
  c record;
  result jsonb;
begin
  insert into auth.users(id, email) values
    (owner_a, owner_a::text || '@example.invalid'), (owner_b, owner_b::text || '@example.invalid');
  insert into public.workspaces(id, owner_user_id, workspace_key, name) values
    (ranch_a, owner_a, ranch_a::text, 'QA A'), (ranch_b, owner_b, ranch_b::text, 'QA B');
  insert into public.workspace_subscription_profiles(workspace_id, tier, billing_state) values
    (ranch_a, 'Professional', 'Manual Billing'), (ranch_b, 'Professional', 'Manual Billing');

  -- Same horse ID in unrelated workspaces catches a missing workspace predicate.
  insert into public.horses(workspace_id, horse_id, name, payload) values
    (ranch_a, horse_key, 'QA horse A', '{"name":"QA horse A","owner":"QA_OWNER_ONLY"}'),
    (ranch_b, horse_key, 'QA horse B', '{"name":"QA horse B","owner":"QA_OWNER_ONLY"}');
  insert into public.documents(workspace_id, document_id, horse_id, title, document_type, state, payload) values
    (ranch_a, 'QA_DOC_contract', horse_key, 'QA_DOC_title', 'Breeding Contract', 'Ready',
     '{"fileName":"QA_DOC_file.pdf","summary":"QA_DOC_terms","entities":{"ownerName":"QA_DOC_entity"}}'),
    (ranch_a, 'QA_DOC_registration', horse_key, 'QA_DOC_registration', 'Registration', 'Ready',
     '{"fileName":"QA_DOC_certificate.pdf","entities":{"registrationNumber":"QA_DOC_number"}}'),
    (ranch_b, 'QA_DOC_other', horse_key, 'QA_DOC_other', 'Registration', 'Ready',
     '{"summary":"QA_DOC_unrelated"}');

  insert into public.shared_listings(workspace_id, listing_id, horse_id, share_path, state, access_mode, share_token, payload) values
    (ranch_a, 'public-a', horse_key, prefix || '-public', 'Live', 'Public Link', '', released),
    (ranch_a, 'private-a', horse_key, prefix || '-private', 'Live', 'Private Token', token_a, released),
    (ranch_b, 'private-b', horse_key, prefix || '-other', 'Live', 'Private Token', token_b, released),
    (ranch_a, 'draft-a', horse_key, prefix || '-draft', 'Draft', 'Public Link', '', '{}');

  set local role anon;
  if current_user <> 'anon' then raise exception 'Expected anon role'; end if;
  for c in select * from (values
    ('-public', null::text, 'public-a', ranch_a, 'QA horse A'),
    ('-private', token_a, 'private-a', ranch_a, 'QA horse A'),
    ('-other', token_b, 'private-b', ranch_b, 'QA horse B')
  ) as cases(suffix, token, listing, ranch, horse_name)
  loop
    result := public.xbar_resolve_public_listing(prefix || c.suffix, c.token);
    if result #>> '{sharedListing,id}' is distinct from c.listing
       or result #>> '{sharedListing,workspaceId}' is distinct from c.ranch::text
       or result #>> '{horse,id}' is distinct from horse_key
       or result #>> '{horse,name}' is distinct from c.horse_name then
      raise exception 'Missing or mismatched listing for %', c.listing;
    end if;
    if result -> 'documents' is distinct from '[]'::jsonb
       or strpos(result::text, 'QA_DOC_') > 0 or strpos(result::text, 'QA_OWNER_ONLY') > 0 then
      raise exception 'Legacy buyer link returned restricted metadata for %', c.listing;
    end if;
  end loop;
  if public.xbar_resolve_public_listing(prefix || '-private', null) is not null
     or public.xbar_resolve_public_listing(prefix || '-private', '') is not null
     or public.xbar_resolve_public_listing(prefix || '-private', token_b) is not null
     or public.xbar_resolve_public_listing(prefix || '-other', token_a) is not null
     or public.xbar_resolve_public_listing(prefix || '-missing', token_a) is not null
     or public.xbar_resolve_public_listing(prefix || '-draft', null) is not null then
    raise exception 'Invalid, missing, cross-workspace or draft link resolved';
  end if;

  reset role;
  update public.shared_listings set state = 'Archived'
    where workspace_id = ranch_a and listing_id = 'private-a' and share_path = prefix || '-private';
  if not found then raise exception 'Fixture revocation did not occur'; end if;
  set local role anon;
  if public.xbar_resolve_public_listing(prefix || '-private', token_a) is not null then
    raise exception 'Revoked link still resolved with its original token';
  end if;
  reset role;
  raise notice 'PASS: anonymous public and private links retain the correct horse, documents are empty, invalid and revoked links denied';
end;
$qa$;
rollback;
