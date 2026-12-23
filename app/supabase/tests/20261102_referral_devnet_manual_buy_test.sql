-- MANUAL DEV after approval, while CLOSED. Synthetic SQL fixtures, NOT chain
-- validation. Everything (including temporary test activation) is rolled back.
begin;
set local search_path=pg_catalog;
set local plpgsql.check_asserts=on;
do $test$
declare
  ctx jsonb:=jsonb_build_object('environment','manual-buy-test','origin','https://manual-buy.example.test');
  a text:='did:privy:manual-buy-a'; b text:='did:privy:manual-buy-b';
  wa text:=repeat('A',32); wb text:=repeat('B',32); sig text:=repeat('s',88);
  out_value jsonb; commission_id uuid; again uuid; boundary uuid; traded timestamptz; gate_start timestamptz;
begin
  assert not exists(select 1 from public.referral_financial_settings where commissions_enabled);
  assert not exists(select 1 from public.referral_devnet_manual_gate);
  assert (select relrowsecurity from pg_class where oid='public.referral_devnet_manual_gate'::regclass);
  assert not has_table_privilege('service_role','public.referral_devnet_manual_gate','SELECT,INSERT,UPDATE,DELETE,TRUNCATE');
  assert not has_table_privilege('referral_attribution_verifier','public.referral_devnet_manual_gate','SELECT,INSERT,UPDATE,DELETE');
  assert not has_function_privilege('anon','public.referral_devnet_manual_commission_guard()','EXECUTE');
  assert not has_function_privilege('referral_attribution_verifier','public.referral_devnet_manual_commission_guard()','EXECUTE');
  begin
    update public.referral_financial_settings set commissions_enabled=true where cluster='devnet';
    raise exception 'activation without gate accepted';
  exception when raise_exception then if sqlerrm<>'valid owner-approved DEVNET manual gate required' then raise; end if; end;
  begin
    update public.referral_financial_settings set commissions_enabled=true where cluster='mainnet-beta';
    raise exception 'mainnet activation accepted';
  exception when raise_exception then if sqlerrm<>'manual DEV installation forbids mainnet activation' then raise; end if; end;

  insert into public.referral_financial_origins(environment,origin) values('manual-buy-test','https://manual-buy.example.test');
  update public.referral_attribution_clusters set expected_genesis='manual-buy-genesis' where cluster='devnet';
  perform public.referral_attribution_command('enroll',ctx||jsonb_build_object('did',a,'wallet',wa,'code',repeat('a',32)));
  perform public.referral_attribution_command('capture',ctx||jsonb_build_object('code',repeat('a',32),'token_hash',repeat('1',64)));
  perform public.referral_attribution_command('enroll',ctx||jsonb_build_object('did',b,'wallet',wb,'code',repeat('b',32),'capture_hash',repeat('1',64)));
  out_value:=public.referral_attribution_command('prepare_eligibility',ctx||jsonb_build_object('did',b,'wallet',wb,'cluster','devnet'));
  boundary:=(out_value->>'id')::uuid;
  perform public.referral_attribution_command('observe_head',ctx||jsonb_build_object('did',b,'id',boundary,'genesis','manual-buy-genesis','head','100'));
  perform public.referral_attribution_command('open_eligibility',ctx||jsonb_build_object('did',b,'id',boundary,'genesis','manual-buy-genesis','finalized_slot','101'));
  gate_start:=clock_timestamp(); traded:=gate_start+interval '1 second';
  insert into public.referral_devnet_manual_gate(singleton,genesis,starts_at,start_slot,expires_at,buyer_wallet,referrer_wallet,signature)
    values(true,'manual-buy-genesis',gate_start,102,gate_start+interval '10 minutes',wb,wa,sig);
  update public.referral_financial_settings set commissions_enabled=true,activation_at=gate_start,activation_slot=102 where cluster='devnet';
  -- Exact existing RPC, not a direct table insert or bypassed trigger.
  commission_id:=public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',sig,0,'platform',wa,wb,'manual-market','user-creator',true,100000,103,traded);
  again:=public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',sig,0,'platform',wa,wb,'manual-market','user-creator',true,100000,103,traded);
  assert commission_id=again and (select count(*)=1 from public.referral_commissions where trade_signature=sig);
  assert (select commission_lamports=30000 and status='available' and attribution_eligibility_id=boundary from public.referral_commissions where id=commission_id);
  out_value:=public.referral_attribution_command('summary',ctx||jsonb_build_object('did',a,'cluster','devnet'));
  assert out_value->>'availableLamports'='30000' and out_value->>'pendingLamports'='0';
  out_value:=public.referral_attribution_command('summary',ctx||jsonb_build_object('did',b,'cluster','devnet'));
  assert out_value->>'availableLamports'='0';
  begin
    perform public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',repeat('t',88),0,'platform',wa,wb,'manual-market','user-creator',true,100000,103,traded);
    raise exception 'unapproved signature accepted';
  exception when insufficient_privilege then null; end;
  update public.referral_devnet_manual_gate set expires_at=starts_at+interval '1 microsecond';
  begin
    perform public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',sig,1,'platform',wa,wb,'manual-market','user-creator',true,100000,103,traded);
    raise exception 'expired window accepted';
  exception when insufficient_privilege then null; end;
  assert not exists(select 1 from public.referral_payouts where referrer_wallet=wa);
end
$test$;
rollback;
