-- Optional schema recovery ONLY after CLOSE, never delete ledger/proofs.
begin;
set local search_path=pg_catalog;
set local lock_timeout='5s';
do $preflight$
declare approved_project text := null;
begin
  if approved_project is distinct from 'gvdgsulnogkmtdbwftcs' or current_user<>'postgres'
    then raise exception 'explicit DEV project approval required'; end if;
  lock table public.referral_financial_settings in share row exclusive mode;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_devnet_manual_gate)
    then raise exception 'close the manual session before schema rollback'; end if;
  if not exists(select 1 from pg_proc where oid=to_regprocedure('public.referral_localhost_activation_guard()')
    and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='9681b782f1ed7291f72c5162f4e3864cd97aa254c96a32df885082257c5ee951')
    then raise exception 'manual guard differs; stop for review'; end if;
end
$preflight$;
create or replace function public.referral_localhost_activation_guard()
returns trigger language plpgsql security definer set search_path=pg_catalog as $guard$
begin
  if new.commissions_enabled and exists(select 1 from public.referral_financial_origins
    where origin='http://localhost:3000') then
    raise exception 'remove localhost financial origin before any activation';
  end if;
  return new;
end
$guard$;
revoke all on function public.referral_localhost_activation_guard()
  from public,anon,authenticated,service_role,referral_attribution_verifier;
drop trigger referral_devnet_manual_commission_guard on public.referral_commissions;
drop function public.referral_devnet_manual_commission_guard();
drop table public.referral_devnet_manual_gate;
-- No CASCADE, historical ledger deletion, activation boundary rewrite or legacy change.
commit;
