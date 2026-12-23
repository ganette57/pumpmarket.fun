-- Referral Phase B indexer foundation — isolated Supabase DEV integration test.
-- Prerequisite: 20261017_referral_indexer_foundation.sql.
-- Every mutation is rolled back. Never run this test against production.

begin;

set local plpgsql.check_asserts = on;

do $test_schema_security$
declare
  table_name text;
  function_oid regprocedure;
begin
  foreach table_name in array array[
    'referral_verified_attributions',
    'referral_indexer_transactions',
    'referral_indexer_checkpoints'
  ] loop
    assert (select relrowsecurity from pg_catalog.pg_class where oid = ('public.' || table_name)::regclass),
      format('RLS must be enabled on %s', table_name);
    assert (select count(*) = 0 from pg_catalog.pg_policies where schemaname = 'public' and tablename = table_name),
      format('%s must not expose rows through an RLS policy', table_name);
    assert not has_table_privilege('anon', 'public.' || table_name, 'SELECT'),
      format('anon must not read %s', table_name);
    assert not has_table_privilege('anon', 'public.' || table_name, 'INSERT'),
      format('anon must not insert %s', table_name);
    assert not has_table_privilege('authenticated', 'public.' || table_name, 'SELECT'),
      format('authenticated must not read %s', table_name);
    assert not has_table_privilege('authenticated', 'public.' || table_name, 'UPDATE'),
      format('authenticated must not update %s', table_name);
    assert not has_table_privilege('authenticated', 'public.' || table_name, 'DELETE'),
      format('authenticated must not delete %s', table_name);
    assert not has_table_privilege('authenticated', 'public.' || table_name, 'TRUNCATE'),
      format('authenticated must not truncate %s', table_name);
  end loop;

  assert has_table_privilege('service_role', 'public.referral_verified_attributions', 'SELECT');
  assert not has_table_privilege('service_role', 'public.referral_verified_attributions', 'INSERT');
  assert not has_table_privilege('service_role', 'public.referral_verified_attributions', 'UPDATE');
  assert not has_table_privilege('service_role', 'public.referral_verified_attributions', 'DELETE');
  assert not has_table_privilege('service_role', 'public.referral_verified_attributions', 'TRUNCATE');

  assert has_table_privilege('service_role', 'public.referral_indexer_transactions', 'SELECT');
  assert not has_table_privilege('service_role', 'public.referral_indexer_transactions', 'INSERT');
  assert not has_table_privilege('service_role', 'public.referral_indexer_transactions', 'UPDATE');
  assert has_column_privilege('service_role', 'public.referral_indexer_transactions', 'cluster', 'INSERT');
  assert has_column_privilege('service_role', 'public.referral_indexer_transactions', 'signature', 'INSERT');
  assert has_column_privilege('service_role', 'public.referral_indexer_transactions', 'slot', 'INSERT,UPDATE');
  assert has_column_privilege('service_role', 'public.referral_indexer_transactions', 'status', 'INSERT,UPDATE');
  assert has_column_privilege('service_role', 'public.referral_indexer_transactions', 'next_retry_at', 'UPDATE');
  assert has_column_privilege('service_role', 'public.referral_indexer_transactions', 'last_error', 'UPDATE');
  assert has_column_privilege('service_role', 'public.referral_indexer_transactions', 'processed_at', 'UPDATE');
  assert not has_column_privilege('service_role', 'public.referral_indexer_transactions', 'attempt_count', 'UPDATE');
  assert not has_column_privilege('service_role', 'public.referral_indexer_transactions', 'lease_expires_at', 'UPDATE');
  assert not has_table_privilege('service_role', 'public.referral_indexer_transactions', 'DELETE');
  assert not has_table_privilege('service_role', 'public.referral_indexer_transactions', 'TRUNCATE');
  assert not has_table_privilege('service_role', 'public.referral_indexer_transactions', 'TRIGGER');

  assert has_table_privilege('service_role', 'public.referral_indexer_checkpoints', 'SELECT');
  assert not has_table_privilege('service_role', 'public.referral_indexer_checkpoints', 'INSERT');
  assert not has_table_privilege('service_role', 'public.referral_indexer_checkpoints', 'UPDATE');
  assert not has_table_privilege('service_role', 'public.referral_indexer_checkpoints', 'DELETE');

  foreach function_oid in array array[
    'public.referral_claim_indexer_transactions(text,integer)'::regprocedure,
    'public.referral_advance_indexer_checkpoint(text,text,bigint,text)'::regprocedure
  ] loop
    assert (select prosecdef from pg_catalog.pg_proc where oid = function_oid),
      format('%s must be SECURITY DEFINER', function_oid);
    assert (select proconfig @> array['search_path=pg_catalog'] from pg_catalog.pg_proc where oid = function_oid),
      format('%s must pin its search_path', function_oid);
    assert has_function_privilege('service_role', function_oid, 'EXECUTE'),
      format('service_role must execute %s', function_oid);
    assert not has_function_privilege('anon', function_oid, 'EXECUTE'),
      format('anon must not execute %s', function_oid);
    assert not has_function_privilege('authenticated', function_oid, 'EXECUTE'),
      format('authenticated must not execute %s', function_oid);
  end loop;
end;
$test_schema_security$;

do $test_queue_and_checkpoint$
declare
  claimed public.referral_indexer_transactions;
  rejected boolean := false;
begin
  assert (select count(*) = 2 from public.referral_indexer_checkpoints),
    'both configured cluster checkpoints must exist';

  insert into public.referral_verified_attributions (
    referred_wallet, referrer_wallet, verified_at, verified_slot, proof_type, proof_signature
  ) values (
    'test-referred', 'test-referrer', '2026-10-17T00:00:00Z', 1, 'test-proof', 'test-proof-signature'
  );

  insert into public.referral_indexer_transactions (cluster, signature, slot)
  values ('devnet', 'phase-b-signature-10', 10);

  begin
    insert into public.referral_indexer_transactions (cluster, signature, slot)
    values ('devnet', 'phase-b-signature-10', 10);
  exception when unique_violation then rejected := true;
  end;
  assert rejected, 'duplicate cluster/signature queue events must be rejected';

  select * into strict claimed
  from public.referral_claim_indexer_transactions('devnet', 1);
  assert claimed.signature = 'phase-b-signature-10';
  assert claimed.status = 'processing' and claimed.attempt_count = 1;
  assert claimed.lease_expires_at > now(), 'claimed work must receive a lease';

  update public.referral_indexer_transactions
  set lease_expires_at = now() - interval '1 second'
  where cluster = 'devnet' and signature = 'phase-b-signature-10';
  select * into strict claimed
  from public.referral_claim_indexer_transactions('devnet', 1);
  assert claimed.attempt_count = 2, 'expired processing work must be reclaimable after restart';

  update public.referral_indexer_transactions
  set status = 'processed', processed_at = now()
  where cluster = 'devnet' and signature = 'phase-b-signature-10';

  assert not public.referral_advance_indexer_checkpoint(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ', 10, 'missing-signature'
  ), 'checkpoint source must be an exact terminal queue event';
  assert public.referral_advance_indexer_checkpoint(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ', 10, 'phase-b-signature-10'
  ), 'checkpoint must advance to an exact processed event';

  insert into public.referral_indexer_transactions (
    cluster, signature, slot, status, next_retry_at, last_error
  ) values (
    'devnet', 'phase-b-signature-20', 20, 'retry', now() + interval '1 hour', 'temporary RPC failure'
  );
  assert not public.referral_advance_indexer_checkpoint(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ', 20, 'phase-b-signature-20'
  ), 'checkpoint must not pass retryable work';
  assert not exists (
    select 1 from public.referral_claim_indexer_transactions('devnet', 1)
  ), 'retry work must wait until next_retry_at';

  update public.referral_indexer_transactions
  set status = 'ignored', processed_at = now(), next_retry_at = null
  where cluster = 'devnet' and signature = 'phase-b-signature-20';
  assert public.referral_advance_indexer_checkpoint(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ', 20, 'phase-b-signature-20'
  ), 'explicitly ignored work may advance the checkpoint';

  rejected := false;
  begin
    perform public.referral_claim_indexer_transactions('devnet', null);
  exception when others then rejected := position('between 1 and 100' in sqlerrm) > 0;
  end;
  assert rejected, 'NULL must not bypass the bounded claim limit';

  assert (select finalized_slot = 20 and finalized_signature = 'phase-b-signature-20'
          from public.referral_indexer_checkpoints where cluster = 'devnet');
  assert (select not commissions_enabled and activation_at is null and activation_slot is null
          from public.referral_financial_settings where cluster = 'devnet'),
    'Phase B must not activate Phase A commissions';
end;
$test_queue_and_checkpoint$;

rollback;

select 'PASS: referral Phase B schema isolation, RLS, grants, verified-attribution gate, queue leases, retries and atomic checkpoints' as result;
