-- Run AFTER processing/replaying the one new BUY and immediately closing the gate.
-- No wallet/signature to paste: uses the owner-approved unique DEV window.
begin transaction read only;
with approved as (select * from public.referral_devnet_automatic_gate where singleton),
ledger as (
  select c.* from public.referral_commissions c join approved g on c.cluster='devnet'
    and c.referred_wallet=g.buyer_wallet and c.referrer_wallet=g.referrer_wallet
    and c.trade_slot>g.start_slot and c.trade_finalized_at>=g.starts_at and c.trade_finalized_at<g.expires_at
  where c.is_buy
), platform as (select * from ledger where fee_source='platform')
select jsonb_build_object(
  'windowUnique',(select count(*)=1 from approved),
  'commissionsClosed',not exists(select 1 from public.referral_financial_settings where commissions_enabled),
  'windowClosed',not exists(select 1 from approved where enabled),
  'paymentsClosedAndTreasuryEmpty',not exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null),
  'noPayoutSinceOpening',not exists(select 1 from public.referral_payout_execution_intents p join approved g on p.created_at>=g.starts_at),
  'exactlyOneNewPlatformCommission',(select count(*)=1 from platform),
  'exact30PercentLamports',(select coalesce(bool_and(commission_bps=3000 and commission_lamports=public.referral_calculate_commission_lamports(eligible_fee_lamports,3000)),false) from ledger),
  'attributedPair',(select coalesce(bool_and(exists(select 1 from public.referral_financial_wallets b
    join public.referral_financial_relationships r on r.referred_did=b.did join public.referral_financial_wallets a on a.did=r.referrer_did
    where b.wallet=p.referred_wallet and a.wallet=p.referrer_wallet)),false) from platform p),
  'verifiedActivityMatchesFee',(select coalesce(bool_and(exists(select 1 from public.referral_real_activity a
    join public.referral_real_activity_details d on d.activity_id=a.id
    where a.cluster=p.cluster and a.signature=p.trade_signature and a.event_index=p.event_index and a.wallet=p.referred_wallet
      and d.platform_fee_lamports=p.eligible_fee_lamports)),false) from platform p),
  'platformEntries',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'signature',trade_signature,'eventIndex',event_index,'slot',trade_slot::text,
    'eligibleFeeLamports',eligible_fee_lamports::text,'commissionLamports',commission_lamports::text,'status',status)),'[]'::jsonb) from platform),
  'pendingCreatorCommissionLamports',(select coalesce(sum(commission_lamports),0)::text from ledger where fee_source='official_creator' and status='pending')
) as devnet_result;
rollback;
