-- Prepared with fresh public RPC evidence by referral-financial-devnet-window.cjs.
begin;
set local lock_timeout='5s';
do $open$
declare observed_genesis text := null; observed_slot bigint := null; observed_at timestamptz := null;
  pair record; total integer; starts timestamptz:=clock_timestamp();
begin
  if current_user<>'postgres' or observed_genesis is distinct from 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
    or observed_slot is null or observed_slot<=0 or observed_at is null or observed_at>starts or observed_at<starts-interval '60 seconds'
    then raise exception 'fresh finalized DEVNET observation required'; end if;
  lock table public.referral_financial_settings in share row exclusive mode;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_devnet_manual_gate where expires_at>starts)
    or exists(select 1 from public.referral_devnet_automatic_gate where enabled and expires_at>starts)
    or exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null)
    then raise exception 'closed commissions and payments, empty treasury, no overlapping window required'; end if;
  select count(*) into total from public.referral_financial_relationships;
  if total<>1 then raise exception 'exactly one DEV financial relationship required'; end if;
  select count(*) into total from public.referral_financial_wallets w
    cross join lateral public.referral_resolve_financial_attribution('devnet',w.wallet) e
    where e.eligibility_genesis=observed_genesis and e.verified_slot::bigint<observed_slot;
  if total<>1 then raise exception 'exactly one ready DEV wallet required'; end if;
  select e.* into strict pair from public.referral_financial_wallets w
    cross join lateral public.referral_resolve_financial_attribution('devnet',w.wallet) e
    where e.eligibility_genesis=observed_genesis and e.verified_slot::bigint<observed_slot;
  insert into public.referral_devnet_automatic_gate(singleton,enabled,genesis,buyer_wallet,referrer_wallet,starts_at,start_slot,expires_at)
    values(true,true,observed_genesis,pair.referred_wallet,pair.referrer_wallet,starts,observed_slot,starts+interval '15 minutes')
    on conflict(singleton) do update set enabled=true,genesis=excluded.genesis,buyer_wallet=excluded.buyer_wallet,
      referrer_wallet=excluded.referrer_wallet,starts_at=excluded.starts_at,start_slot=excluded.start_slot,expires_at=excluded.expires_at;
  update public.referral_financial_settings set activation_at=starts,activation_slot=observed_slot,commissions_enabled=true where cluster='devnet';
end $open$;
select 'PASS_DEVNET_WINDOW_15_MINUTES_NO_PAYMENTS' as result;
commit;
