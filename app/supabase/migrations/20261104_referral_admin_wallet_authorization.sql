-- Additive Referral-only change. Run manually, with commissions disabled.
begin;
do $preflight$
declare definition text;
  needle text := 'or actor_in not like ''did:privy:%'' then raise exception ''verified admin identity required''';
begin
  if exists(select 1 from public.referral_financial_settings where commissions_enabled) then
    raise exception 'install only while commissions are disabled'; end if;
  select pg_get_functiondef('public.referral_financial_admin_command(text,jsonb,text)'::regprocedure) into strict definition;
  if (length(definition)-length(replace(definition,needle,'')))/length(needle) <> 1 then
    raise exception 'unexpected financial admin definition; installation aborted'; end if;
  -- Preserve the existing financial body, checks, grants and reporting contracts.
  definition := replace(definition,needle,
    'or (actor_in not like ''did:privy:%'' and actor_in !~ ''^wallet:[1-9A-HJ-NP-Za-km-z]{32,44}$'') then raise exception ''verified admin identity required''');
  execute definition;
end $preflight$;
create table public.referral_admin_command_nonces (
  nonce text primary key check(nonce ~ '^[a-f0-9]{64}$'),
  actor text not null check(actor ~ '^wallet:[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  action text not null,
  consumed_at timestamptz not null default clock_timestamp()
);
alter table public.referral_admin_command_nonces enable row level security;
revoke all on public.referral_admin_command_nonces from public,anon,authenticated,service_role,referral_attribution_verifier;
create function public.referral_financial_wallet_admin_command(
  action_in text,input_in jsonb,actor_in text,nonce_in text,expires_in bigint
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $fn$
declare result jsonb;
begin
  if expires_in is null or expires_in <= extract(epoch from clock_timestamp())::bigint
    or expires_in > extract(epoch from clock_timestamp())::bigint+300
    or actor_in is null or actor_in !~ '^wallet:[1-9A-HJ-NP-Za-km-z]{32,44}$'
    or nonce_in is null or nonce_in !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid or expired admin wallet proof' using errcode='42501'; end if;
  -- Unique insert and command share one transaction: no successful proof reuse.
  insert into public.referral_admin_command_nonces(nonce,actor,action) values(nonce_in,actor_in,action_in);
  result:=public.referral_financial_admin_command(action_in,input_in,actor_in);
  insert into public.referral_financial_admin_audit(actor,action,metadata)
    values(actor_in,'wallet_command_verified',jsonb_build_object('nonce',nonce_in,'command',action_in,'input',input_in));
  return result;
end $fn$;
revoke all on function public.referral_financial_wallet_admin_command(text,jsonb,text,text,bigint)
  from public,anon,authenticated,referral_attribution_verifier;
grant execute on function public.referral_financial_wallet_admin_command(text,jsonb,text,text,bigint) to service_role;
commit;
