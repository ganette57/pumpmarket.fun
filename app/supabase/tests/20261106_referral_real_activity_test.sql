-- Complete file only, single rollback transaction. Synthetic local/DEV fixtures.
begin;
set local plpgsql.check_asserts=on;
do $test$
declare a text:='did:privy:activity-test-A'; b text:='did:privy:activity-test-B';
  input jsonb; result jsonb; ident uuid;
begin
  assert not exists(select 1 from public.referral_financial_settings where commissions_enabled);
  assert not exists(select 1 from public.referral_payout_execution_settings where enabled);
  insert into public.referral_financial_origins(environment,origin) values('activity-test','https://activity-test.invalid');
  update public.referral_attribution_clusters set expected_genesis='activity-test-genesis' where cluster='devnet';
  perform public.referral_attribution_command('enroll',jsonb_build_object('did',a,'wallet',repeat('A',32),'code',repeat('a',32),
    'environment','activity-test','origin','https://activity-test.invalid'));
  perform public.referral_attribution_command('capture',jsonb_build_object('code',repeat('a',32),'token_hash',repeat('1',64),
    'environment','activity-test','origin','https://activity-test.invalid'));
  perform public.referral_attribution_command('enroll',jsonb_build_object('did',b,'wallet',repeat('B',32),'code',repeat('b',32),
    'capture_hash',repeat('1',64),'environment','activity-test','origin','https://activity-test.invalid'));
  result:=public.referral_attribution_command('prepare_eligibility',jsonb_build_object('did',b,'wallet',repeat('B',32),'cluster','devnet',
    'environment','activity-test','origin','https://activity-test.invalid'));
  ident:=(result->>'id')::uuid;
  perform public.referral_attribution_command('observe_head',jsonb_build_object('did',b,'id',ident,'head','200','genesis','activity-test-genesis',
    'environment','activity-test','origin','https://activity-test.invalid'));
  perform public.referral_attribution_command('open_eligibility',jsonb_build_object('did',b,'id',ident,'finalized_slot','210','genesis','activity-test-genesis',
    'environment','activity-test','origin','https://activity-test.invalid'));
  input:=jsonb_build_object('cluster','devnet','programId','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'signature','activity-buy-test','eventIndex',0,'wallet',repeat('B',32),'market','activity-market','isBuy',true,
    'slot','211','finalizedAt',clock_timestamp(),'genesis','activity-test-genesis');
  perform public.referral_record_real_activity(input);
  perform public.referral_record_real_activity(input);
  perform public.referral_record_real_activity(input||jsonb_build_object('signature','activity-sell-test','isBuy',false));
  result:=public.referral_attribution_command('summary',jsonb_build_object('did',a,'cluster','devnet','environment','activity-test','origin','https://activity-test.invalid'));
  assert result->>'activeTraders'='1';
  assert result->>'generatedLamports'='0' and result->>'confirmedPayoutLamports'='0';
  assert jsonb_array_length(result->'activityHistory')=2;
  result:=public.referral_attribution_command('summary',jsonb_build_object('did',b,'cluster','devnet','environment','activity-test','origin','https://activity-test.invalid'));
  assert result->>'activeTraders'='0' and jsonb_array_length(result->'activityHistory')=0;
  begin
    perform public.referral_record_real_activity(input||jsonb_build_object('market','changed'));
    raise exception 'conflicting replay accepted';
  exception when raise_exception then if sqlerrm<>'conflicting activity replay' then raise; end if;end;
  begin
    perform public.referral_record_real_activity(input||jsonb_build_object('signature','wrong-genesis','genesis','wrong'));
    raise exception 'wrong genesis accepted';
  exception when insufficient_privilege then null;end;
  begin
    perform public.referral_record_real_activity(input||jsonb_build_object('signature','early-slot','slot','209'));
    raise exception 'early activity accepted';
  exception when insufficient_privilege then null;end;
  result:=public.referral_claim_activity_job(a,'activity-test','devnet');
  assert result->>'wallet'=repeat('B',32);
  assert public.referral_claim_activity_job(a,'activity-test','devnet') is null;
  perform public.referral_enqueue_activity('devnet',repeat('B',32),
    '[{"signature":"discovery-old","slot":"100"},{"signature":"discovery-new","slot":"500"},{"signature":"discovery-mid","slot":"400"}]');
  result:=(select jsonb_agg(signature order by slot desc) from public.referral_claim_activity_transactions('devnet',repeat('B',32)));
  assert result='["discovery-new","discovery-mid"]'::jsonb;
  assert not exists(select 1 from public.referral_claim_activity_transactions('devnet',repeat('C',32)));
  assert not has_table_privilege('anon','public.referral_real_activity','SELECT,INSERT,UPDATE,DELETE');
  assert not has_table_privilege('authenticated','public.referral_real_activity','SELECT,INSERT,UPDATE,DELETE');
  assert not has_table_privilege('service_role','public.referral_real_activity','INSERT,UPDATE,DELETE');
  assert not has_function_privilege('referral_attribution_verifier','public.referral_record_real_activity(jsonb)','EXECUTE');
  assert not has_function_privilege('service_role','public.referral_attribution_command_r4_base(text,jsonb)','EXECUTE');
  result:=public.referral_financial_admin_command('overview',jsonb_build_object('cluster','devnet'),'wallet:'||repeat('A',32));
  assert result->>'activeTraders'='1';
  perform public.referral_attribution_command('revoke_wallet',jsonb_build_object('did',b,'wallet',repeat('B',32),'environment','activity-test','origin','https://activity-test.invalid'));
  perform public.referral_record_real_activity(input); -- exact historical evidence preserved
  begin
    perform public.referral_record_real_activity(input||jsonb_build_object('signature','after-revocation'));
    raise exception 'revoked activity accepted';
  exception when insufficient_privilege then null;end;
  assert not exists(select 1 from public.referral_commissions where referred_wallet=repeat('B',32));
  assert not exists(select 1 from public.referral_payout_execution_intents);
  assert not exists(select 1 from public.referral_financial_settings where commissions_enabled);
end $test$;
rollback;
