-- Freeze the exact commission ID set; concurrent new accrual belongs to a later snapshot.
begin;
do $patch$
declare definition text; needle text; replacement text;
begin
  select pg_get_functiondef('public.referral_prepare_weekly_payout_batch(text,timestamptz,timestamptz,date,text)'::regprocedure) into strict definition;
  needle:='  batch_id_out uuid;';
  if position(needle in definition)=0 or position('candidate_ids' in definition)>0 then raise exception 'unexpected reservation baseline'; end if;
  definition:=replace(definition,needle,needle||E'\n  candidate_ids uuid[];');
  needle:='  insert into public.referral_payout_batches (';
  replacement:=E'  select coalesce(array_agg(locked.id),array[]::uuid[]) into candidate_ids\n'
    ||E'  from (select id from public.referral_commissions where cluster=cluster_in\n'
    ||E'    and status=''available'' and payout_id is null and trade_finalized_at<period_end_in order by id for update) locked;\n\n';
  if position(needle in definition)=0 then raise exception 'unexpected batch insertion baseline'; end if;
  definition:=replace(definition,needle,replacement||needle);
  needle:='where cluster = cluster_in and status = ''available'' and payout_id is null';
  if position(needle in definition)=0 then raise exception 'unexpected reservation sum baseline'; end if;
  definition:=replace(definition,needle,needle||' and id = any(candidate_ids)');
  needle:='    and commission.cluster = cluster_in';
  if position(needle in definition)=0 then raise exception 'unexpected reservation update baseline'; end if;
  definition:=replace(definition,needle,needle||E'\n    and commission.id = any(candidate_ids)');
  execute definition;
end $patch$;
commit;
