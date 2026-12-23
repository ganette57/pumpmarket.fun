-- Manual rollback/freeze only, not reversal of settled funds. Preserve every ledger/proof.
begin;
do $approval$
declare approved_project text:=null;
begin
  if approved_project is distinct from 'lrzxrciozsujfpxbazmq' then raise exception 'explicit PROD freeze approval required'; end if;
end $approval$;
update public.referral_payout_execution_settings set enabled=false where cluster='mainnet-beta';
update public.referral_financial_settings set commissions_enabled=false where cluster='mainnet-beta';
commit;
-- No DELETE/DROP, no reservation release, no signature replacement.
-- Existing signed/submitted intents still require reconciliation, even after freeze.
