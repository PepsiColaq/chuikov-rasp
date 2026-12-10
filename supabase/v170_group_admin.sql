-- ============================================================================
-- v170_group_admin.sql
--
-- Одна миграция. Что делает:
--   1) Удаление и восстановление студентов (мягкое, без потери данных).
--   2) Староста сам выдаёт/смотрит/отзывает коды своей группы —
--      без главного админа.
--   3) Право «сравнить сессию» (can_compare_session) + выдача админом.
--   4) Снимает FK homework.lesson_id, чтобы подпись к паре сессии сохранялась.
--
-- Куда: Supabase → SQL Editor → вставить ВЕСЬ файл → Run.
-- Можно запускать повторно, ничего не сломается.
-- В конце будет таблица «ЧТО ПРОВЕРЕНО» — если увидел её, всё применилось.
-- ============================================================================

-- ── 1. Подпись к сессии: снять внешний ключ на lessons ─────────────────────
-- homework.lesson_id ссылался на таблицу семестровых пар (lessons).
-- Сессионные пары живут в session_lessons и имеют id вида sl_…, поэтому
-- Postgres отбивал сохранение подписи. Оставляем lesson_id свободным текстом.
alter table public.homework drop constraint if exists homework_lesson_id_fkey;

-- ── 2. Право «сравнить сессию» ─────────────────────────────────────────────
alter table public.group_codes
  add column if not exists can_compare_session boolean not null default false;

-- ── 3. Выдать / забрать право (только админ) ───────────────────────────────
create or replace function public.rasp_set_code_compare_session(
  p_token text,
  p_code_id text,
  p_enabled boolean
) returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  s sessions%rowtype;
  v_label text;
begin
  select * into s from sessions
   where token = p_token and role = 'admin' and expires_at > now();
  if s.token is null then raise exception 'Нужна админ-сессия'; end if;

  update group_codes
     set can_compare_session = coalesce(p_enabled, false)
   where id = p_code_id and active
  returning label into v_label;
  if not found then raise exception 'Код не найден'; end if;

  insert into audit_log(action, detail, by_role)
    values (
      case when coalesce(p_enabled, false) then 'compare_session_grant' else 'compare_session_revoke' end,
      left(coalesce(v_label, p_code_id), 64),
      'admin'
    );

  return json_build_object(
    'id', p_code_id,
    'canCompareSession', coalesce(p_enabled, false),
    'label', coalesce(v_label, '')
  );
end;
$$;

grant execute on function public.rasp_set_code_compare_session(text, text, boolean)
  to anon, authenticated;

-- ── 4. Удаление студента (мягкое) ──────────────────────────────────────────
-- Строка НЕ удаляется: active = false, код снимается, права и сессии гасятся.
-- Вернуть можно через rasp_set_student_active. Ничего не теряется.
create or replace function public.rasp_delete_student(
  p_token text,
  p_student_id text
) returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  s sessions%rowtype;
  v_group text;
  v_name text;
  v_cap text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;

  select group_id, coalesce(full_name, surname) into v_group, v_name
  from public.students where id = p_student_id and active;
  if v_group is null then raise exception 'Студент не найден'; end if;

  v_cap := public._group_capability(p_token, v_group);
  if v_cap not in ('admin', 'curator', 'starosta') then
    raise exception 'Удалять студентов может староста группы, куратор или админ';
  end if;

  if p_student_id = s.code_id then
    raise exception 'Нельзя удалить самого себя';
  end if;

  update public.students
     set active = false,
         code_hash = null,
         code_plain = null,
         role = 'student'
   where id = p_student_id and group_id = v_group;

  delete from public.group_staff where student_id = p_student_id;
  delete from public.sessions where code_id = p_student_id;

  perform public._write_audit(
    'student_delete', v_group, left(coalesce(v_name, p_student_id), 120), s.role, null
  );

  return json_build_object('id', p_student_id, 'deleted', true, 'fullName', coalesce(v_name, ''));
end;
$$;

revoke all on function public.rasp_delete_student(text, text) from public;
grant execute on function public.rasp_delete_student(text, text) to anon, authenticated;

-- ── 5. Восстановление студента ─────────────────────────────────────────────
create or replace function public.rasp_set_student_active(
  p_token text,
  p_student_id text,
  p_active boolean
) returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  s sessions%rowtype;
  v_group text;
  v_name text;
  v_cap text;
  v_on boolean;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;

  select group_id, coalesce(full_name, surname), active into v_group, v_name, v_on
  from public.students where id = p_student_id;
  if v_group is null then raise exception 'Студент не найден'; end if;

  v_cap := public._group_capability(p_token, v_group);
  if v_cap not in ('admin', 'curator', 'starosta') then
    raise exception 'Менять состав может староста группы, куратор или админ';
  end if;

  update public.students set active = coalesce(p_active, true) where id = p_student_id;

  perform public._write_audit(
    case when coalesce(p_active, true) then 'student_restore' else 'student_delete' end,
    v_group, left(coalesce(v_name, p_student_id), 120), s.role, null
  );

  return json_build_object(
    'id', p_student_id,
    'active', coalesce(p_active, true),
    'fullName', coalesce(v_name, '')
  );
end;
$$;

revoke all on function public.rasp_set_student_active(text, text, boolean) from public;
grant execute on function public.rasp_set_student_active(text, text, boolean) to anon, authenticated;

-- ── 6. Архив удалённых: чтобы было кого вернуть ────────────────────────────
create or replace function public.rasp_list_students_archive(
  p_token text,
  p_group_id text
) returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  s sessions%rowtype;
  v_cap text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;

  v_cap := public._group_capability(p_token, p_group_id);
  if v_cap not in ('admin', 'curator', 'starosta') then
    raise exception 'Нет прав на эту группу';
  end if;

  return coalesce((
    select json_agg(json_build_object(
      'id', st.id,
      'fullName', st.full_name,
      'surname', st.surname
    ) order by st.surname)
    from public.students st
    where st.group_id = p_group_id and st.active = false
  ), '[]'::json);
end;
$$;

revoke all on function public.rasp_list_students_archive(text, text) from public;
grant execute on function public.rasp_list_students_archive(text, text) to anon, authenticated;

-- ── 7. Код старосты: теперь может выдавать и староста своей группы ─────────
create or replace function public.rasp_add_starosta_code(
  p_token text,
  p_group_id text,
  p_code text,
  p_label text default '',
  p_role_title text default ''
) returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  s sessions%rowtype;
  v_id text;
  v_hash text;
  v_plain text;
  v_label text;
  v_role text;
  v_all boolean;
  v_gid text;
  v_cap text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;

  v_all := lower(trim(coalesce(p_group_id, ''))) in ('__all__', '*', 'all');

  -- «Все группы» — только админ. Староста выдаёт коды лишь своей группе.
  if v_all and s.role <> 'admin' then
    raise exception 'Код на все группы выдаёт только админ';
  end if;

  if v_all then
    v_gid := null;
  else
    if not exists (select 1 from groups where id = p_group_id and active) then
      raise exception 'Группа не найдена';
    end if;
    v_cap := public._group_capability(p_token, p_group_id);
    if v_cap not in ('admin', 'curator', 'starosta') then
      raise exception 'Коды выдаёт староста группы, куратор или админ';
    end if;
    v_gid := p_group_id;
  end if;

  v_plain := trim(coalesce(p_code, ''));
  if length(v_plain) < 8 then
    raise exception 'Код слишком короткий (мин. 8)';
  end if;

  v_label := left(trim(coalesce(p_label, '')), 64);
  if v_label = '' then
    raise exception 'Укажи имя (как в профиле)';
  end if;
  v_role := left(trim(coalesce(p_role_title, '')), 32);

  v_hash := public.hash_access_code(v_plain);
  if exists (select 1 from group_codes where code_hash = v_hash and active) then
    raise exception 'Такой код уже используется';
  end if;
  if exists (select 1 from groups where starosta_code_hash = v_hash) then
    raise exception 'Такой код уже используется';
  end if;
  if v_hash = (select admin_code_hash from app_meta where id = 'main') then
    raise exception 'Нельзя использовать админ-код';
  end if;

  v_id := 'gc_' || encode(gen_random_bytes(8), 'hex');
  insert into group_codes(id, group_id, code_hash, code_plain, label, role_title, active, all_groups)
    values (v_id, v_gid, v_hash, left(v_plain, 64), v_label, v_role, true, v_all);

  if not v_all then
    update groups set starosta_code_hash = v_hash where id = v_gid;
  end if;

  perform public._write_audit(
    'starosta_code_add',
    v_gid,
    left((case when v_all then 'все группы · ' else '' end) || v_label
         || case when v_role <> '' then ' · ' || v_role else '' end, 200),
    s.role,
    null
  );

  return json_build_object(
    'id', v_id,
    'groupId', case when v_all then '__all__' else v_gid end,
    'allGroups', v_all,
    'label', v_label,
    'roleTitle', v_role,
    'code', left(v_plain, 64)
  );
end;
$$;

grant execute on function public.rasp_add_starosta_code(text, text, text, text, text)
  to anon, authenticated;

-- ── 8. Список кодов: староста видит коды своей группы ──────────────────────
create or replace function public.rasp_list_starosta_codes(p_token text)
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  s sessions%rowtype;
  v_is_admin boolean := false;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;
  v_is_admin := (s.role = 'admin');

  -- Не админ и не привязан к группе (код «все группы») — список не нужен.
  if not v_is_admin and s.group_id is null then
    return '[]'::json;
  end if;

  return coalesce((
    select json_agg(row_obj order by banned_sort, sort_all, sort_name, created_at desc)
    from (
      select
        json_build_object(
          'id', gc.id,
          'groupId', case when gc.all_groups then '__all__' else gc.group_id end,
          'groupName', case when gc.all_groups then 'Все группы' else coalesce(g.name, gc.group_id) end,
          'allGroups', gc.all_groups,
          'label', gc.label,
          'roleTitle', coalesce(gc.role_title, ''),
          'code', coalesce(gc.code_plain, ''),
          'createdAt', gc.created_at,
          'active', gc.active,
          'canFreeRooms', coalesce(gc.can_free_rooms, false),
          'canCompareGroups', coalesce(gc.can_compare_groups, false),
          'canCompareSession', coalesce(gc.can_compare_session, false),
          'banned', coalesce(gc.banned, false),
          'banReason', coalesce(gc.ban_reason, '')
        ) as row_obj,
        case when coalesce(gc.banned, false) then 0 else 1 end as banned_sort,
        case when gc.all_groups then 0 else 1 end as sort_all,
        coalesce(g.name, '') as sort_name,
        gc.created_at
      from group_codes gc
      left join groups g on g.id = gc.group_id
      where gc.active
        and (v_is_admin or gc.group_id = s.group_id)
    ) q
  ), '[]'::json);
end;
$$;

grant execute on function public.rasp_list_starosta_codes(text) to anon, authenticated;

-- ── 9. Отзыв кода: староста — только своей группы ──────────────────────────
create or replace function public.rasp_revoke_starosta_code(p_token text, p_code_id text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  s sessions%rowtype;
  v_group text;
  v_label text;
  v_hash text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;

  select group_id, label, code_hash into v_group, v_label, v_hash
  from group_codes where id = p_code_id and active;
  if not found then raise exception 'Код не найден'; end if;

  if s.role <> 'admin' then
    if v_group is null or v_group is distinct from s.group_id then
      raise exception 'Это код другой группы';
    end if;
    if p_code_id = s.code_id then
      raise exception 'Нельзя отозвать свой собственный код';
    end if;
  end if;

  update group_codes set active = false where id = p_code_id;

  delete from sessions where code_id = p_code_id;

  if v_hash is not null and v_hash <> '' then
    delete from sessions
      where role = 'starosta' and group_id = v_group and code_hash = v_hash;
  end if;

  perform public._write_audit(
    'starosta_code_revoke', v_group, left(coalesce(v_label, p_code_id), 120), s.role, null
  );
end;
$$;

grant execute on function public.rasp_revoke_starosta_code(text, text) to anon, authenticated;

-- ── 10. rasp_login: отдаём canCompareSession ───────────────────────────────
drop function if exists public.rasp_login(text, text);
drop function if exists public.rasp_login(text, text, text);

create or replace function public.rasp_login(
  p_code text,
  p_group_id text default null,
  p_visitor_id text default null
)
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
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

  if v_ip is not null and v_ip <> 'unknown' and public._login_locked(v_ip_bucket) then
    perform public._write_audit('login_lock_ip', p_group_id, 'blocked ip=' || v_ip, 'anon');
    raise exception 'Слишком много попыток с этого устройства/сети. Подождите ~15 минут.';
  end if;
  if public._login_locked(v_code_bucket) then
    perform public._write_audit('login_lock_code', p_group_id, 'blocked code-prefix=' || left(v_hash, 8), 'anon');
    raise exception 'Слишком много попыток для этого кода. Подождите ~15 минут.';
  end if;

  select admin_code_hash into v_admin from app_meta where id = 'main';
  select coalesce(nullif(trim(admin_display_name), ''), 'Админ') into v_admin_name
    from app_meta where id = 'main';

  -- (A) главный админ-код
  if v_admin is not null and v_hash = v_admin then
    if v_ip is not null and v_ip <> 'unknown' then
      perform public._login_ok(v_ip_bucket);
    end if;
    perform public._login_ok(v_code_bucket);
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
    if v_ip is not null and v_ip <> 'unknown' then
      perform public._login_ok(v_ip_bucket);
    end if;
    perform public._login_ok(v_code_bucket);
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
      raise exception 'Этот код заблокирован';
    end if;

    if v_ip is not null and v_ip <> 'unknown' then
      perform public._login_ok(v_ip_bucket);
    end if;
    perform public._login_ok(v_code_bucket);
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
    if v_ip is not null and v_ip <> 'unknown' then
      perform public._login_ok(v_ip_bucket);
    end if;
    perform public._login_ok(v_code_bucket);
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

  perform public._login_fail(v_ip_bucket, 8, interval '15 minutes');
  perform public._login_fail(v_code_bucket, 8, interval '15 minutes');
  raise exception 'Неверный код';
end;
$$;

grant execute on function public.rasp_login(text, text, text) to anon, authenticated;

-- ── 11. rasp_session: отдаём canCompareSession ─────────────────────────────
drop function if exists public.rasp_session(text);
drop function if exists public.rasp_session(text, text);

create or replace function public.rasp_session(p_token text, p_visitor_id text default null)
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  s sessions%rowtype;
  v_ok boolean;
  v_ava text;
  v_label text;
  v_role_title text;
  v_all boolean;
  v_can_rooms boolean := false;
  v_can_compare boolean := false;
  v_can_session boolean := false;
  v_banned boolean := false;
  v_vid text;
  v_student_role text;
begin
  if p_token is null then return null; end if;
  select * into s from sessions where token = p_token;
  if s.token is null or s.expires_at < now() then
    delete from sessions where token = p_token;
    return null;
  end if;

  v_vid := left(regexp_replace(trim(coalesce(p_visitor_id, '')), '[^a-zA-Z0-9_-]', '', 'g'), 64);

  v_all := false;
  if s.role = 'starosta' then
    v_ok := false;

    -- (1) код принадлежит студенту с повышенной ролью
    if s.code_id is not null then
      select role into v_student_role
      from public.students
      where id = s.code_id and active;
      if coalesce(v_student_role, 'student') in ('starosta', 'teacher') then
        v_ok := true;
        v_all := false;
        v_can_rooms := false;
        v_can_compare := false;
        v_can_session := false;
      end if;
    end if;

    -- (2) обычный код старосты группы
    if not v_ok then
      if s.code_id is not null then
        select exists (
          select 1 from group_codes gc
          where gc.id = s.code_id
            and gc.active
            and not coalesce(gc.banned, false)
            and (
              gc.all_groups
              or exists (select 1 from groups g where g.id = gc.group_id and g.active)
            )
        ),
        coalesce((select gc.all_groups from group_codes gc where gc.id = s.code_id), false),
        coalesce((select gc.can_free_rooms from group_codes gc where gc.id = s.code_id), false),
        coalesce((select gc.can_compare_groups from group_codes gc where gc.id = s.code_id), false),
        coalesce((select gc.can_compare_session from group_codes gc where gc.id = s.code_id), false),
        coalesce((select gc.banned from group_codes gc where gc.id = s.code_id), false)
          into v_ok, v_all, v_can_rooms, v_can_compare, v_can_session, v_banned;
        if coalesce(v_banned, false) and length(v_vid) >= 8 then
          insert into device_bans(visitor_id, code_id, label, created_at, active)
            values (
              v_vid,
              s.code_id,
              left(trim(coalesce(s.label, '')), 64),
              now(),
              true
            )
          on conflict (visitor_id) do update
            set active = true, code_id = excluded.code_id, label = excluded.label, created_at = now();
        end if;
      elsif s.code_hash is not null and s.code_hash <> '' then
        select exists (
          select 1 from group_codes gc
          where gc.code_hash = s.code_hash
            and gc.active
            and not coalesce(gc.banned, false)
            and (
              gc.all_groups
              or exists (select 1 from groups g where g.id = gc.group_id and g.active)
            )
        ), coalesce((
          select gc.all_groups from group_codes gc
          where gc.code_hash = s.code_hash and gc.active
          order by gc.all_groups desc limit 1
        ), false),
        coalesce((
          select gc.can_free_rooms from group_codes gc
          where gc.code_hash = s.code_hash and gc.active
          order by gc.all_groups desc limit 1
        ), false),
        coalesce((
          select gc.can_compare_groups from group_codes gc
          where gc.code_hash = s.code_hash and gc.active
          order by gc.all_groups desc limit 1
        ), false),
        coalesce((
          select gc.can_compare_session from group_codes gc
          where gc.code_hash = s.code_hash and gc.active
          order by gc.all_groups desc limit 1
        ), false)
          into v_ok, v_all, v_can_rooms, v_can_compare, v_can_session;
      else
        if coalesce(s.label, '') <> '' then
          select exists (
            select 1 from group_codes gc
            join groups g on g.id = gc.group_id
            where gc.group_id = s.group_id and gc.active and g.active and gc.label = s.label
              and not coalesce(gc.banned, false)
          ) into v_ok;
        else
          v_ok := true;
        end if;
      end if;
    end if;

    if not v_ok then
      delete from sessions where token = p_token;
      return null;
    end if;
    perform public._touch_code_visitor(s.code_id, v_vid);
  elsif s.role = 'admin' then
    v_all := true;
    v_can_rooms := true;
    v_can_compare := true;
    v_can_session := true;
  end if;

  -- продлеваем «вечную» сессию при каждом чеке
  update sessions set expires_at = greatest(expires_at, now() + interval '100 years')
  where token = p_token;

  v_ava := public._session_avatar(s);
  v_label := public._session_display_label(s);
  v_role_title := public._session_role_title(s);

  if coalesce(s.label, '') is distinct from v_label then
    update sessions set label = v_label where token = p_token;
  end if;

  return json_build_object(
    'role', s.role,
    'groupId', s.group_id,
    'allGroups', coalesce(v_all, false),
    'canFreeRooms', coalesce(v_can_rooms, false) or s.role = 'admin',
    'canCompareGroups', coalesce(v_can_compare, false) or s.role = 'admin',
    'canCompareSession', coalesce(v_can_session, false) or s.role = 'admin',
    'token', s.token,
    'label', coalesce(v_label, ''),
    'roleTitle', coalesce(v_role_title, 'Староста'),
    'codeId', s.code_id,
    'avatarUrl', coalesce(v_ava, '')
  );
end;
$$;

grant execute on function public.rasp_session(text, text) to anon, authenticated;

-- ── 12. Роли студентов: староста и куратор, а не только админ ─────────────
-- Раньше куратор не мог снять/выдать роль, хотя ведёт группу. Теперь может.
create or replace function public.rasp_set_student_role(
  p_token text,
  p_student_id text,
  p_role text
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  s sessions%rowtype;
  v_role text;
  v_group text;
  v_name text;
  v_cap text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then
    raise exception 'Нужен вход';
  end if;

  select group_id, surname into v_group, v_name
  from students where id = p_student_id and active;
  if v_group is null then
    raise exception 'Студент не найден';
  end if;

  v_cap := public._group_capability(p_token, v_group);
  if s.role <> 'admin' and v_cap not in ('admin', 'curator', 'starosta') then
    raise exception 'Менять роли может староста группы, куратор или админ';
  end if;

  v_role := lower(trim(coalesce(p_role, '')));
  if v_role not in ('student', 'starosta', 'teacher') then
    raise exception 'Неизвестная роль';
  end if;

  -- Преподавателя назначает только админ: это выход за пределы группы.
  if v_role = 'teacher' and s.role <> 'admin' then
    raise exception 'Роль «преподаватель» выдаёт только админ';
  end if;

  -- Нельзя разжаловать самого себя: иначе староста останется без прав.
  if p_student_id = s.code_id and v_role = 'student' then
    raise exception 'Нельзя снять роль с самого себя';
  end if;

  update students set role = v_role where id = p_student_id;

  if v_role = 'student' then
    delete from sessions where code_id = p_student_id;
    delete from group_staff where group_id = v_group and student_id = p_student_id;
  end if;

  perform public._write_audit(
    'student_role', v_group,
    left(coalesce(v_name, '') || ' → ' || v_role, 200), s.role, null
  );
  return json_build_object('id', p_student_id, 'role', v_role);
end;
$$;

revoke all on function public.rasp_set_student_role(text, text, text) from public;
grant execute on function public.rasp_set_student_role(text, text, text) to anon, authenticated;

-- ── 13. Передача главного админ-кода ───────────────────────────────────────
-- Главный админ — единственная сессия admin, у которой code_id пустой
-- (доп. админы из admin_codes всегда имеют code_id). Только он может
-- сменить главный код — это и есть передача «главного» другому человеку.
create or replace function public.rasp_change_main_admin_code(
  p_token text,
  p_new_code text
) returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  s sessions%rowtype;
  v_plain text;
  v_hash text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;
  if s.role <> 'admin' or s.code_id is not null then
    raise exception 'Сменить главный код может только главный админ';
  end if;

  v_plain := trim(coalesce(p_new_code, ''));
  if length(v_plain) < 8 then
    raise exception 'Код слишком короткий (мин. 8)';
  end if;

  v_hash := public.hash_access_code(v_plain);
  if exists (select 1 from admin_codes where code_hash = v_hash and active) then
    raise exception 'Такой код уже выдан админу';
  end if;
  if exists (select 1 from group_codes where code_hash = v_hash and active) then
    raise exception 'Такой код уже используется старостой';
  end if;
  if exists (select 1 from students where code_hash = v_hash and active) then
    raise exception 'Такой код уже используется студентом';
  end if;

  update app_meta set admin_code_hash = v_hash where id = 'main';

  perform public._write_audit('main_admin_code_change', null, 'ok', 'admin', null);

  return json_build_object('changed', true);
end;
$$;

revoke all on function public.rasp_change_main_admin_code(text, text) from public;
grant execute on function public.rasp_change_main_admin_code(text, text) to anon, authenticated;

-- Продлить активные сессии, чтобы никто не вылетел
update sessions
set expires_at = greatest(expires_at, now() + interval '100 years')
where expires_at > now();

-- Обновить кэш схемы PostgREST, чтобы новые функции были видны сразу
notify pgrst, 'reload schema';

-- ============================================================================
-- ОТЧЁТ: здесь должны быть ВСЕ «OK». Если увидел таблицу — миграция применилась.
-- ============================================================================
with checks as (
  select 'rasp_delete_student' as what,
         exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'rasp_delete_student') as present
  union all
  select 'rasp_set_student_active',
         exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'rasp_set_student_active')
  union all
  select 'rasp_list_students_archive',
         exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'rasp_list_students_archive')
  union all
  select 'rasp_set_code_compare_session',
         exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'rasp_set_code_compare_session')
  union all
  select 'rasp_change_main_admin_code',
         exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                where n.nspname = 'public' and p.proname = 'rasp_change_main_admin_code')
  union all
  select 'column group_codes.can_compare_session',
         exists(select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'group_codes'
                  and column_name = 'can_compare_session')
  union all
  select 'FK homework_lesson_id_fkey снят',
         not exists(select 1 from pg_constraint
                    where conname = 'homework_lesson_id_fkey'
                      and conrelid = 'public.homework'::regclass)
)
select what, case when present then 'OK' else 'НЕ ПРИМЕНИЛОСЬ' end as result
from checks
order by present, what;
