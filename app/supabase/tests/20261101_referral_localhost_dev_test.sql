-- Isolated integration test, manual DEV only after approval. No activation.
begin;
set local search_path=pg_catalog;
do $test$
declare v jsonb; env_in text;
begin
  if exists(select 1 from public.referral_financial_settings where commissions_enabled)
    then raise exception 'disabled commissions required'; end if;
  -- Local fixtures only, all removed by the final ROLLBACK.
  update public.referral_attribution_clusters set expected_genesis='localhost-test-genesis'
    where cluster='devnet' and (expected_genesis is null or expected_genesis='');
  select environment into env_in from public.referral_financial_origins where origin='http://localhost:3000';
  if env_in is null then
    env_in:='localhost-test';
    insert into public.referral_financial_origins(environment,origin) values(env_in,'http://localhost:3000');
  end if;
  begin
    insert into public.referral_financial_origins(environment,origin) values('localhost-bad','http://localhost:3001');
    raise exception 'bad port accepted';
  exception when check_violation then null; end;
  begin
    insert into public.referral_financial_origins(environment,origin) values('localhost-bad','http://127.0.0.1:3000');
    raise exception 'IP exception accepted';
  exception when check_violation then null; end;
  -- Do not attempt any activation, even temporarily. Assert the blocking trigger
  -- exists and its function is inaccessible to all untrusted roles instead.
  if not exists(select 1 from pg_trigger where tgrelid='public.referral_financial_settings'::regclass
    and tgname='referral_localhost_activation_guard' and tgenabled='O') then raise exception 'activation guard missing'; end if;
  if has_function_privilege('referral_attribution_verifier','public.referral_localhost_activation_guard()','EXECUTE')
    or has_function_privilege('anon','public.referral_localhost_origin_guard()','EXECUTE')
    or has_table_privilege('referral_attribution_verifier','public.referral_financial_origins','SELECT')
    then raise exception 'unexpected direct privileges'; end if;
  v:=public.referral_attribution_command('enroll',jsonb_build_object('did','did:privy:localhost-test',
    'wallet',repeat('L',32),'code',repeat('e',32),'environment',env_in,'origin','http://localhost:3000'));
  v:=public.referral_attribution_command('challenge',jsonb_build_object('did','did:privy:localhost-test',
    'wallet',repeat('M',32),'id','00000000-0000-4000-8000-000000000077','nonce',repeat('a',64),
    'environment',env_in,'origin','http://localhost:3000','domain','http://localhost:3000'));
  if v->>'domain' is distinct from 'http://localhost:3000' then raise exception 'local challenge mismatch'; end if;
  v:=public.referral_attribution_command('summary',jsonb_build_object('did','did:privy:localhost-test',
    'environment',env_in,'origin','http://localhost:3000','cluster','devnet'));
  if v->>'commissionsEnabled' is distinct from 'false' or v->>'pendingLamports' <> '0'
    then raise exception 'unexpected financial activation or amounts'; end if;
end
$test$;
rollback;
