-- One indexed read on idle clients. Transactional revisions prevent lost updates.
begin;
create table if not exists public.rasp_revisions (
  resource text primary key, revision bigint not null default 1
);
alter table public.rasp_revisions enable row level security;
revoke all on public.rasp_revisions from public, anon, authenticated;
create or replace function public._rasp_touch_revision() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.rasp_revisions set revision=revision+1 where resource=tg_table_name;
  return null;
end $$;
revoke all on function public._rasp_touch_revision() from public, anon, authenticated;
do $$
declare t text;
begin
  foreach t in array array['homework','overrides','session_lessons','news','app_meta',
    'students','group_codes','group_staff','curators','device_bans','teacher_accounts','teacher_permissions'] loop
    if to_regclass('public.'||t) is null then continue; end if;
    insert into public.rasp_revisions(resource) values(t) on conflict do nothing;
    execute format('drop trigger if exists rasp_revision on public.%I',t);
    execute format('create trigger rasp_revision after insert or update or delete or truncate on public.%I
      for each statement execute function public._rasp_touch_revision()',t);
  end loop;
end $$;
create or replace function public.rasp_sync_probe(p_token text default null, p_teacher boolean default false)
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  with auth as (select case
    when p_token is null then null
    when p_teacher then exists(select 1 from public.teacher_sessions where token_hash=public._teacher_token_hash(p_token) and expires_at>now())
    else exists(select 1 from public.sessions where token=p_token and expires_at>now())
    end as valid)
  select jsonb_build_object('valid',valid,'data',
    (select jsonb_object_agg(resource,revision::text) from public.rasp_revisions
     where resource in ('homework','overrides','session_lessons','news','app_meta')),
    'access',case when valid then (select sum(revision)::text from public.rasp_revisions
      where resource not in ('homework','overrides','session_lessons','news','app_meta')) end)
  from auth;
$$;
revoke all on function public.rasp_sync_probe(text,boolean) from public;
grant execute on function public.rasp_sync_probe(text,boolean) to anon,authenticated;
commit;