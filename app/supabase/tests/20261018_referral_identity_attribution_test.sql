-- Run after Phase C.2. Isolated fixtures only; ALL changes roll back.
-- Ownership actions below simulate the trusted backend attestor. Real signatures are tested in JS.
begin;
set local plpgsql.check_asserts = on;
-- Keep interval assertions deterministic across host timezones/DST transitions.
set local timezone = 'UTC';

do $test$
declare
  role_name text;
  object_name text;
  a text := 'did:privy:c2-referrer-a';
  b text := 'did:privy:c2-referrer-b';
  c text := 'did:privy:c2-referred';
  wa text := repeat('A',32);
  wb text := repeat('B',32);
  wc text := repeat('C',32);
  wx text := repeat('D',32);
  out_value jsonb;
  eligibility uuid;
  mainnet_eligibility uuid;
  started timestamptz;
  commission_id uuid;
  claim uuid := gen_random_uuid();
  source_row public.referral_commissions;
begin
  foreach role_name in array array['anon','authenticated','service_role'] loop
    assert not has_function_privilege(role_name,'public.referral_attribution_command(text,jsonb)','EXECUTE'), 'untrusted attestor execution';
    foreach object_name in array array['referral_financial_identities','referral_financial_wallets','referral_wallet_proofs',
      'referral_financial_invites','referral_financial_captures','referral_financial_relationships',
      'referral_wallet_challenges','referral_wallet_eligibility','referral_attribution_audit','referral_financial_review_flags'] loop
      assert not has_table_privilege(role_name,'public.' || object_name,'SELECT'), 'private attribution table readable';
      assert not has_table_privilege(role_name,'public.' || object_name,'INSERT'), 'direct attribution insert';
      assert not has_table_privilege(role_name,'public.' || object_name,'UPDATE'), 'direct attribution update';
      assert not has_table_privilege(role_name,'public.' || object_name,'DELETE'), 'direct attribution delete';
      assert not has_table_privilege(role_name,'public.' || object_name,'TRUNCATE'), 'direct attribution truncate';
    end loop;
  end loop;
  assert has_function_privilege('referral_attribution_verifier','public.referral_attribution_command(text,jsonb)','EXECUTE');
  assert not pg_has_role('service_role','referral_attribution_verifier','MEMBER');
  assert not has_table_privilege('service_role','public.referral_commissions','INSERT');
  assert not has_table_privilege('service_role','public.referral_commissions','UPDATE');
  assert not has_table_privilege('service_role','public.referral_commissions','DELETE');
  assert not has_table_privilege('service_role','public.referral_commissions','TRUNCATE');
  assert (select not commissions_enabled from public.referral_financial_settings where cluster='devnet'), 'activation changed';

  perform public.referral_attribution_command('enroll',jsonb_build_object('did',a,'wallet',wa,'code',repeat('a',32),'environment','test'));
  perform public.referral_attribution_command('enroll',jsonb_build_object('did',b,'wallet',wb,'code',repeat('b',32),'environment','test'));
  out_value := public.referral_attribution_command('enroll',jsonb_build_object('did',c,'wallet',wc,'code',repeat('c',32),'environment','test'));
  assert not (out_value->>'hasReferrer')::boolean;
  out_value := public.referral_attribution_command('prepare_eligibility',jsonb_build_object('did',c,'wallet',wc,'cluster','devnet'));
  assert out_value->>'state' = 'no_referrer';
  begin
    perform public.referral_attribution_command('capture',jsonb_build_object('code',repeat('f',32),'token_hash',repeat('1',64)));
    raise exception 'invalid invite accepted';
  exception when no_data_found then null; end;

  out_value := public.referral_attribution_command('capture',jsonb_build_object('code',repeat('a',32),'token_hash',repeat('1',64)));
  assert not (out_value->>'reused')::boolean;
  assert (select expires_at-created_at between interval '29 days 23 hours 59 minutes' and interval '30 days 1 second'
    from public.referral_financial_captures where token_hash=repeat('1',64));
  out_value := public.referral_attribution_command('capture',jsonb_build_object('code',repeat('b',32),
    'existing_hash',repeat('1',64),'token_hash',repeat('2',64)));
  assert (out_value->>'reused')::boolean;
  assert not exists(select 1 from public.referral_financial_captures where token_hash=repeat('2',64));

  -- Previously unassigned identities may acquire a referrer later, never with backdated eligibility.
  out_value := public.referral_attribution_command('enroll',jsonb_build_object('did',c,'wallet',wc,'code',repeat('c',32),
    'environment','test','capture_hash',repeat('1',64)));
  assert (out_value->>'hasReferrer')::boolean;
  perform public.referral_attribution_command('enroll',jsonb_build_object('did',c,'wallet',wc,'code',repeat('d',32),
    'environment','test','capture_hash',repeat('1',64)));
  assert (select count(*)=1 from public.referral_financial_relationships where referred_did=c);
  perform public.referral_attribution_command('capture',jsonb_build_object('code',repeat('b',32),'token_hash',repeat('2',64)));
  begin
    perform public.referral_attribution_command('enroll',jsonb_build_object('did',c,'wallet',wc,'code',repeat('c',32),
      'environment','test','capture_hash',repeat('2',64)));
    raise exception 'referrer replacement accepted';
  exception when raise_exception then
    if sqlerrm <> 'financial referrer is immutable' then raise; end if;
  end;
  begin
    perform public.referral_attribution_command('enroll',jsonb_build_object('did',b,'wallet',wc,'code',repeat('b',32),'environment','test'));
    raise exception 'wallet takeover accepted';
  exception when raise_exception then
    if sqlerrm <> 'wallet belongs to a different financial identity' then raise; end if;
  end;
  begin
    perform public.referral_attribution_command('enroll',jsonb_build_object('did',a,'wallet',wa,'code',repeat('a',32),
      'environment','test','capture_hash',repeat('1',64)));
    raise exception 'self referral accepted';
  exception when raise_exception then
    if sqlerrm <> 'same-identity self-referral' then raise; end if;
  end;
  insert into public.referral_financial_captures(token_hash,code,created_at,expires_at)
    values(repeat('3',64),repeat('a',32),clock_timestamp()-interval '31 days',clock_timestamp()-interval '1 day');
  begin
    perform public.referral_attribution_command('enroll',jsonb_build_object('did',b,'wallet',wb,'code',repeat('b',32),
      'environment','test','capture_hash',repeat('3',64)));
    raise exception 'expired invite accepted';
  exception when raise_exception then
    if sqlerrm <> 'invalid or expired financial capture' then raise; end if;
  end;

  out_value := public.referral_attribution_command('challenge',jsonb_build_object('did',c,'wallet',wx,'id',claim,
    'nonce',repeat('4',64),'domain','https://funmarket.app','environment','test'));
  perform public.referral_attribution_command('prove_wallet',jsonb_build_object('did',c,'id',claim,'signature',repeat('2',88)));
  assert exists(select 1 from public.referral_financial_wallets where wallet=wx and did=c);
  assert (select referrer_did=a from public.referral_financial_relationships where referred_did=c);
  begin
    perform public.referral_attribution_command('prove_wallet',jsonb_build_object('did',c,'id',claim,'signature',repeat('2',88)));
    raise exception 'challenge replay accepted';
  exception when raise_exception then
    if sqlerrm <> 'expired or consumed ownership challenge' then raise; end if;
  end;
  insert into public.referral_wallet_challenges(id,did,wallet,nonce,domain,environment,created_at,expires_at)
    values(gen_random_uuid(),c,wx,repeat('5',64),'https://funmarket.app','test',clock_timestamp()-interval '10 minutes',clock_timestamp()-interval '5 minutes') returning id into claim;
  begin
    perform public.referral_attribution_command('prove_wallet',jsonb_build_object('did',c,'id',claim,'signature',repeat('2',88)));
    raise exception 'expired challenge accepted';
  exception when raise_exception then
    if sqlerrm <> 'expired or consumed ownership challenge' then raise; end if;
  end;

  -- TEST genesis values are local fixtures, never actual cluster configuration.
  update public.referral_attribution_clusters set expected_genesis='test-devnet' where cluster='devnet';
  update public.referral_attribution_clusters set expected_genesis='test-mainnet' where cluster='mainnet-beta';
  out_value := public.referral_attribution_command('prepare_eligibility',jsonb_build_object('did',c,'wallet',wc,'cluster','devnet'));
  eligibility := (out_value->>'id')::uuid;
  perform public.referral_attribution_command('observe_head',jsonb_build_object('did',c,'id',eligibility,'head','200','genesis','test-devnet'));
  begin
    perform public.referral_attribution_command('open_eligibility',jsonb_build_object('did',c,'id',eligibility,'finalized_slot','200','genesis','test-devnet'));
    raise exception 'old finalized slot accepted';
  exception when raise_exception then
    if sqlerrm <> 'a later finalized boundary is required' then raise; end if;
  end;
  perform public.referral_attribution_command('open_eligibility',jsonb_build_object('did',c,'id',eligibility,'finalized_slot','210','genesis','test-devnet'));
  select eligible_at into started from public.referral_wallet_eligibility where id=eligibility;
  assert exists(select 1 from public.referral_resolve_financial_attribution('devnet',wc));
  assert not exists(select 1 from public.referral_resolve_financial_attribution('mainnet-beta',wc));

  out_value := public.referral_attribution_command('prepare_eligibility',jsonb_build_object('did',c,'wallet',wx,'cluster','devnet'));
  assert out_value->>'state' = 'pending';
  out_value := public.referral_attribution_command('prepare_eligibility',jsonb_build_object('did',c,'wallet',wc,'cluster','mainnet-beta'));
  mainnet_eligibility := (out_value->>'id')::uuid;
  begin
    perform public.referral_attribution_command('observe_head',jsonb_build_object('did',c,'id',mainnet_eligibility,'head','900','genesis','test-devnet'));
    raise exception 'cross-cluster boundary accepted';
  exception when raise_exception then
    if sqlerrm <> 'unconfigured or mismatched cluster genesis' then raise; end if;
  end;
  assert not exists(select 1 from public.referral_resolve_financial_attribution('mainnet-beta',wc));
  perform public.referral_attribution_command('observe_head',jsonb_build_object('did',c,'id',mainnet_eligibility,'head','900','genesis','test-mainnet'));
  perform public.referral_attribution_command('open_eligibility',jsonb_build_object('did',c,'id',mainnet_eligibility,'finalized_slot','910','genesis','test-mainnet'));
  assert exists(select 1 from public.referral_resolve_financial_attribution('mainnet-beta',wc) where eligibility_genesis='test-mainnet');

  begin
    perform public.referral_insert_verified_commission('play','test-program','c2-play',0,'platform',wa,wc,'test-market','user-creator',true,100,211,started+interval '1 second');
    raise exception 'PLAY commission accepted';
  exception when raise_exception then
    if sqlerrm not like 'unknown referral financial cluster:%' then raise; end if;
  end;

  -- Activation is only changed inside this rollback-only test transaction.
  update public.referral_financial_settings set commissions_enabled=true,activation_at=started-interval '1 day',activation_slot=100 where cluster='devnet';
  begin
    perform public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      'c2-before-activation',0,'platform',wa,wc,'test-market','user-creator',true,100,99,started+interval '1 second');
    raise exception 'pre-activation commission accepted';
  exception when raise_exception then
    if sqlerrm <> 'trade predates referral financial slot activation' then raise; end if;
  end;
  begin
    perform public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      'c2-before-enrollment',0,'platform',wa,wc,'test-market','user-creator',true,100,211,started-interval '1 second');
    raise exception 'pre-enrollment commission accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      'c2-old-slot',0,'platform',wa,wc,'test-market','user-creator',true,100,210,started+interval '1 second');
    raise exception 'boundary-slot commission accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      'c2-forged-referrer',0,'platform',wb,wc,'test-market','user-creator',true,100,211,started+interval '1 second');
    raise exception 'RPC forged referrer accepted';
  exception when insufficient_privilege then null; end;

  commission_id := public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'c2-valid',0,'platform',wa,wc,'test-market','user-creator',true,100,211,started+interval '1 second');
  assert (select commission_lamports=30 and attribution_eligibility_id=eligibility from public.referral_commissions where id=commission_id);
  assert commission_id = public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'c2-valid',0,'platform',wa,wc,'test-market','user-creator',true,100,211,started+interval '1 second');
  -- Changing the independently pinned genesis invalidates old eligibility without
  -- rewriting historical boundaries, proof, or existing commissions.
  update public.referral_attribution_clusters set expected_genesis='changed-pin' where cluster='devnet';
  assert not exists(select 1 from public.referral_resolve_financial_attribution('devnet',wc));
  assert exists(select 1 from public.referral_resolve_financial_attribution('mainnet-beta',wc));
  begin
    perform public.referral_attribution_command('prepare_eligibility',jsonb_build_object('did',c,'wallet',wc,'cluster','devnet'));
    raise exception 'stale ready eligibility accepted';
  exception when raise_exception then
    if sqlerrm <> 'closed or stale financial eligibility' then raise; end if;
  end;
  begin
    perform public.referral_attribution_command('open_eligibility',jsonb_build_object('did',c,'id',eligibility,'finalized_slot','999','genesis','changed-pin'));
    raise exception 'stale eligibility boundary rewritten';
  exception when raise_exception then
    if sqlerrm <> 'closed or stale financial eligibility' then raise; end if;
  end;
  begin
    perform public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      'c2-stale-genesis',0,'platform',wa,wc,'test-market','user-creator',true,100,212,started+interval '2 seconds');
    raise exception 'stale genesis commission accepted';
  exception when insufficient_privilege then null; end;
  update public.referral_attribution_clusters set expected_genesis=null where cluster='devnet';
  assert not exists(select 1 from public.referral_resolve_financial_attribution('devnet',wc));
  begin
    perform public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      'c2-missing-genesis',0,'platform',wa,wc,'test-market','user-creator',true,100,212,started+interval '2 seconds');
    raise exception 'unconfigured genesis commission accepted';
  exception when insufficient_privilege then null; end;
  assert commission_id = public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'c2-valid',0,'platform',wa,wc,'test-market','user-creator',true,100,211,started+interval '1 second');
  assert (select genesis='test-devnet' and eligible_after_slot=210 and eligible_at=started from public.referral_wallet_eligibility where id=eligibility);
  assert (select commission_lamports=30 from public.referral_commissions where id=commission_id);
  update public.referral_attribution_clusters set expected_genesis='test-devnet' where cluster='devnet';
  select * into source_row from public.referral_commissions where id=commission_id;
  source_row.id:=gen_random_uuid(); source_row.trade_signature:='c2-direct-forgery'; source_row.referrer_wallet:=wb;
  begin
    insert into public.referral_commissions select (source_row).*;
    raise exception 'direct table bypass accepted';
  exception when insufficient_privilege then null; end;
  begin
    update public.referral_commissions set referrer_wallet=wb where id=commission_id;
    raise exception 'commission attribution mutation accepted';
  exception when raise_exception then
    if sqlerrm <> 'commission source and attribution are immutable' then raise; end if;
  end;
  begin
    update public.referral_financial_relationships set referrer_did=b where referred_did=c;
    raise exception 'relationship mutation accepted';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.referral_attribution_audit where did=c;
    raise exception 'audit delete accepted';
  exception when insufficient_privilege then null; end;

  perform public.referral_attribution_command('revoke_wallet',jsonb_build_object('did',c,'wallet',wc));
  assert not exists(select 1 from public.referral_resolve_financial_attribution('devnet',wc));
  assert exists(select 1 from public.referral_commissions where id=commission_id and commission_lamports=30);
  -- A valid source replay remains idempotent after revocation; new accrual cannot occur.
  assert commission_id = public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'c2-valid',0,'platform',wa,wc,'test-market','user-creator',true,100,211,started+interval '1 second');
  begin
    perform public.referral_insert_verified_commission('devnet','A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      'c2-revoked',0,'platform',wa,wc,'test-market','user-creator',true,100,212,started+interval '2 seconds');
    raise exception 'revoked wallet commission accepted';
  exception when insufficient_privilege then null; end;
  perform public.referral_attribution_command('flag_review',jsonb_build_object('did',c,'reason','test-only suspicious ownership pattern'));
  assert exists(select 1 from public.referral_financial_review_flags where did=c);
  begin
    perform public.referral_attribution_command('enroll',jsonb_build_object('did',c,'wallet',wc,'code',repeat('c',32),'environment','test'));
    raise exception 'login silently undid wallet revocation';
  exception when raise_exception then
    if sqlerrm <> 'wallet revoked; fresh ownership challenge required' then raise; end if;
  end;
  claim := gen_random_uuid();
  perform public.referral_attribution_command('challenge',jsonb_build_object('did',c,'wallet',wc,'id',claim,
    'nonce',repeat('6',64),'domain','https://funmarket.app','environment','test'));
  perform public.referral_attribution_command('prove_wallet',jsonb_build_object('did',c,'id',claim,'signature',repeat('2',88)));
  assert (select count(*)=2 from public.referral_wallet_proofs where wallet=wc);
  out_value := public.referral_attribution_command('prepare_eligibility',jsonb_build_object('did',c,'wallet',wc,'cluster','devnet'));
  assert out_value->>'state' = 'pending';
  assert (out_value->>'id')::uuid <> eligibility;
  assert not exists(select 1 from public.referral_resolve_financial_attribution('devnet',wc));
end;
$test$;

-- Exercise actual role restrictions (not only privilege introspection).
set local role service_role;
do $roles$
begin
  begin
    perform public.referral_attribution_command('enroll','{}');
    raise exception 'service role attestation bypass';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.referral_commissions default values;
    raise exception 'service role direct insert bypass';
  exception when insufficient_privilege then null; end;
end;
$roles$;
reset role;
-- Even accidental SELECT grants cannot bypass default-deny RLS.
grant select on public.referral_financial_relationships to anon, authenticated;
set local role anon;
do $rls$
begin
  assert (select count(*)=0 from public.referral_financial_relationships), 'anonymous RLS bypass';
end;
$rls$;
reset role;
set local role authenticated;
do $rls$
begin
  assert (select count(*)=0 from public.referral_financial_relationships), 'authenticated RLS bypass';
end;
$rls$;
reset role;
set local role referral_attribution_verifier;
select public.referral_attribution_command('enroll',jsonb_build_object('did','did:privy:c2-verifier-capability',
  'wallet',repeat('E',32),'code',repeat('e',32),'environment','test'));
reset role;

rollback;
select 'PASS: Phase C.2 identity, invite, ownership, eligibility, RPC/direct-write guards, revocation and isolation' as result;
