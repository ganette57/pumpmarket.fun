-- OPTIONAL LATER GO ONLY. Not part of attribution/dashboard installation.
-- Fill public observations ONLY after independent finalized mainnet RPC verification.
-- No treasury, execution, payout, eligibility or historical commission is changed.
begin;
set local lock_timeout='5s';
do $enable$
declare
  approved_project text := null; -- lrzxrciozsujfpxbazmq, only with operator approval
  approved_action text := null; -- ENABLE_MAINNET_COMMISSIONS_NO_PAYMENTS
  observed_genesis text := null;
  observed_finalized_slot bigint := null;
  observed_at timestamptz := null;
  cfg public.referral_financial_settings;
begin
  if current_user<>'postgres' or approved_project is distinct from 'lrzxrciozsujfpxbazmq'
    or approved_action is distinct from 'ENABLE_MAINNET_COMMISSIONS_NO_PAYMENTS' then
    raise exception 'explicit PROD commission-only approval required'; end if;
  if observed_genesis is distinct from '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
    or observed_finalized_slot is null or observed_finalized_slot<=0 or observed_at is null
    or observed_at>clock_timestamp() or observed_at<clock_timestamp()-interval '60 seconds' then
    raise exception 'fresh independently verified finalized mainnet observation required'; end if;
  select * into strict cfg from public.referral_financial_settings where cluster='mainnet-beta' for update;
  if cfg.commissions_enabled or cfg.activation_at is not null or cfg.activation_slot is not null then
    raise exception 'activation already defined; never move historical eligibility boundaries'; end if;
  if cfg.program_id<>'DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ' or cfg.commission_bps<>3000 then
    raise exception 'mainnet financial program or rate mismatch'; end if;
  if (select count(*) from public.referral_payout_execution_settings)<>1
    or not exists(select 1 from public.referral_payout_execution_settings where cluster='mainnet-beta' and not enabled and treasury_wallet is null) then
    raise exception 'payments must remain disabled and treasury empty'; end if;
  if not exists(select 1 from public.referral_attribution_clusters where cluster='mainnet-beta' and expected_genesis=observed_genesis)
    or exists(select 1 from public.referral_wallet_eligibility where cluster='mainnet-beta' and closed_at is null
      and eligible_after_slot is not null and genesis is distinct from observed_genesis) then
    raise exception 'eligibility genesis is inconsistent'; end if;
  update public.referral_financial_settings set commissions_enabled=true,activation_at=clock_timestamp(),
    activation_slot=observed_finalized_slot+1 where cluster='mainnet-beta';
end $enable$;
select cluster,commissions_enabled,activation_at,activation_slot,commission_bps from public.referral_financial_settings;
commit;
