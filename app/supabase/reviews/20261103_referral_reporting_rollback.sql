-- Manual, owner-only, fail-closed rollback BEFORE any administrative decisions.
-- If audit rows exist: preserve them and recover by roll-forward, never delete.
begin;
do $guard$
declare approved_project text:=null;
begin
  if approved_project is distinct from 'gvdgsulnogkmtdbwftcs' then raise exception 'explicit DEV project approval required'; end if;
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    or exists(select 1 from public.referral_financial_admin_audit) then raise exception 'preserve financial history; roll-forward recovery required'; end if;
  if not exists(select 1 from pg_proc where oid='public.referral_attribution_command(text,jsonb)'::regprocedure
    and proowner=(select oid from pg_roles where rolname=current_user)
    and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='bdddf4456144803c8aa74595f14d00aae3c06cb34acbddad343df2d775a94328')
    or not exists(select 1 from pg_proc where oid='public.referral_financial_block_reason(uuid)'::regprocedure
      and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='e8b59b167c6d0bf3aafc9853bcc2860326dd702174dfb8b5058696382e73ae61')
    or not exists(select 1 from pg_proc where oid='public.referral_financial_admin_command(text,jsonb,text)'::regprocedure
      and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='751d20ca79d00d34e2188d9b895bce98bc9e21a9542e24265dda02e967f57e7b')
    then raise exception 'reporting definition drift; do not force rollback'; end if;
end $guard$;
drop function public.referral_financial_admin_command(text,jsonb,text);
drop function public.referral_financial_block_reason(uuid);
drop function public.referral_attribution_command(text,jsonb);
alter function public.referral_attribution_command_c2_base(text,jsonb) rename to referral_attribution_command;
grant execute on function public.referral_attribution_command(text,jsonb) to referral_attribution_verifier;
drop table public.referral_financial_admin_audit;
commit;
