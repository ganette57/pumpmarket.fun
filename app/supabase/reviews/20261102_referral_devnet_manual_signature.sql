-- AFTER manual BUY + finalized on-chain dry-run; approve only that exact signature.
begin;
set local search_path=pg_catalog;
do $approve$
declare approved_project text := null; approved_signature text := null;
begin
  if approved_project is distinct from 'gvdgsulnogkmtdbwftcs' or current_user<>'postgres'
    or approved_signature is null or approved_signature !~ '^[1-9A-HJ-NP-Za-km-z]{64,88}$'
    then raise exception 'explicit DEV signature approval required'; end if;
  if not exists(select 1 from public.referral_devnet_manual_gate where singleton and expires_at>clock_timestamp())
    then raise exception 'open unexpired window required'; end if;
  update public.referral_devnet_manual_gate set signature=approved_signature
    where singleton and (signature is null or signature=approved_signature);
  if not found then raise exception 'another signature already approved; do not replace'; end if;
end
$approve$;
commit;
