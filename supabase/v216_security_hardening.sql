-- Local security audit: revoke internal entry points; enforce committed login throttling; least-privilege table grants.
BEGIN;
ALTER TABLE public.login_attempts ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE OR REPLACE FUNCTION public._login_fail(p_bucket text, p_max integer DEFAULT 8, p_lock interval DEFAULT '00:15:00'::interval)
RETURNS void LANGUAGE plpgsql SET search_path TO pg_catalog, public AS $function$
declare
  v_max int := public._login_max(p_bucket, p_max);
  v_lock interval := public._login_lock_for(p_bucket, p_lock);
begin
  insert into public.login_attempts(bucket, fails, locked_until, updated_at)
    values (p_bucket, 1, null, now())
  on conflict (bucket) do update set
    fails = case
      when login_attempts.locked_until > now() then login_attempts.fails
      when login_attempts.updated_at < now() - interval '15 minutes' or login_attempts.locked_until is not null then 1
      when login_attempts.fails + 1 >= v_max then 0
      else login_attempts.fails + 1 end,
    locked_until = case
      when login_attempts.locked_until > now() then login_attempts.locked_until
      when login_attempts.updated_at >= now() - interval '15 minutes' and login_attempts.locked_until is null and login_attempts.fails + 1 >= v_max then now() + v_lock
      else null end,
    updated_at = now();
end;
$function$;

CREATE OR REPLACE FUNCTION public._rasp_login_buckets(p_hash text, p_visitor text)
RETURNS text[] LANGUAGE sql STABLE SET search_path TO pg_catalog, public AS $function$
  select array_remove(array[
    case when public._client_ip() not in ('unknown','') then 'ip:' || public._client_ip() end,
    'code:' || left(p_hash,20),
    case when length(coalesce(p_visitor,'')) >= 8 then 'device:' || left(p_visitor,64) end
  ], null::text);
$function$;

CREATE OR REPLACE FUNCTION public._rasp_login_check(p_hash text, p_visitor text)
RETURNS void LANGUAGE plpgsql SET search_path TO pg_catalog, public AS $function$
declare v_bucket text;
begin
  -- Same ordering for every login endpoint prevents parallel guesses bypassing counters.
  for v_bucket in select distinct b from unnest(public._rasp_login_buckets(p_hash,p_visitor)) b order by b loop
    perform pg_advisory_xact_lock(216, hashtext(v_bucket));
    if public._login_locked(v_bucket) then
      raise exception 'Слишком много попыток. Подождите несколько минут.';
    end if;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public._rasp_login_failure(p_hash text, p_visitor text)
RETURNS void LANGUAGE plpgsql SET search_path TO pg_catalog, public AS $function$
declare v_bucket text;
begin
  foreach v_bucket in array public._rasp_login_buckets(p_hash,p_visitor) loop
    perform public._login_fail(v_bucket,8,interval '15 minutes');
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public._rasp_login_success(p_hash text)
RETURNS void LANGUAGE sql SET search_path TO pg_catalog, public AS $function$
  select public._login_ok('code:' || left(p_hash,20));
$function$;

CREATE OR REPLACE FUNCTION public.rasp_login(p_code text, p_group_id text DEFAULT NULL::text, p_visitor_id text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_hash text;
  v_admin text;
  v_admin_name text;
  v_admin_row public.admin_codes%rowtype;
  v_group_id text;
  v_label text;
  v_role_title text;
  v_code_id text;
  v_all boolean;
  v_can_rooms boolean;
  v_can_compare boolean;
  v_can_session boolean;
  v_banned boolean;
  v_token text;
  v_ip text;
  v_ip_bucket text;
  v_code_bucket text;
  v_vid text;
  v_dev_ban boolean;
  v_student_id text;
  v_student_role text;
begin
  if p_code is null or length(trim(p_code)) < 8 then
    raise exception 'Код слишком короткий';
  end if;

  v_vid := left(regexp_replace(trim(coalesce(p_visitor_id, '')), '[^a-zA-Z0-9_-]', '', 'g'), 64);
  v_ip := public._client_ip();
  v_hash := public.hash_access_code(p_code);
  v_ip_bucket := 'ip:' || v_ip;
  v_code_bucket := 'code:' || left(v_hash, 20);

  select exists(
    select 1 from device_bans where visitor_id = v_vid and active and length(v_vid) >= 8
  ) into v_dev_ban;
  if coalesce(v_dev_ban, false) then
    perform public._write_audit('login_device_ban', p_group_id, 'visitor=' || left(v_vid, 16), 'anon');
    raise exception 'Доступ с этого устройства закрыт.';
  end if;

  perform public._rasp_login_check(v_hash, v_vid);

  -- Shared personal access needs a unique matching person server-side.
  if (select count(*) from students where code_hash = v_hash and active) > 1
     or (exists (select 1 from students where code_hash = v_hash and active) and (
       v_hash = (select admin_code_hash from app_meta where id = 'main')
       or exists (select 1 from admin_codes where code_hash = v_hash and active)
       or exists (select 1 from group_codes where code_hash = v_hash and active)
       or exists (select 1 from curators where code_hash = v_hash and active)
     )) then
    return json_build_object('needWho', true);
  end if;

  select admin_code_hash into v_admin from app_meta where id = 'main';
  select coalesce(nullif(trim(admin_display_name), ''), 'Админ') into v_admin_name
    from app_meta where id = 'main';

  -- (A) главный админ-код
  if v_admin is not null and v_hash = v_admin then
    perform public._rasp_login_success(v_hash);
    v_token := encode(gen_random_bytes(24), 'hex');
    insert into sessions(token, role, group_id, expires_at, label, code_id, code_hash)
      values (v_token, 'admin', null, now() + interval '100 years', v_admin_name, null, null);
    perform public._write_audit('login_admin', null, 'ok', 'admin');
    return json_build_object(
      'role', 'admin',
      'groupId', null,
      'allGroups', true,
      'canFreeRooms', true,
      'canCompareGroups', true,
      'canCompareSession', true,
      'token', v_token,
      'label', v_admin_name,
      'roleTitle', 'Админ',
      'codeId', null,
      'avatarUrl', coalesce(
        (select nullif(trim(admin_avatar_url), '') from app_meta where id = 'main'),
        ''
      )
    );
  end if;

  -- (B) дополнительный админ
  select * into v_admin_row from public.admin_codes
  where code_hash = v_hash and active limit 1;
  if v_admin_row.id is not null then
    perform public._rasp_login_success(v_hash);
    v_token := encode(gen_random_bytes(24), 'hex');
    insert into sessions(token, role, group_id, expires_at, label, code_id, code_hash)
      values (v_token, 'admin', null, now() + interval '100 years',
              coalesce(nullif(trim(v_admin_row.label), ''), 'Админ'), v_admin_row.id, v_hash);
    perform public._write_audit('login_admin_extra', null, left(v_admin_row.label, 64), 'admin');
    return json_build_object(
      'role', 'admin',
      'groupId', null,
      'allGroups', true,
      'canFreeRooms', true,
      'canCompareGroups', true,
      'canCompareSession', true,
      'token', v_token,
      'label', coalesce(nullif(trim(v_admin_row.label), ''), 'Админ'),
      'roleTitle', 'Админ',
      'codeId', v_admin_row.id
    );
  end if;

  -- (C) код старосты группы (сначала «все группы»: у него group_id = null)
  select gc.id, gc.group_id, gc.label, coalesce(gc.role_title, ''), true,
         coalesce(gc.can_free_rooms, false), coalesce(gc.can_compare_groups, false),
         coalesce(gc.can_compare_session, false), coalesce(gc.banned, false)
    into v_code_id, v_group_id, v_label, v_role_title, v_all, v_can_rooms, v_can_compare, v_can_session, v_banned
  from group_codes gc
  where gc.code_hash = v_hash
    and gc.active
    and coalesce(gc.all_groups, false)
  limit 1;

  if v_code_id is null then
    select gc.id, gc.group_id, gc.label, coalesce(gc.role_title, ''), false,
           coalesce(gc.can_free_rooms, false), coalesce(gc.can_compare_groups, false),
           coalesce(gc.can_compare_session, false), coalesce(gc.banned, false)
      into v_code_id, v_group_id, v_label, v_role_title, v_all, v_can_rooms, v_can_compare, v_can_session, v_banned
    from group_codes gc
    join groups g on g.id = gc.group_id
    where gc.code_hash = v_hash
      and gc.active
      and coalesce(gc.all_groups, false) = false
      and g.active
      and (p_group_id is null or gc.group_id = p_group_id)
    limit 1;
  end if;

  if v_code_id is not null then
    if coalesce(v_banned, false) then
      if length(v_vid) >= 8 then
        insert into device_bans(visitor_id, code_id, label, created_at, active)
          values (v_vid, v_code_id, left(trim(coalesce(v_label, '')), 64), now(), true)
        on conflict (visitor_id) do update
          set active = true, code_id = excluded.code_id, label = excluded.label, created_at = now();
      end if;
      perform public._write_audit(
        'login_code_banned',
        case when v_all then null else v_group_id end,
        left(coalesce(v_label, ''), 64),
        'anon'
      );
      return json_build_object('error', 'Этот код заблокирован', 'noFallback', true);
    end if;

    perform public._rasp_login_success(v_hash);
    v_token := encode(gen_random_bytes(24), 'hex');
    insert into sessions(token, role, group_id, expires_at, label, code_id, code_hash)
      values (v_token, 'starosta',
              case when v_all then null else v_group_id end,
              now() + interval '100 years',
              left(coalesce(v_label, ''), 64), v_code_id, v_hash);
    perform public._touch_code_visitor(v_code_id, v_vid);
    perform public._write_audit(
      'login_starosta',
      case when v_all then null else v_group_id end,
      case when v_all then 'all · ' || left(coalesce(v_label, ''), 56) else left(coalesce(v_label, ''), 64) end,
      'starosta'
    );
    return json_build_object(
      'role', 'starosta',
      'groupId', case when v_all then null else v_group_id end,
      'allGroups', coalesce(v_all, false),
      'canFreeRooms', coalesce(v_can_rooms, false),
      'canCompareGroups', coalesce(v_can_compare, false),
      'canCompareSession', coalesce(v_can_session, false),
      'token', v_token,
      'label', left(coalesce(v_label, ''), 64),
      'roleTitle', left(coalesce(v_role_title, ''), 32),
      'codeId', v_code_id,
      'avatarUrl', coalesce(
        (select nullif(trim(avatar_url), '') from group_codes where id = v_code_id),
        ''
      )
    );
  end if;

  -- (D) код студента с повышенной ролью
  select st.id, st.group_id, st.full_name, st.role
    into v_student_id, v_group_id, v_label, v_student_role
  from students st
  where st.code_hash = v_hash and st.active and st.role in ('starosta', 'teacher')
  limit 1;

  if v_student_id is not null then
    perform public._rasp_login_success(v_hash);
    v_token := encode(gen_random_bytes(24), 'hex');
    insert into sessions(token, role, group_id, expires_at, label, code_id, code_hash)
      values (v_token, 'starosta', v_group_id, now() + interval '100 years',
              left(v_label, 64), v_student_id, v_hash);
    perform public._write_audit('login_student_starosta', v_group_id, left(v_label, 64), 'starosta');
    return json_build_object(
      'role', 'starosta',
      'groupId', v_group_id,
      'allGroups', false,
      'canFreeRooms', false,
      'canCompareGroups', false,
      'canCompareSession', false,
      'token', v_token,
      'label', left(v_label, 64),
      'roleTitle', case when v_student_role = 'teacher' then 'Преподаватель' else 'Староста' end,
      'codeId', v_student_id,
      'avatarUrl', ''
    );
  end if;

  -- A legitimate student/curator code will be handled by its own endpoint.
  if exists (select 1 from students where code_hash = v_hash and active)
     or exists (select 1 from curators where code_hash = v_hash and active) then
    return json_build_object('error', 'Неверный код');
  end if;
  perform public._rasp_login_failure(v_hash, v_vid);
  -- Return normally so the database commits the failed-attempt counter.
  return json_build_object('error', 'Неверный код', 'noFallback', true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_student_login(p_code text, p_visitor_id text DEFAULT NULL::text, p_who text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_hash text;
  v_id text;
  v_group text;
  v_name text;
  v_token text;
  v_vid text;
  v_ban boolean;
  v_who text;
  v_count int;
  v_role text;
begin
  if p_code is null or length(trim(p_code)) < 8 then
    raise exception 'Код слишком короткий';
  end if;
  v_vid := left(regexp_replace(trim(coalesce(p_visitor_id, '')), '[^a-zA-Z0-9_-]', '', 'g'), 64);
  select exists(
    select 1 from device_bans where visitor_id = v_vid and active and length(v_vid) >= 8
  ) into v_ban;
  if coalesce(v_ban, false) then
    raise exception 'Доступ с этого устройства закрыт.';
  end if;
  v_hash := public.hash_access_code(trim(p_code));
  perform public._rasp_login_check(v_hash, v_vid);
  v_who := lower(replace(trim(coalesce(p_who, '')), 'ё', 'е'));
  select count(*) into v_count from students where code_hash = v_hash and active;
  if v_count = 0 then
    perform public._rasp_login_failure(v_hash, v_vid);
    return json_build_object('error', 'Неверный код');
  end if;
  if (v_count > 1 or v_hash = (select admin_code_hash from app_meta where id='main')
    or exists (select 1 from admin_codes where code_hash=v_hash and active)
    or exists (select 1 from group_codes where code_hash=v_hash and active)
    or exists (select 1 from curators where code_hash=v_hash and active)) and v_who = '' then
    return json_build_object('needWho', true);
  end if;
  if (select count(*) from students where code_hash=v_hash and active and
      (v_who='' or lower(replace(surname, 'ё', 'е'))=v_who or lower(replace(full_name, 'ё', 'е'))=v_who)) > 1 then
    return json_build_object('needWho', true, 'error', 'Укажи полное имя или попроси отдельный код.');
  end if;
  select id, group_id, full_name, coalesce(role, 'student')
    into v_id, v_group, v_name, v_role
  from students
  where code_hash = v_hash and active
    and (
      v_who = ''
      or lower(replace(surname, 'ё', 'е')) = v_who
      or lower(replace(full_name, 'ё', 'е')) = v_who
    )
  limit 1;
  if v_id is null then
    perform public._rasp_login_failure(v_hash, v_vid);
    return json_build_object('error', 'Неверный код');
  end if;

  perform public._rasp_login_success(v_hash);
  v_token := encode(gen_random_bytes(24), 'hex');
  if v_role in ('starosta', 'teacher') then
    insert into sessions(token, role, group_id, expires_at, label, code_id, code_hash)
      values (v_token, 'starosta', v_group, now() + interval '100 years',
              left(v_name, 64), v_id, v_hash);
    perform public._write_audit('login_student_starosta', v_group, left(v_name, 64), 'starosta', v_vid);
    return json_build_object(
      'role', 'starosta',
      'groupId', v_group,
      'studentId', v_id,
      'allGroups', false,
      'canFreeRooms', false,
      'token', v_token,
      'label', left(v_name, 64),
      'roleTitle', case when v_role = 'teacher' then 'Преподаватель' else 'Староста' end,
      'codeId', v_id
    );
  end if;

  insert into sessions(token, role, group_id, expires_at, label, code_id, code_hash)
    values (v_token, 'student', v_group, now() + interval '100 years', left(v_name, 64), v_id, v_hash);
  perform public._write_audit('login_student', v_group, left(v_name, 64), 'student', v_vid);
  return json_build_object(
    'role', 'student',
    'groupId', v_group,
    'studentId', v_id,
    'allGroups', false,
    'canFreeRooms', false,
    'token', v_token,
    'label', v_name,
    'roleTitle', 'Студент',
    'codeId', v_id
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_curator_login(p_code text, p_visitor_id text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_hash text;
  v_row curators%rowtype;
  v_token text;
  v_vid text;
  v_ban boolean;
  v_ids text[];
begin
  if p_code is null or length(trim(p_code)) < 8 then
    raise exception 'Код слишком короткий';
  end if;

  v_vid := left(regexp_replace(trim(coalesce(p_visitor_id, '')), '[^a-zA-Z0-9_-]', '', 'g'), 64);
  select exists(
    select 1 from device_bans where visitor_id = v_vid and active and length(v_vid) >= 8
  ) into v_ban;
  if coalesce(v_ban, false) then raise exception 'Доступ с этого устройства закрыт.'; end if;

  v_hash := public.hash_access_code(trim(p_code));
  perform public._rasp_login_check(v_hash, v_vid);

  select * into v_row from curators where code_hash = v_hash and active;
  if v_row.id is null then
    if not exists (select 1 from students where code_hash=v_hash and active) then
      perform public._rasp_login_failure(v_hash, v_vid);
    end if;
    return json_build_object('error', 'Неверный код');
  end if;
  if exists (select 1 from students where code_hash=v_hash and active) then
    return json_build_object('needWho', true);
  end if;
  perform public._rasp_login_success(v_hash);

  v_ids := v_row.group_ids;
  if v_ids is null and v_row.group_id is not null then
    v_ids := array[v_row.group_id];
  end if;

  v_token := encode(gen_random_bytes(24), 'hex');
  insert into sessions(token, role, group_id, code_id, label, expires_at)
  values (
    v_token,
    'curator',
    coalesce(v_ids[1], v_row.group_id),
    v_row.id,
    v_row.label,
    now() + interval '30 days'
  );

  insert into audit_log(action, group_id, detail, by_role)
  values ('login', coalesce(v_ids[1], v_row.group_id), 'curator', 'curator');

  return json_build_object(
    'role', 'curator',
    'groupId', coalesce(v_ids[1], v_row.group_id),
    'groupIds', coalesce(v_ids, '{}'::text[]),
    'allGroups', v_ids is null,
    'token', v_token,
    'label', v_row.label,
    'codeId', v_row.id,
    'avatarUrl', coalesce(nullif(trim(v_row.avatar_url), ''), '')
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_code_shared(p_code text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_hash text;
  v_students int;
  v_staff boolean;
begin
  if p_code is null or length(trim(p_code)) < 8 then
    return json_build_object('shared', false);
  end if;
  v_hash := public.hash_access_code(trim(p_code));
  select count(*) into v_students from students where code_hash = v_hash and active;
  v_staff := v_hash = (select admin_code_hash from app_meta where id = 'main')
    or exists (select 1 from group_codes where code_hash = v_hash and active)
    or exists (select 1 from admin_codes where code_hash = v_hash and active)
    or exists (select 1 from curators where code_hash = v_hash and active);
  return json_build_object('shared', v_students > 1 or (v_students >= 1 and v_staff));
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_auto_cleanup()
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public, extensions AS $function$
declare v_last timestamptz;
begin
  if not pg_try_advisory_xact_lock(216, hashtext('rasp-auto-cleanup')) then
    return json_build_object('ok', true, 'skipped', true, 'reason', 'busy');
  end if;
  select last_cleanup_at into v_last from public.app_meta where id = 'main';
  if v_last is not null and v_last > now() - interval '20 hours' then
    return json_build_object('ok', true, 'skipped', true, 'reason', 'recent', 'lastCleanupAt', v_last);
  end if;
  return public._rasp_run_cleanup(8);
end;
$function$;

REVOKE EXECUTE ON FUNCTION public._actor_tag(public.sessions) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._admin_name() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._audit_actor_for(bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._audit_capture() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._audit_fill_txid() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._client_ip() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._curator_for(text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._fix_mojibake(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._hw_mark_ticket_used() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._hw_storage_refs_from_row(public.homework) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._journal_editor(text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._login_fail(text, integer, interval) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._login_lock_for(text, interval) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._login_locked(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._login_max(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._login_ok(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._rasp_is_avatar_url(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._rasp_is_hw_storage_url(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._rasp_require_admin(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._rasp_run_cleanup(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._require_news_write(text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._require_write(text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._session_avatar(public.sessions) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._session_display_label(public.sessions) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._session_role_title(public.sessions) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._touch_code_visitor(text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._write_audit(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._rasp_login_buckets(text,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._rasp_login_check(text,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._rasp_login_failure(text,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._rasp_login_success(text) FROM PUBLIC, anon, authenticated;
ALTER FUNCTION public._actor_tag(public.sessions) SET search_path TO pg_catalog, public, extensions;
ALTER FUNCTION public._client_ip() SET search_path TO pg_catalog, public, extensions;
ALTER FUNCTION public._fix_mojibake(text) SET search_path TO pg_catalog, public, extensions;
ALTER FUNCTION public._hw_storage_refs_from_row(public.homework) SET search_path TO pg_catalog, public, extensions;
ALTER FUNCTION public._login_fail(text, integer, interval) SET search_path TO pg_catalog, public, extensions;
ALTER FUNCTION public._login_lock_for(text, interval) SET search_path TO pg_catalog, public, extensions;
ALTER FUNCTION public._login_locked(text) SET search_path TO pg_catalog, public, extensions;
ALTER FUNCTION public._login_max(text, integer) SET search_path TO pg_catalog, public, extensions;
ALTER FUNCTION public._login_ok(text) SET search_path TO pg_catalog, public, extensions;
ALTER FUNCTION public._rasp_is_avatar_url(text) SET search_path TO pg_catalog, public, extensions;
ALTER FUNCTION public._rasp_is_hw_storage_url(text) SET search_path TO pg_catalog, public, extensions;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.admin_codes, public.app_meta, public.audit_log, public.audit_undo, public.code_visitors, public.curators, public.device_bans, public.formation_days, public.formation_marks, public.group_codes, public.group_staff, public.groups, public.homework, public.hw_upload_tickets, public.journal_grades, public.journal_marks, public.lessons, public.login_attempts, public.news, public.overrides, public.programs, public.session_lessons, public.sessions, public.site_visits, public.students, public.support_tickets, public.tg_bot_state, public.tg_chat_state FROM PUBLIC, anon, authenticated;
REVOKE SELECT ON TABLE public.admin_codes, public.audit_log, public.audit_undo, public.code_visitors, public.curators, public.device_bans, public.formation_days, public.formation_marks, public.group_codes, public.group_staff, public.hw_upload_tickets, public.journal_grades, public.journal_marks, public.login_attempts, public.news, public.programs, public.sessions, public.site_visits, public.students, public.support_tickets, public.tg_bot_state, public.tg_chat_state FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.app_meta FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, semester_label) ON TABLE public.app_meta TO anon, authenticated;
DROP POLICY IF EXISTS public_app_info_read ON public.app_meta;
CREATE POLICY public_app_info_read ON public.app_meta FOR SELECT TO anon, authenticated USING (id = 'main');
ALTER VIEW public.public_app_info SET (security_invoker = true);
COMMIT;
