-- DEV-only optional successor to signature-specific tests. Installs CLOSED.
-- Owner-approved pair + finalized start boundary + maximum 15 minutes, BUY/SELL.
begin;
set local lock_timeout='5s';
do $$ begin
  if current_user<>'postgres' or exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or to_regclass('public.referral_devnet_manual_gate') is null then raise exception 'closed DEV manual baseline required'; end if;
end $$;
create table public.referral_devnet_automatic_gate (
  singleton boolean primary key default true check(singleton), enabled boolean not null default false,
  genesis text not null check(genesis='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'),
  buyer_wallet text not null,referrer_wallet text not null check(buyer_wallet<>referrer_wallet),
  starts_at timestamptz not null,start_slot bigint not null check(start_slot>=0),
  expires_at timestamptz not null check(expires_at>starts_at and expires_at<=starts_at+interval '15 minutes')
);
alter table public.referral_devnet_automatic_gate enable row level security;
revoke all on public.referral_devnet_automatic_gate from public,anon,authenticated,service_role,referral_attribution_verifier;
do $patch$
declare definition text; src text;
begin
  select pg_get_functiondef(oid),prosrc into strict definition,src from pg_proc where oid='public.referral_localhost_activation_guard()'::regprocedure
    and prosecdef and pg_get_userbyid(proowner)='postgres' and proconfig=array['search_path=pg_catalog'];
  -- Exact approved raw bodies: compact source and token-identical DEV formatting.
  if encode(sha256(convert_to(src,'UTF8')),'hex') not in ('9681b782f1ed7291f72c5162f4e3864cd97aa254c96a32df885082257c5ee951','ba46e95d66a0358b97561ea2021dd044fb35ace497859c944774c1210c796a92') then raise exception 'activation guard baseline differs'; end if;
  if cardinality(string_to_array(src,E'\nbegin\n'))<>2 then raise exception 'unexpected guard injection boundary'; end if;
  definition:=replace(definition,E'\nbegin\n',E'\nbegin\n'
    ||$inject$  if new.commissions_enabled and new.cluster='devnet' and new.commission_bps=3000
      and new.program_id='A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ' and exists(
      select 1 from public.referral_devnet_automatic_gate g join public.referral_attribution_clusters c on c.cluster='devnet' and c.expected_genesis=g.genesis
      where g.enabled and clock_timestamp()>=g.starts_at and clock_timestamp()<g.expires_at
        and new.activation_at=g.starts_at and new.activation_slot=g.start_slot) then return new; end if;
$inject$);
  execute definition;
  select pg_get_functiondef(oid),prosrc into strict definition,src from pg_proc where oid='public.referral_devnet_manual_commission_guard()'::regprocedure
    and prosecdef and pg_get_userbyid(proowner)='postgres' and proconfig=array['search_path=pg_catalog'];
  -- Exact approved raw bodies: compact source and token-identical DEV formatting.
  if encode(sha256(convert_to(src,'UTF8')),'hex') not in ('3ea8c9d077abb3d6d843729ec5b9f549403f8166da7ecfdc747879451e25ae5a','b0c3296a7cb4ad1da553842d131f2526e63096e0248821197dae49c7601de594') then raise exception 'manual commission guard baseline differs'; end if;
  if cardinality(string_to_array(src,E'\nbegin\n'))<>2 then raise exception 'unexpected guard injection boundary'; end if;
  definition:=replace(definition,E'\nbegin\n',E'\nbegin\n'
    ||$inject$  if new.cluster='devnet' and new.commission_bps=3000
      and new.program_id='A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ' and exists(
      select 1 from public.referral_devnet_automatic_gate g join public.referral_attribution_clusters c on c.cluster='devnet' and c.expected_genesis=g.genesis
      where g.enabled and clock_timestamp()>=g.starts_at and clock_timestamp()<g.expires_at
        and new.trade_finalized_at>=g.starts_at and new.trade_finalized_at<g.expires_at and new.trade_slot>g.start_slot
        and new.referred_wallet=g.buyer_wallet and new.referrer_wallet=g.referrer_wallet) then return new; end if;
$inject$);
  execute definition;
end $patch$;
-- Existing manual checks remain as fallback; no trigger is dropped/disabled.
commit;
