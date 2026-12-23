-- =====================================================================
-- Referral financial foundation — isolated transactional tests
-- =====================================================================
-- Prerequisite: 20261015_referral_financial_foundation.sql.
-- This script changes only new referral financial objects and rolls back.
-- Run in the Supabase DEVELOPMENT SQL Editor or against a disposable/local
-- PostgreSQL database. Never run this test script against production.
-- =====================================================================

begin;

set local plpgsql.check_asserts = on;

do $test_arithmetic_and_defaults$
declare
  disabled_rejected boolean := false;
begin
  assert (select not commissions_enabled from public.referral_financial_settings where cluster = 'devnet'),
    'commission activation must default to disabled';
  assert (select activation_at is null and activation_slot is null from public.referral_financial_settings where cluster = 'devnet'),
    'activation point must not be inferred by the migration';
  assert (select minimum_payout_lamports = 10000000 from public.referral_financial_settings where cluster = 'devnet'),
    'minimum payout must default to 0.01 SOL in lamports';
  assert public.referral_calculate_commission_lamports(0, 3000) = 0;
  assert public.referral_calculate_commission_lamports(1, 3000) = 0;
  assert public.referral_calculate_commission_lamports(3, 3000) = 0;
  assert public.referral_calculate_commission_lamports(4, 3000) = 1;
  assert public.referral_calculate_commission_lamports(10000000, 3000) = 3000000;
  assert public.referral_calculate_commission_lamports(20000000, 3000) = 6000000;
  assert public.referral_calculate_commission_lamports(9223372036854775807, 3000) = 2767011611056432742;

  begin
    perform public.referral_insert_verified_commission(
      'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      'disabled-signature', 0, 'platform', 'referrer', 'trader', 'market',
      'creator', true, 10000000, 100, '2026-10-10T00:00:00Z'
    );
  exception when others then
    disabled_rejected := position('disabled' in sqlerrm) > 0;
  end;
  assert disabled_rejected, 'disabled commission insertion must be rejected';
end;
$test_arithmetic_and_defaults$;

update public.referral_financial_settings
set commissions_enabled = true,
    activation_at = '2026-01-01T00:00:00Z',
    activation_slot = 100
where cluster = 'devnet';

do $test_ingestion_and_constraints$
declare
  platform_id uuid;
  replay_id uuid;
  creator_id uuid;
  rejected boolean;
begin
  platform_id := public.referral_insert_verified_commission(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'platform-a', 0, 'platform', 'referrer-a', 'trader-a', 'market-user',
    'user-creator', true, 10000000, 101, '2026-10-10T00:00:00Z'
  );
  replay_id := public.referral_insert_verified_commission(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'platform-a', 0, 'platform', 'referrer-a', 'trader-a', 'market-user',
    'user-creator', true, 10000000, 101, '2026-10-10T00:00:00Z'
  );
  assert platform_id = replay_id, 'exact event replay must return the existing commission';
  assert (select status = 'available' and commission_lamports = 3000000
          from public.referral_commissions where id = platform_id),
    'verified platform commission must be exact and available';

  rejected := false;
  begin
    perform public.referral_insert_verified_commission(
      'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      'platform-a', 0, 'platform', 'referrer-a', 'trader-a', 'market-user',
      'user-creator', true, 10000001, 101, '2026-10-10T00:00:00Z'
    );
  exception when others then rejected := position('conflicting replay' in sqlerrm) > 0;
  end;
  assert rejected, 'same source key with different accounting data must be rejected';

  creator_id := public.referral_insert_verified_commission(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'creator-a', 1, 'official_creator', 'referrer-a', 'trader-a', 'market-official',
    '2FuGyidfE3N1tAf6vWFFystFcEVRp4WydHTmFr71pA9Y', false,
    20000000, 102, '2026-10-10T00:01:00Z'
  );
  assert (select status = 'pending' and commission_lamports = 6000000
          from public.referral_commissions where id = creator_id),
    'official creator commission must remain pending before fee receipt';

  perform public.referral_insert_verified_commission(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'creator-cancel', 0, 'official_creator', 'referrer-a', 'trader-a', 'market-cancelled',
    '2FuGyidfE3N1tAf6vWFFystFcEVRp4WydHTmFr71pA9Y', true,
    10000000, 103, '2026-10-10T00:02:00Z'
  );
  perform public.referral_insert_verified_commission(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'platform-b', 0, 'platform', 'referrer-b', 'trader-b', 'market-user-b',
    'user-creator-b', false, 40000000, 104, '2026-10-10T00:03:00Z'
  );
  perform public.referral_insert_verified_commission(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'tiny-c', 0, 'platform', 'referrer-c', 'trader-c', 'market-tiny',
    'user-creator-c', true, 1, 105, '2026-10-10T00:04:00Z'
  );

  rejected := false;
  begin
    insert into public.referral_commissions (
      cluster, program_id, trade_signature, event_index, fee_source,
      referrer_wallet, referred_wallet, market_address, market_creator,
      is_official, is_buy, eligible_fee_lamports, commission_bps,
      commission_lamports, status, trade_slot, trade_finalized_at, settled_at
    ) values (
      'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ', 'invalid-source', 0, 'creator',
      'r', 't', 'm', 'c', false, true, 1, 3000, 0,
      'available', 106, '2026-10-10T00:05:00Z', '2026-10-10T00:05:00Z'
    );
  exception when check_violation then rejected := true;
  end;
  assert rejected, 'invalid fee source must be rejected';

  rejected := false;
  begin
    insert into public.referral_commissions (
      cluster, program_id, trade_signature, event_index, fee_source,
      referrer_wallet, referred_wallet, market_address, market_creator,
      is_official, is_buy, eligible_fee_lamports, commission_bps,
      commission_lamports, status, trade_slot, trade_finalized_at, settled_at
    ) values (
      'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ', 'invalid-status', 0, 'platform',
      'r', 't', 'm', 'c', false, true, 1, 3000, 0,
      'ready', 107, '2026-10-10T00:06:00Z', '2026-10-10T00:06:00Z'
    );
  exception when check_violation then rejected := true;
  end;
  assert rejected, 'invalid commission status must be rejected';

  rejected := false;
  begin
    insert into public.referral_commissions (
      cluster, program_id, trade_signature, event_index, fee_source,
      referrer_wallet, referred_wallet, market_address, market_creator,
      is_official, is_buy, eligible_fee_lamports, commission_bps,
      commission_lamports, status, trade_slot, trade_finalized_at, settled_at
    ) values (
      'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ', 'negative-fee', 0, 'platform',
      'r', 't', 'm', 'c', false, true, -1, 3000, 0,
      'available', 108, '2026-10-10T00:07:00Z', '2026-10-10T00:07:00Z'
    );
  exception when check_violation then rejected := true;
  end;
  assert rejected, 'negative fee amount must be rejected';

  rejected := false;
  begin
    perform public.referral_transition_commission(platform_id, 'available', 'paid');
  exception when others then rejected := position('invalid referral commission transition' in sqlerrm) > 0;
  end;
  assert rejected, 'invalid commission status transition must be rejected';
end;
$test_ingestion_and_constraints$;

do $test_creator_settlement$
declare
  rejected boolean := false;
begin
  begin
    perform public.referral_settle_official_creator_commissions(
      'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
      'market-official', 'too-small-creator-claim', 19999999, '2026-10-11T00:00:00Z'
    );
  exception when others then
    rejected := position('exceed the verified creator fee receipt' in sqlerrm) > 0;
  end;
  assert rejected, 'receipt below attributed creator fees must not release commissions';

  assert public.referral_settle_official_creator_commissions(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ',
    'market-official', 'creator-claim-signature', 25000000, '2026-10-11T00:00:00Z'
  ) = 1, 'matching finalized creator receipt must release pending commission';
  assert (select status = 'available' and settlement_signature = 'creator-claim-signature'
          from public.referral_commissions where trade_signature = 'creator-a'),
    'creator settlement evidence must be retained';

  assert public.referral_cancel_official_creator_commissions(
    'devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ', 'market-cancelled'
  ) = 1, 'cancelled market must cancel its pending creator component';
  assert (select status = 'cancelled' from public.referral_commissions
          where trade_signature = 'creator-cancel'),
    'cancelled creator commission must never be payable';
end;
$test_creator_settlement$;

do $test_weekly_batch_and_payout$
declare
  batch_id_value uuid;
  payout_id_value uuid;
  rejected boolean;
begin
  batch_id_value := public.referral_prepare_weekly_payout_batch(
    'devnet', '2026-10-05T00:00:00Z', '2026-10-12T00:00:00Z',
    '2026-10-12', 'test-admin'
  );
  assert (select payout_count = 1 and total_lamports = 12000000
          and minimum_payout_lamports = 10000000
          from public.referral_payout_batches where id = batch_id_value),
    'batch must include only referrers meeting the snapshotted minimum';
  assert (select status = 'available' and payout_id is null
          from public.referral_commissions where trade_signature = 'platform-a'),
    'below-minimum balance must carry forward';
  assert (select status = 'available' and payout_id is null
          from public.referral_commissions where trade_signature = 'creator-a'),
    'combined below-minimum balance must carry forward';
  assert (select status = 'reserved' and payout_id is not null
          from public.referral_commissions where trade_signature = 'platform-b'),
    'eligible above-minimum commission must be reserved atomically';

  rejected := false;
  begin
    perform public.referral_prepare_weekly_payout_batch(
      'devnet', '2026-10-05T00:00:00Z', '2026-10-12T00:00:00Z',
      '2026-10-12', 'test-admin'
    );
  exception when unique_violation then rejected := true;
  end;
  assert rejected, 'same cluster and payout period must not be prepared twice';

  select id into strict payout_id_value
  from public.referral_payouts where batch_id = batch_id_value and referrer_wallet = 'referrer-b';

  rejected := false;
  begin
    insert into public.referral_payouts (batch_id, referrer_wallet, amount_lamports)
    values (batch_id_value, 'referrer-b', 1);
  exception when unique_violation then rejected := true;
  end;
  assert rejected, 'a referrer must have at most one payout per batch';

  perform public.referral_approve_payout_batch(batch_id_value, 'test-admin');
  rejected := false;
  begin
    update public.referral_payouts set amount_lamports = amount_lamports + 1
    where id = payout_id_value;
  exception when others then rejected := position('immutable' in sqlerrm) > 0;
  end;
  assert rejected, 'approved payout amount must be immutable';

  perform public.referral_transition_payout(
    payout_id_value, 'approved', 'processing', 'test-executor',
    'payout-signature', 'payout-blockhash', 500, null, null, null
  );
  perform public.referral_transition_payout(
    payout_id_value, 'processing', 'confirmed', 'test-reconciler',
    'payout-signature', 'payout-blockhash', 500, 450, '2026-10-12T01:00:00Z', null
  );
  assert (select status = 'paid' from public.referral_commissions
          where trade_signature = 'platform-b'),
    'commission must become paid only after payout confirmation';
  assert (select status = 'completed' and completed_at is not null
          from public.referral_payout_batches where id = batch_id_value),
    'fully confirmed batch must complete';
end;
$test_weekly_batch_and_payout$;

do $test_payout_audit_immutability$
declare
  update_rejected boolean := false;
  delete_rejected boolean := false;
  truncate_rejected boolean := false;
begin
  assert exists (select 1 from public.referral_payout_audit),
    'payout flow must create audit rows before immutability checks';

  begin
    update public.referral_payout_audit
    set action = action
    where id = (select id from public.referral_payout_audit limit 1);
  exception when insufficient_privilege then update_rejected := true;
  end;
  assert update_rejected, 'payout audit UPDATE must be rejected by the append-only trigger';

  begin
    delete from public.referral_payout_audit
    where id = (select id from public.referral_payout_audit limit 1);
  exception when insufficient_privilege then delete_rejected := true;
  end;
  assert delete_rejected, 'payout audit DELETE must be rejected by the append-only trigger';

  begin
    truncate table public.referral_payout_audit;
  exception when insufficient_privilege then truncate_rejected := true;
  end;
  assert truncate_rejected, 'payout audit TRUNCATE must be rejected by the append-only trigger';
end;
$test_payout_audit_immutability$;

do $test_rls_and_permissions$
declare
  table_name text;
begin
  foreach table_name in array array[
    'referral_financial_settings',
    'referral_commissions',
    'referral_payout_batches',
    'referral_payouts',
    'referral_payout_audit'
  ] loop
    assert (select relrowsecurity from pg_catalog.pg_class
            where oid = ('public.' || table_name)::regclass),
      format('RLS must be enabled on %s', table_name);
    assert (select count(*) = 0 from pg_catalog.pg_policies
            where schemaname = 'public' and tablename = table_name),
      format('no public RLS policy should expose %s', table_name);
    assert not has_table_privilege('anon', 'public.' || table_name, 'SELECT'),
      format('anon must not read %s', table_name);
    assert not has_table_privilege('authenticated', 'public.' || table_name, 'INSERT,UPDATE,DELETE'),
      format('authenticated must not mutate %s', table_name);
    if table_name = 'referral_payout_audit' then
      assert has_table_privilege('service_role', 'public.' || table_name, 'SELECT,INSERT'),
        'service role must append and read payout audit rows';
      assert not has_table_privilege('service_role', 'public.' || table_name, 'UPDATE'),
        'service role must not update payout audit rows';
      assert not has_table_privilege('service_role', 'public.' || table_name, 'DELETE'),
        'service role must not delete payout audit rows';
      assert not has_table_privilege('service_role', 'public.' || table_name, 'TRUNCATE'),
        'service role must not truncate payout audit rows';
      assert not has_table_privilege('service_role', 'public.' || table_name, 'TRIGGER'),
        'service role must not disable or replace payout audit triggers';
    else
      assert has_table_privilege('service_role', 'public.' || table_name, 'SELECT,INSERT,UPDATE,DELETE'),
        format('service role must manage %s', table_name);
    end if;
  end loop;

  assert not has_function_privilege(
    'anon',
    'public.referral_insert_verified_commission(text,text,text,integer,text,text,text,text,text,boolean,bigint,bigint,timestamp with time zone)',
    'EXECUTE'
  ), 'anon must not execute commission insertion';
  assert not has_function_privilege(
    'authenticated',
    'public.referral_prepare_weekly_payout_batch(text,timestamp with time zone,timestamp with time zone,date,text)',
    'EXECUTE'
  ), 'authenticated must not prepare payout batches';
  assert has_function_privilege(
    'service_role',
    'public.referral_prepare_weekly_payout_batch(text,timestamp with time zone,timestamp with time zone,date,text)',
    'EXECUTE'
  ), 'service role must be able to prepare payout batches';
end;
$test_rls_and_permissions$;

rollback;

select 'PASS: referral financial schema, exact arithmetic, idempotency, settlement, payout reservation, confirmation, append-only audit, RLS and grants' as result;
