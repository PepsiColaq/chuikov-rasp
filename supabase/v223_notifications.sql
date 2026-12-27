-- Apply after v222. Worker credentials must never be embedded in the site.
begin;
create table if not exists public.campus_devices(
 id bigint generated always as identity primary key,
 endpoint text unique not null, keys jsonb not null, owner_hash text not null,
 group_id text not null references public.groups(id) on delete cascade,
 topics text[] not null, changed_at timestamptz not null default now()
);
create unique index if not exists campus_device_owner on public.campus_devices(owner_hash);
create table if not exists public.campus_last_notice(
 singleton boolean primary key default true check(singleton), sent_at timestamptz not null
);
alter table public.campus_last_notice enable row level security;
revoke all on public.campus_last_notice from public,anon,authenticated;
create index if not exists campus_device_group on public.campus_devices(group_id);
create table if not exists public.campus_outbox(
 id bigint generated always as identity primary key,
 device_id bigint not null references public.campus_devices(id) on delete cascade,
 tag text not null, payload jsonb not null, send_after timestamptz not null default now(),
 attempts int not null default 0, created_at timestamptz not null default now(), unique(device_id,tag)
);
create index if not exists campus_pending on public.campus_outbox(send_after);
alter table public.campus_devices enable row level security;
alter table public.campus_outbox enable row level security;
revoke all on public.campus_devices,public.campus_outbox from public,anon,authenticated;

create or replace function public.rasp_push_preferences(p_owner text,p_subscription jsonb,p_group text,p_topics text[])
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare
 ep text:=p_subscription->>'endpoint';
 h text:=encode(sha256(convert_to(p_owner,'UTF8')),'hex');
 device bigint;
begin
 if p_owner is null or p_owner !~ '^[a-f0-9]{64}$' then raise exception 'Нет идентификатора устройства'; end if;
 -- An unsubscribe is also possible after a browser permission reset.
 perform pg_advisory_xact_lock(hashtextextended(h,0));
 if coalesce(cardinality(p_topics),0)=0 then
   delete from public.campus_devices where owner_hash=h;
   return false;
 end if;
 if not (p_topics <@ array['overrides','schedule','important']) or cardinality(p_topics)>3
    or not exists(select 1 from public.groups where id=p_group and active)
    or ep is null or length(ep)>1800
    or ep !~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)/[a-zA-Z0-9_?=&./:%+-]+$'
    or coalesce(p_subscription#>>'{keys,p256dh}','') !~ '^[a-zA-Z0-9_-]{87}={0,2}$'
    or coalesce(p_subscription#>>'{keys,auth}','') !~ '^[a-zA-Z0-9_-]{22}={0,2}$'
    or pg_column_size(p_subscription)>4096 or (p_subscription->'keys') - 'p256dh' - 'auth' <> '{}'::jsonb then raise exception 'Проверьте подписку и группу'; end if;
 delete from public.campus_devices where owner_hash=h and endpoint<>ep;
 insert into public.campus_devices(endpoint,keys,owner_hash,group_id,topics)
 values(ep,p_subscription->'keys',h,p_group,p_topics)
 on conflict(endpoint) do update set keys=excluded.keys,group_id=excluded.group_id,topics=excluded.topics,changed_at=now()
 where campus_devices.owner_hash=h returning id into device;
 if device is null then raise exception 'Подписка уже используется'; end if;
 delete from public.campus_outbox where device_id=device;
 return true;
end $$;

create or replace function public.rasp_push_announce(p_token text,p_title text,p_body text,p_groups text[])
returns int language plpgsql security definer set search_path=pg_catalog as $$
declare n int; batch text:='important-'||gen_random_uuid()::text;
begin
 if not exists(select 1 from public.sessions where token=p_token and role='admin' and expires_at>now())
 then raise exception 'Нужен администратор'; end if;
 if coalesce(length(trim(p_title)),0) not between 1 and 64 or coalesce(length(trim(p_body)),0) not between 1 and 180
    or cardinality(p_groups)=0 or exists(select 1 from unnest(p_groups) g(id) where not exists(
      select 1 from public.groups x where x.id=g.id and x.active)) then raise exception 'Проверьте текст и группы'; end if;
 perform pg_advisory_xact_lock(222223);
 if exists(select 1 from public.campus_last_notice where sent_at>now()-interval '30 seconds')
 then raise exception 'Подождите 30 секунд перед следующей отправкой'; end if;
 insert into public.campus_outbox(device_id,tag,payload)
 select id,batch,jsonb_build_object('title',trim(p_title),'body',trim(p_body),'topic','important')
 from public.campus_devices where 'important'=any(topics) and (p_groups is null or group_id=any(p_groups));
 get diagnostics n=row_count;
 if n>0 then
    insert into public.campus_last_notice(sent_at) values(now()) on conflict(singleton) do update set sent_at=now();
 end if;
 return n;
end $$;

-- Schedule writes only create private drafts. The delivery worker cannot read them.
create table if not exists public.campus_drafts (
 id uuid primary key default gen_random_uuid(), group_id text not null references public.groups(id) on delete cascade,
 topic text not null check(topic in ('overrides','schedule')), title text not null, body text not null,
 changed_at timestamptz not null default now(), unique(group_id,topic)
);
alter table public.campus_drafts enable row level security;
revoke all on public.campus_drafts from public,anon,authenticated;

create or replace function public.rasp_push_review(p_token text,p_id uuid default null,p_action text default 'list')
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare draft public.campus_drafts%rowtype; n int:=0;
begin
 if not exists(select 1 from public.sessions where token=p_token and role='admin' and expires_at>now())
 then raise exception 'Нужен администратор'; end if;
 if p_action='list' then
   return coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'title',d.title,'body',d.body,
     'group',g.name,'changed',d.changed_at,'topic',d.topic) order by d.changed_at desc)
     from public.campus_drafts d join public.groups g on g.id=d.group_id and g.active
     where d.changed_at>now()-interval '24 hours'),'[]'::jsonb);
 end if;
 if p_action is null or p_action not in ('approve','reject') then raise exception 'Выберите действие'; end if;
 delete from public.campus_drafts where id=p_id and changed_at>now()-interval '24 hours' returning * into draft;
 if not found then raise exception 'Черновик изменился или уже обработан. Обновите список.'; end if;
 if p_action='approve' then
   insert into public.campus_outbox(device_id,tag,payload)
   select d.id,draft.topic||'-'||draft.id::text,jsonb_build_object('title',draft.title,'body',draft.body,
     'topic',draft.topic,'group',draft.group_id) from public.campus_devices d
     join public.groups g on g.id=d.group_id and g.active
     where d.group_id=draft.group_id and draft.topic=any(d.topics);
   get diagnostics n=row_count;
 end if;
 return jsonb_build_object('queued',n);
end $$;
revoke all on function public.rasp_push_review(text,uuid,text) from public;
grant execute on function public.rasp_push_review(text,uuid,text) to anon,authenticated;
create or replace function public._campus_changed() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare v_topic text:=case when tg_table_name='overrides' then 'overrides' else 'schedule' end;
 q text:=''; gid text; v_title text; day date:=(now() at time zone 'Europe/Moscow')::date;
begin
 if tg_op<>'DELETE' then q:='select group_id from new_rows where on_date >= $1'; end if;
 if tg_op='UPDATE' then q:=q||' union '; end if;
 if tg_op<>'INSERT' then q:=q||'select group_id from old_rows where on_date >= $1'; end if;
 for gid in execute 'select distinct group_id from ('||q||') x' using day loop
   v_title:=case when v_topic='overrides' then 'Изменения в парах' else 'Обновление сессии' end;
   insert into public.campus_drafts(group_id,topic,title,body)
   select g.id,v_topic,v_title||' · '||g.name,'Проверь ближайшие занятия в расписании.'
   from public.groups g where g.id=gid and g.active
   on conflict on constraint campus_drafts_group_id_topic_key do update
     set id=excluded.id,title=excluded.title,body=excluded.body,changed_at=now();
 end loop;
 return null;
end $$;
do $$ declare t text; op text; refs text;
begin
 foreach t in array array['overrides','session_lessons'] loop
   foreach op in array array['insert','delete','update'] loop
    refs:=case when op='insert' then 'new table as new_rows' when op='delete' then 'old table as old_rows'
              else 'old table as old_rows new table as new_rows' end;
    execute format('drop trigger if exists campus_%s on public.%I',op,t);
    execute format('create trigger campus_%s after %s on public.%I referencing %s for each statement execute function public._campus_changed()',op,op,t,refs);
   end loop;
 end loop;
end $$;

create or replace function public.campus_claim() returns setof jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
 delete from public.campus_outbox where created_at<now()-interval '6 hours' or (attempts>=5 and send_after<=now());
 return query with batch as (
   select id from public.campus_outbox where send_after<=now() order by send_after limit 50 for update skip locked
 ), claimed as (
   update public.campus_outbox o set attempts=attempts+1,send_after=now()+interval '120 seconds'*(attempts+1)
   from batch b where o.id=b.id returning o.*
 )
 select jsonb_build_object('id',c.id::text,'subscription',jsonb_build_object('endpoint',d.endpoint,'keys',d.keys),
    'payload',c.payload||jsonb_build_object('tag',case when c.tag like 'important-%' then c.tag else c.payload->>'topic'||'-'||d.group_id end))
 from claimed c join public.campus_devices d on d.id=c.device_id;
end $$;

create or replace function public.campus_finish(p_sent bigint[],p_gone bigint[]) returns void
language plpgsql security definer set search_path=pg_catalog as $$
begin
 delete from public.campus_devices where id in (select device_id from public.campus_outbox where id=any(p_gone));
 delete from public.campus_outbox where id=any(p_sent);
end $$;
revoke all on function public.campus_claim(),public.campus_finish(bigint[],bigint[]),public._campus_changed(),
 public.rasp_push_preferences(text,jsonb,text,text[]),public.rasp_push_announce(text,text,text,text[]) from public,anon,authenticated;
grant execute on function public.campus_claim(),public.campus_finish(bigint[],bigint[]) to service_role;
grant execute on function public.rasp_push_preferences(text,jsonb,text,text[]),public.rasp_push_announce(text,text,text,text[]) to anon,authenticated;
commit;