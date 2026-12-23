-- EXECUTION REQUIRES SEPARATE EXPLICIT ACTIVATION APPROVAL. DEV ONLY.
-- Run BEFORE the new BUY. Never backdate boundaries to accommodate an old trade.
begin;
set local search_path=pg_catalog;
do $open$
declare
  approved_project text := null;
  buyer text := null; -- Exact ready B wallet, from --inspect-wallet.
  referrer text := null; -- Exact A wallet returned by the trusted resolver.
  independently_verified_genesis text := null;
  fresh_finalized_slot bigint := null; -- Fresh --inspect-wallet result, NOT trade slot.
  resolved record;
begin
  if approved_project is distinct from 'gvdgsulnogkmtdbwftcs' or current_user<>'postgres'
    or buyer is null or referrer is null or independently_verified_genesis is null or fresh_finalized_slot is null
    then raise exception 'explicit DEVNET activation and evidence required'; end if;
  lock table public.referral_financial_settings in share row exclusive mode;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_devnet_manual_gate)
    then raise exception 'close previous manual session first'; end if;
  select * into resolved from public.referral_resolve_financial_attribution('devnet',buyer);
  if not found or resolved.referrer_wallet is distinct from referrer
    or resolved.eligibility_genesis is distinct from independently_verified_genesis
    or resolved.verified_slot::bigint>=fresh_finalized_slot
    then raise exception 'matching ready A/B attribution and fresh slot required'; end if;
  insert into public.referral_devnet_manual_gate(singleton,genesis,starts_at,start_slot,expires_at,buyer_wallet,referrer_wallet)
    values(true,independently_verified_genesis,date_trunc('second',clock_timestamp())+interval '2 seconds',fresh_finalized_slot,
      date_trunc('second',clock_timestamp())+interval '15 minutes',buyer,referrer);
  update public.referral_financial_settings s set commissions_enabled=true,activation_at=g.starts_at,activation_slot=g.start_slot
    from public.referral_devnet_manual_gate g where s.cluster='devnet' and g.singleton;
end
$open$;
select starts_at,start_slot::text,expires_at,signature from public.referral_devnet_manual_gate;
select cluster,commissions_enabled from public.referral_financial_settings order by cluster;
commit;
