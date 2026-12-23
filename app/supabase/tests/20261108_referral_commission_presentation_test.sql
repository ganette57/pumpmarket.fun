-- Execute the COMPLETE file; all fixtures and configuration roll back.
begin;
set local plpgsql.check_asserts=on;
do $test$
declare input jsonb; result jsonb; ident uuid; activity uuid; a text:='did:privy:details-test-A'; b text:='did:privy:details-test-B'; role_name text;
begin
  assert not exists(select 1 from public.referral_financial_settings where commissions_enabled);
  assert not exists(select 1 from public.referral_payout_execution_settings where enabled or treasury_wallet is not null);
  insert into public.referral_financial_origins(environment,origin) values('details-test','https://details-test.invalid');
  update public.referral_attribution_clusters set expected_genesis='details-test-genesis' where cluster='devnet';
  perform public.referral_attribution_command('enroll',jsonb_build_object('did',a,'wallet',repeat('D',32),'code',repeat('d',32),'environment','details-test','origin','https://details-test.invalid'));
  perform public.referral_attribution_command('capture',jsonb_build_object('code',repeat('d',32),'token_hash',repeat('4',64),'environment','details-test','origin','https://details-test.invalid'));
  perform public.referral_attribution_command('enroll',jsonb_build_object('did',b,'wallet',repeat('E',32),'code',repeat('e',32),'capture_hash',repeat('4',64),'environment','details-test','origin','https://details-test.invalid'));
  result:=public.referral_attribution_command('prepare_eligibility',jsonb_build_object('did',b,'wallet',repeat('E',32),'cluster','devnet','environment','details-test','origin','https://details-test.invalid'));
  ident:=(result->>'id')::uuid;
  perform public.referral_attribution_command('observe_head',jsonb_build_object('did',b,'id',ident,'head','200','genesis','details-test-genesis','environment','details-test','origin','https://details-test.invalid'));
  perform public.referral_attribution_command('open_eligibility',jsonb_build_object('did',b,'id',ident,'finalized_slot','210','genesis','details-test-genesis','environment','details-test','origin','https://details-test.invalid'));
  input:=jsonb_build_object('cluster','devnet','programId','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ','signature','details-buy-test','eventIndex',0,
    'wallet',repeat('E',32),'market','details-market','isBuy',true,'slot','211','finalizedAt',clock_timestamp(),'genesis','details-test-genesis');
  perform public.referral_record_real_activity(input); -- Previously persisted R5 activity with no amount.
  assert (select count(*)=1 from public.referral_missing_activity_details(a,'details-test','devnet',repeat('E',32)));
  assert not exists(select 1 from public.referral_missing_activity_details('did:privy:outsider','details-test','devnet',repeat('E',32)));
  input:=input||jsonb_build_object('grossLamports','100000099','platformFeeLamports','1000000','creatorFeeLamports','2000001','marketName','France vs Portugal');
  perform public.referral_record_real_activity(input); perform public.referral_record_real_activity(input);
  select id into strict activity from public.referral_real_activity where signature='details-buy-test' and cluster='devnet';
  assert public.referral_activity_item(activity)->>'grossLamports'='100000099';
  assert public.referral_activity_item(activity)->>'commissionLamports'='0';
  assert not exists(select 1 from public.referral_missing_activity_details(a,'details-test','devnet',repeat('E',32)));
  begin
    perform public.referral_record_real_activity(input||jsonb_build_object('grossLamports','200000000','platformFeeLamports','2000000','creatorFeeLamports','4000000'));
    raise exception 'amount replay accepted';
  exception when raise_exception then if sqlerrm<>'conflicting activity amount replay' then raise; end if; end;
  begin
    perform public.referral_record_real_activity(input||jsonb_build_object('signature','details-invalid-fees','creatorFeeLamports','1'));
    raise exception 'incorrect fee accepted';
  exception when check_violation then null; end;
  begin
    perform public.referral_record_real_activity(input||jsonb_build_object('genesis','wrong'));
    raise exception 'wrong genesis accepted';
  exception when raise_exception then if sqlerrm<>'activity details genesis mismatch' then raise; end if; end;
  perform public.referral_record_real_activity(input||jsonb_build_object('signature','details-sell-test','isBuy',false));
  result:=public.referral_attribution_command('summary',jsonb_build_object('did',a,'cluster','devnet','environment','details-test','origin','https://details-test.invalid'));
  assert result->>'verifiedTransactionCount'='2';
  assert result->'activityHistory'->0->>'marketName'='France vs Portugal';
  assert result->>'generatedLamports'='0';
  result:=public.referral_attribution_command('summary',jsonb_build_object('did',b,'cluster','devnet','environment','details-test','origin','https://details-test.invalid'));
  assert result->>'verifiedTransactionCount'='0';
  result:=public.referral_financial_admin_command('referrer_details',jsonb_build_object('cluster','devnet','referrerWallet',repeat('D',32)),'wallet:'||repeat('D',32));
  assert jsonb_array_length(result->'referees')=1;
  assert result->'referees'->0->>'tradeCount'='2';
  assert result->'referees'->0->>'volumeLamports'='200000198';
  assert result->'referees'->0->>'commissionLamports'='0';
  assert result->'referees'->0->>'id'<>b; -- No raw Privy DID in new drill-down.
  assert jsonb_array_length(result->'referees'->0->'transactions')=2;
  foreach role_name in array array['anon','authenticated','service_role','referral_attribution_verifier'] loop
    assert not has_table_privilege(role_name,'public.referral_real_activity_details','SELECT,INSERT,UPDATE,DELETE,TRUNCATE');
    assert not has_function_privilege(role_name,'public.referral_activity_item(uuid)','EXECUTE');
    assert not has_function_privilege(role_name,'public.referral_attribution_command_r5_base(text,jsonb)','EXECUTE');
    assert not has_function_privilege(role_name,'public.referral_financial_admin_command_r5_base(text,jsonb,text)','EXECUTE');
  end loop;
  assert not has_function_privilege('referral_attribution_verifier','public.referral_financial_admin_command(text,jsonb,text)','EXECUTE');
  begin update public.referral_real_activity_details set market_name='changed' where activity_id=activity;
    raise exception 'mutable details'; exception when insufficient_privilege then null; end;
  assert not exists(select 1 from public.referral_commissions where referred_wallet=repeat('E',32));
  assert not exists(select 1 from public.referral_payout_execution_intents);

  result:=public.referral_activity_item(activity);
  assert result->>'estimatedCommissionLamports'='300000';
  assert result->>'eligiblePlatformFeeLamports'='1000000';
  assert result->>'verifiedCreatorFeeLamports'='0'; -- Creator escrow is NOT a verified claim.
  assert result->>'recordedCommissionLamports'='0' and result->'commissionStatuses'='[]'::jsonb;
  assert (result->>'commissionsEnabled')::boolean=false;
  perform public.referral_record_real_activity((input-'grossLamports'-'platformFeeLamports'-'creatorFeeLamports')||jsonb_build_object('signature','details-unknown-amount'));
  result:=public.referral_activity_item((select id from public.referral_real_activity where signature='details-unknown-amount' and cluster='devnet'));
  assert result->>'estimatedCommissionLamports' is null;
  result:=public.referral_financial_admin_command('referrer_details',jsonb_build_object('cluster','devnet','referrerWallet',repeat('D',32)),'wallet:'||repeat('D',32));
  assert result->'referees'->0->>'estimatedCommissionLamports' is null; -- Partial history never masquerades as a complete total.
  assert result->'referees'->0->>'recordedCommissionLamports'='0';
  assert not has_function_privilege('service_role','public.referral_activity_item_r51_base(uuid)','EXECUTE');
  assert not has_function_privilege('referral_attribution_verifier','public.referral_financial_admin_command_r51_base(text,jsonb,text)','EXECUTE');
  assert not exists(select 1 from public.referral_commissions where referred_wallet=repeat('E',32));

end $test$;
rollback;
