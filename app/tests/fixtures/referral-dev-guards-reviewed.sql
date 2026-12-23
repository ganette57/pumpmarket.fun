-- Exact prosrc bodies read from DEV catalog, read-only, after failed installation.
-- No data or credentials. Formatting is intentional: hashes cover raw UTF-8.
create or replace function public.referral_localhost_activation_guard()
returns trigger language plpgsql security definer set search_path=pg_catalog as $guard$
declare gate public.referral_devnet_manual_gate;
begin
  if not new.commissions_enabled then return new; end if;

  if new.cluster <> 'devnet' then
    raise exception 'manual DEV installation forbids mainnet activation';
  end if;

  select * into gate
  from public.referral_devnet_manual_gate
  where singleton
  for share;

  if not found
    or clock_timestamp()>=gate.expires_at
    or new.activation_at is distinct from gate.starts_at
    or new.activation_slot is distinct from gate.start_slot
    or new.commission_bps<>3000
    or new.program_id<>
      'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ'
    or not exists(
      select 1
      from public.referral_attribution_clusters
      where cluster='devnet'
        and expected_genesis=gate.genesis
    )
  then
    raise exception 'valid owner-approved DEVNET manual gate required';
  end if;

  return new;
end
$guard$;
create or replace function public.referral_devnet_manual_commission_guard()
returns trigger language plpgsql security definer set search_path=pg_catalog as $guard$
declare gate public.referral_devnet_manual_gate;
begin
  select * into gate
  from public.referral_devnet_manual_gate
  where singleton
  for share;

  if not found
    or new.cluster<>'devnet'
    or clock_timestamp()>=gate.expires_at
    or gate.signature is null
    or new.trade_signature is distinct from gate.signature
    or new.referred_wallet is distinct from gate.buyer_wallet
    or new.referrer_wallet is distinct from gate.referrer_wallet
    or not new.is_buy
    or new.commission_bps<>3000
    or new.program_id<>
      'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ'
    or new.trade_slot<=gate.start_slot
    or new.trade_finalized_at<gate.starts_at
    or new.trade_finalized_at>=gate.expires_at
    or not exists(
      select 1
      from public.referral_attribution_clusters
      where cluster='devnet'
        and expected_genesis=gate.genesis
    )
  then
    raise exception 'commission outside approved DEVNET signature window'
      using errcode='42501';
  end if;

  return new;
end
$guard$;
