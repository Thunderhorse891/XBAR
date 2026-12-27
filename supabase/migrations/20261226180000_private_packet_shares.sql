begin;

-- One reviewed, immutable projection per publication. Never store a raw link
-- or grant browser roles access to this table. The existing issuance FK also
-- removes access when a seller's packet or workspace is removed.
-- A delivery row is mutable. Always bind its issuance proof to the same workspace.
create unique index sale_packet_proofs_workspace_packet on public.sale_packet_proofs (workspace_id, packet_id);
create table public.private_packet_shares (
  share_id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  packet_id text not null,
  horse_id text not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '72 hours',
  revoked_at timestamptz,
  foreign key (workspace_id, packet_id) references public.sale_packet_proofs(workspace_id, packet_id) on delete cascade,
  foreign key (workspace_id, packet_id) references public.sale_packets(workspace_id, packet_id) on delete cascade
);
create index private_packet_share_active on public.private_packet_shares (workspace_id, created_at desc)
where revoked_at is null;
alter table public.private_packet_shares enable row level security;
revoke all on public.private_packet_shares from public, anon, authenticated, service_role;
grant select, insert, update (revoked_at) on public.private_packet_shares to service_role;
-- Revoke is irreversible even for stale application writers.
create function public.xbar_prevent_packet_reactivation() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.revoked_at is not null or new.revoked_at is null then
    raise exception 'Packet links can only be revoked once';
  end if;
  return new;
end;
$$;
revoke all on function public.xbar_prevent_packet_reactivation() from public, anon, authenticated;
create trigger private_packet_revocation before update on public.private_packet_shares
  for each row execute function public.xbar_prevent_packet_reactivation();

commit;
