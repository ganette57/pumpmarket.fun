-- =====================================================================
-- Referral Phase A — enforce append-only payout audit rows
-- =====================================================================
-- Additive DEV patch for an already-applied
-- 20261015_referral_financial_foundation.sql migration.
-- This patch touches only public.referral_payout_audit and the new
-- referral-specific function/triggers defined below.
-- =====================================================================

begin;

create or replace function public.referral_reject_payout_audit_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
begin
  raise exception using
    errcode = '42501',
    message = 'referral payout audit rows are append-only';
end;
$function$;

do $install_referral_payout_audit_triggers$
begin
  if not exists (
    select 1
    from pg_catalog.pg_trigger
    where tgrelid = 'public.referral_payout_audit'::regclass
      and tgname = 'referral_payout_audit_reject_update_delete'
      and not tgisinternal
  ) then
    execute $trigger$
      create trigger referral_payout_audit_reject_update_delete
      before update or delete on public.referral_payout_audit
      for each row execute function public.referral_reject_payout_audit_mutation()
    $trigger$;
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_trigger
    where tgrelid = 'public.referral_payout_audit'::regclass
      and tgname = 'referral_payout_audit_reject_truncate'
      and not tgisinternal
  ) then
    execute $trigger$
      create trigger referral_payout_audit_reject_truncate
      before truncate on public.referral_payout_audit
      for each statement execute function public.referral_reject_payout_audit_mutation()
    $trigger$;
  end if;
end;
$install_referral_payout_audit_triggers$;

revoke all on table public.referral_payout_audit
  from public, anon, authenticated, service_role;
grant select, insert on table public.referral_payout_audit to service_role;

revoke all on function public.referral_reject_payout_audit_mutation()
  from public, anon, authenticated, service_role;

commit;
