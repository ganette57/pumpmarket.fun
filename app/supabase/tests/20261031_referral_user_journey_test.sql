-- Isolated financial fixtures. No external calls or activation. All changes roll back.
begin;
set local plpgsql.check_asserts=on;
insert into public.referral_financial_origins(environment,origin) values ('journey-test','https://financial-dev.example.test');
do $test$
declare
  ctx jsonb := jsonb_build_object('environment','journey-test','origin','https://financial-dev.example.test');
  a text := 'did:privy:journey-a'; b text := 'did:privy:journey-b'; c text := 'did:privy:journey-c';
  out_value jsonb; proof uuid; eligibility uuid; before_audit bigint;
begin
  assert not exists(select 1 from public.referral_financial_settings where commissions_enabled);
  perform public.referral_attribution_command('enroll',ctx||jsonb_build_object('did',a,'wallet',repeat('A',32),'code',repeat('a',32)));
  select count(*) into before_audit from public.referral_attribution_audit;
  perform public.referral_attribution_command('enroll',ctx||jsonb_build_object('did',a,'wallet',repeat('A',32),'code',repeat('d',32)));
  assert (select count(*)=before_audit from public.referral_attribution_audit), 'repeat enrollment must not append audit';
  assert (select code=repeat('a',32) from public.referral_financial_invites where did=a), 'stable personal code';
  perform public.referral_attribution_command('capture',ctx||jsonb_build_object('code',repeat('a',32),'token_hash',repeat('1',64)));
  perform public.referral_attribution_command('enroll',ctx||jsonb_build_object('did',b,'wallet',repeat('B',32),'code',repeat('b',32),'capture_hash',repeat('1',64)));
  perform public.referral_attribution_command('enroll',ctx||jsonb_build_object('did',c,'wallet',repeat('C',32),'code',repeat('c',32)));
  out_value := public.referral_attribution_command('summary',ctx||jsonb_build_object('did',a,'cluster','devnet'));
  assert out_value->>'referredCount'='1';
  assert out_value->>'pendingLamports'='0' and out_value->>'availableLamports'='0' and out_value->>'reservedLamports'='0';
  assert out_value->>'confirmedPayoutLamports'='0';
  assert jsonb_array_length(out_value->'wallets')=1 and out_value->'wallets'->0->>'wallet'=repeat('A',32);
  out_value := public.referral_attribution_command('summary',ctx||jsonb_build_object('did',c,'cluster','devnet','wallet',repeat('A',32),'referrer_did',a));
  assert out_value->>'referredCount'='0' and out_value->'wallets'->0->>'wallet'=repeat('C',32), 'no client wallet/identity selector';
  begin
    perform public.referral_attribution_command('summary',ctx||jsonb_build_object('did',a,'cluster','mainnet-beta'));
    raise exception 'unapproved cluster accepted';
  exception when raise_exception then if sqlerrm <> 'financial cluster is not approved' then raise; end if; end;
  begin
    perform public.referral_attribution_command('summary',ctx||jsonb_build_object('did',a,'cluster','devnet','origin','https://attacker.invalid'));
    raise exception 'unapproved origin accepted';
  exception when raise_exception then if sqlerrm <> 'financial origin mismatch' then raise; end if; end;
  begin
    perform public.referral_attribution_command('capture',ctx||jsonb_build_object('code',repeat('a',32),'token_hash',repeat('2',64),'environment','unconfigured'));
    raise exception 'missing origin accepted';
  exception when raise_exception then if sqlerrm <> 'financial origin is not configured' then raise; end if; end;
  perform public.referral_attribution_command('capture',ctx||jsonb_build_object('code',repeat('c',32),'token_hash',repeat('3',64)));
  begin
    perform public.referral_attribution_command('enroll',ctx||jsonb_build_object('did',b,'wallet',repeat('B',32),'code',repeat('b',32),'capture_hash',repeat('3',64)));
    raise exception 'referrer changed';
  exception when raise_exception then if sqlerrm <> 'financial referrer is immutable' then raise; end if; end;
  begin
    perform public.referral_attribution_command('enroll',ctx||jsonb_build_object('did',a,'wallet',repeat('A',32),'code',repeat('a',32),'capture_hash',repeat('1',64)));
    raise exception 'self-referral accepted';
  exception when raise_exception then if sqlerrm <> 'same-identity self-referral' then raise; end if; end;
  proof := gen_random_uuid();
  perform public.referral_attribution_command('challenge',ctx||jsonb_build_object('did',b,'wallet',repeat('D',32),'id',proof,'nonce',repeat('4',64),'domain','https://financial-dev.example.test'));
  -- Cryptographic proof is verified by TS, not by this trusted-attestor SQL fixture.
  perform public.referral_attribution_command('prove_wallet',ctx||jsonb_build_object('did',b,'id',proof,'signature',repeat('2',88)));
  out_value := public.referral_attribution_command('summary',ctx||jsonb_build_object('did',a,'cluster','devnet'));
  assert out_value->>'referredCount'='1', 'multiple wallets must not inflate referrals';
  begin
    perform public.referral_attribution_command('prove_wallet',ctx||jsonb_build_object('did',b,'id',proof,'signature',repeat('2',88)));
    raise exception 'proof replay accepted';
  exception when raise_exception then if sqlerrm <> 'expired or consumed ownership challenge' then raise; end if; end;
  begin
    insert into public.referral_wallet_challenges(id,did,wallet,nonce,domain,environment)
      values(gen_random_uuid(),b,repeat('E',32),repeat('5',64),'https://attacker.invalid','journey-test');
    raise exception 'direct origin bypass';
  exception when raise_exception then if sqlerrm <> 'financial origin mismatch' then raise; end if; end;
  update public.referral_attribution_clusters set expected_genesis='journey-genesis' where cluster='devnet';
  out_value := public.referral_attribution_command('prepare_eligibility',ctx||jsonb_build_object('did',b,'wallet',repeat('D',32),'cluster','devnet'));
  eligibility := (out_value->>'id')::uuid;
  perform public.referral_attribution_command('observe_head',ctx||jsonb_build_object('did',b,'id',eligibility,'head','200','genesis','journey-genesis'));
  begin
    perform public.referral_attribution_command('open_eligibility',ctx||jsonb_build_object('did',b,'id',eligibility,'finalized_slot','200','genesis','journey-genesis'));
    raise exception 'retroactive slot accepted';
  exception when raise_exception then if sqlerrm <> 'a later finalized boundary is required' then raise; end if; end;
  perform public.referral_attribution_command('open_eligibility',ctx||jsonb_build_object('did',b,'id',eligibility,'finalized_slot','210','genesis','journey-genesis'));
  out_value := public.referral_attribution_command('summary',ctx||jsonb_build_object('did',b,'cluster','devnet'));
  assert exists(select 1 from jsonb_array_elements(out_value->'wallets') w where w->>'wallet'=repeat('D',32) and w->>'state'='ready');
  update public.referral_attribution_clusters set expected_genesis='changed-genesis' where cluster='devnet';
  out_value := public.referral_attribution_command('summary',ctx||jsonb_build_object('did',b,'cluster','devnet'));
  assert exists(select 1 from jsonb_array_elements(out_value->'wallets') w where w->>'wallet'=repeat('D',32) and w->>'state'='stale');
  perform public.referral_attribution_command('revoke_wallet',ctx||jsonb_build_object('did',b,'wallet',repeat('D',32)));
  out_value := public.referral_attribution_command('summary',ctx||jsonb_build_object('did',b,'cluster','devnet'));
  assert exists(select 1 from jsonb_array_elements(out_value->'wallets') w where w->>'wallet'=repeat('D',32) and w->>'state'='revoked');
end
$test$;
set local role referral_attribution_verifier;
do $permissions$
begin
  begin perform 1 from public.referral_financial_origins; raise exception 'direct origin SELECT accepted'; exception when insufficient_privilege then null; end;
  begin perform 1 from public.referral_commissions; raise exception 'direct commission SELECT accepted'; exception when insufficient_privilege then null; end;
  assert not has_function_privilege(current_user,'public.referral_resolve_financial_attribution(text,text)','EXECUTE');
  assert not has_function_privilege(current_user,'public.referral_challenge_origin_guard()','EXECUTE');
  perform public.referral_attribution_command('summary',jsonb_build_object('did','did:privy:journey-a','environment','journey-test','origin','https://financial-dev.example.test','cluster','devnet'));
  begin
    perform public.referral_attribution_command('__c223_read_only_probe__','{}');
    raise exception 'diagnostic unexpectedly accepted';
  exception when raise_exception then if sqlerrm <> 'verified Privy DID required' then raise; end if; end;
end
$permissions$;
reset role;
select 'PASS: referral journey isolation, idempotence, origins, wallet proofs, genesis, boundaries and restricted summary' as result;
rollback;
