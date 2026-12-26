-- Scoped group permissions and diary history. Existing assignments are preserved.
BEGIN;
CREATE OR REPLACE FUNCTION public._group_capability(p_token text, p_group_id text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s sessions%rowtype;
  v_role text;
  v_kind text;
  v_group text;
  v_active boolean;
  v_all boolean;
  v_banned boolean;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then return null; end if;
  if s.role = 'admin' then return 'admin'; end if;
  if coalesce(public._curator_for(p_token, p_group_id), false) then return 'curator'; end if;

  -- Personal student roles and membership are live, not a stale login claim.
  if s.code_id is not null then
    select coalesce(role, 'student'), group_id, active into v_role, v_group, v_active
      from students where id = s.code_id;
    if found then
      if not coalesce(v_active,false) or v_group is distinct from p_group_id then return null; end if;
      if v_role in ('starosta', 'teacher') then return 'starosta'; end if;
      select kind into v_kind from group_staff
       where group_id = p_group_id and student_id = s.code_id
       order by case kind when 'deputy' then 0 when 'news' then 1 else 2 end limit 1;
      if v_kind in ('deputy','news','hw') then return v_kind; end if;
      return 'student';
    end if;

    -- Explicit active group/all-groups codes retain their original scope.
    select group_id, active, coalesce(all_groups,false), coalesce(banned,false)
      into v_group, v_active, v_all, v_banned
      from group_codes where id = s.code_id;
    if found then
      if not coalesce(v_active,false) or v_banned then return null; end if;
      if v_all or v_group = p_group_id then return 'starosta'; end if;
      return null;
    end if;
    -- A revoked, removed or unrecognized personal/group/curator code cannot fall back to a role claim.
    return null;
  end if;

  -- Retain the compatible legacy session path for old codes without code_id.
  if s.role in ('starosta','teacher') and s.group_id = p_group_id then return 'starosta'; end if;
  if s.role = 'student' and s.group_id = p_group_id then return 'student'; end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_session(p_token text, p_visitor_id text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
  v_curator_ids text[];
  v_curator_group text;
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
  elsif s.role = 'curator' then
    select c.group_ids, c.group_id into v_curator_ids, v_curator_group
      from curators c where c.id = s.code_id and c.active;
    if not found then
      delete from sessions where token = p_token;
      return null;
    end if;
    if v_curator_ids is null and v_curator_group is not null then
      v_curator_ids := array[v_curator_group];
    end if;
    v_all := v_curator_ids is null;
    if v_all then
      s.group_id := null;
    elsif s.group_id is null or not (s.group_id = any(v_curator_ids)) then
      s.group_id := v_curator_ids[1];
    end if;
    update sessions set group_id = s.group_id where token = p_token;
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
    'groupIds', case when s.role = 'curator' then coalesce(v_curator_ids, '{}'::text[]) else null end,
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
$function$;

CREATE OR REPLACE FUNCTION public.rasp_groupmates(p_token text, p_group_id text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s sessions%rowtype;
  v_group text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then
    raise exception 'Нужен вход';
  end if;

  v_group := nullif(trim(coalesce(p_group_id, '')), '');
  if v_group is null then
    v_group := s.group_id;
  end if;
  if v_group is null and s.code_id is not null then
    select group_id into v_group from students where id = s.code_id and active;
  end if;

  if v_group is null then
    return json_build_object(
      'groupId', null,
      'groupName', null,
      'me', null,
      'students', '[]'::json
    );
  end if;

  -- Чужое расписание можно открыть, контакты принадлежат своей группе.
  if public._group_capability(p_token, v_group) is null then
    raise exception 'Нет доступа к группе';
  end if;
  return json_build_object(
    'groupId', v_group,
    'groupName', (select name from groups where id = v_group),
    'me', case when s.code_id is null then null else (
      select json_build_object(
        'phone', coalesce(contact_phone, ''),
        'email', coalesce(contact_email, ''),
        'telegram', coalesce(contact_telegram, ''),
        'visible', coalesce(contact_visible, false)
      ) from students where id = s.code_id
    ) end,
    'students', coalesce((
      select json_agg(json_build_object(
        'id', st.id,
        'fullName', st.full_name,
        'surname', st.surname,
        'role', coalesce(st.role, 'student'),
        'isMe', st.id = s.code_id,
        'phone', case when st.id = s.code_id or st.contact_visible then coalesce(st.contact_phone, '') else '' end,
        'email', case when st.id = s.code_id or st.contact_visible then coalesce(st.contact_email, '') else '' end,
        'telegram', case when st.id = s.code_id or st.contact_visible then coalesce(st.contact_telegram, '') else '' end
      ) order by st.sort_order, st.surname)
      from students st
      where st.group_id = v_group and st.active
    ), '[]'::json)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_set_student_role(p_token text, p_student_id text, p_role text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if v_cap is null or v_cap not in ('admin', 'curator') then
    raise exception 'Основные роли меняет куратор или администратор';
  end if;

  v_role := lower(trim(coalesce(p_role, '')));
  if v_role not in ('student', 'starosta', 'teacher') then
    raise exception 'Неизвестная роль';
  end if;

  -- Преподавателя назначает только админ: это выход за пределы группы.
  if v_cap <> 'admin' and (v_role = 'teacher' or exists (
    select 1 from students where id = p_student_id and role = 'teacher'
  )) then
    raise exception 'Роль «преподаватель» выдаёт только админ';
  end if;

  -- Нельзя разжаловать самого себя: иначе староста останется без прав.
  if p_student_id = s.code_id and v_role = 'student' then
    raise exception 'Нельзя снять роль с самого себя';
  end if;

  if v_role = 'starosta' then
    perform public.rasp_set_starosta(p_token, v_group, p_student_id);
    return json_build_object('id', p_student_id, 'role', v_role);
  end if;

  -- Role changes invalidate existing sessions, including former teachers.
  delete from sessions where code_id = p_student_id
    and exists (select 1 from students where id = p_student_id and role is distinct from v_role);
  update students set role = v_role where id = p_student_id and group_id = v_group and active;
  if not found then raise exception 'Студент не найден'; end if;

  if v_role = 'student' then
    delete from group_staff where group_id = v_group and student_id = p_student_id;
  end if;

  perform public._write_audit(
    'student_role', v_group,
    left(coalesce(v_name, '') || ' → ' || v_role, 200), s.role, null
  );
  return json_build_object('id', p_student_id, 'role', v_role);
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_set_starosta(p_token text, p_group_id text, p_student_id text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  s sessions%rowtype;
  v_cap text;
  v_label text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;

  v_cap := public._group_capability(p_token, p_group_id);
  if v_cap is null or v_cap not in ('admin', 'curator') then
    raise exception 'Старост назначает куратор или админ';
  end if;

  -- Serializes competing assignments for the same group.
  perform 1 from groups where id = p_group_id for update;
  if not found or not exists (select 1 from students where id = p_student_id and group_id = p_group_id and active) then
    raise exception 'Такого студента нет в группе';
  end if;

  if v_cap <> 'admin' and exists (select 1 from students where id = p_student_id and role = 'teacher') then
    raise exception 'Роль преподавателя меняет администратор';
  end if;
  -- Староста в группе один: прежнему возвращаем обычную роль.
  delete from sessions where code_id in (
    select id from students where group_id = p_group_id and
      ((role = 'starosta' and id <> p_student_id) or (id = p_student_id and role is distinct from 'starosta'))
  );
  update students set role = 'student'
  where group_id = p_group_id and role = 'starosta' and id <> p_student_id;

  update students set role = 'starosta' where id = p_student_id;

  -- Старосте больше не нужны делегированные права: он и так главный.
  delete from group_staff where group_id = p_group_id and student_id = p_student_id;

  select full_name into v_label from students where id = p_student_id;

  insert into audit_log(action, group_id, detail, by_role)
  values ('starosta_set', p_group_id, left(coalesce(v_label, p_student_id), 80), s.role);

  return json_build_object('studentId', p_student_id, 'role', 'starosta');
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_staff_list(p_token text, p_group_id text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cap text;
begin
  v_cap := public._group_capability(p_token, p_group_id);
  if v_cap is null then raise exception 'Нет доступа к группе'; end if;

  return json_build_object(
    'me', v_cap,
    'deputyLimit', 4,
    'deputies', coalesce((
      select json_agg(json_build_object(
        'id', gs.id,
        'studentId', gs.student_id,
        'fullName', st.full_name,
        'surname', st.surname,
        'role', coalesce(st.role, 'student')
      ) order by st.surname)
      from group_staff gs join students st on st.id = gs.student_id
      where gs.group_id = p_group_id and gs.kind = 'deputy' and st.active and st.group_id = p_group_id
    ), '[]'::json),
    'hwEditors', coalesce((
      select json_agg(json_build_object(
        'id', gs.id,
        'studentId', gs.student_id,
        'fullName', st.full_name,
        'surname', st.surname,
        'role', coalesce(st.role, 'student')
      ) order by st.surname)
      from group_staff gs join students st on st.id = gs.student_id
      where gs.group_id = p_group_id and gs.kind = 'hw' and st.active and st.group_id = p_group_id
    ), '[]'::json),
    'newsEditors', coalesce((
      select json_agg(json_build_object(
        'id', gs.id,
        'studentId', gs.student_id,
        'fullName', st.full_name,
        'surname', st.surname,
        'role', coalesce(st.role, 'student')
      ) order by st.surname)
      from group_staff gs join students st on st.id = gs.student_id
      where gs.group_id = p_group_id and gs.kind = 'news' and st.active and st.group_id = p_group_id
    ), '[]'::json),
    'students', coalesce((
      select json_agg(json_build_object(
        'id', st.id,
        'fullName', st.full_name,
        'surname', st.surname,
        'role', coalesce(st.role, 'student')
      ) order by st.sort_order, st.surname)
      from students st
      where st.group_id = p_group_id and st.active
    ), '[]'::json)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_staff_set(p_token text, p_group_id text, p_student_id text, p_kind text, p_on boolean DEFAULT true)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  s sessions%rowtype;
  v_cap text;
  v_kind text := lower(trim(coalesce(p_kind, '')));
  v_count int;
  v_id text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;
  if v_kind not in ('deputy', 'hw', 'news') then raise exception 'Неизвестная роль'; end if;

  v_cap := public._group_capability(p_token, p_group_id);
  if v_cap is null or v_cap not in ('admin', 'curator', 'starosta', 'deputy') then
    raise exception 'Назначать может староста, его зам, куратор или админ';
  end if;
  -- Замов назначают староста, куратор или админ: зам не расширяет свои права.
  if v_kind = 'deputy' and v_cap not in ('admin', 'curator', 'starosta') then
    raise exception 'Замов назначает староста, куратор или админ';
  end if;

  if not exists (
    select 1 from students where id = p_student_id and group_id = p_group_id and active
  ) then
    raise exception 'Такого студента нет в группе';
  end if;

  if coalesce(p_on, true) and v_kind = 'deputy' then
    perform 1 from groups where id = p_group_id for update;
    if p_student_id = s.code_id or not exists (
      select 1 from students where id = p_student_id and group_id = p_group_id
      and active and coalesce(role, 'student') = 'student'
    ) then raise exception 'Выбери другого студента своей группы'; end if;
  end if;
  if coalesce(p_on, true) then
    if not exists (
      select 1 from group_staff
      where group_id = p_group_id and student_id = p_student_id and kind = v_kind
    ) then
      if v_kind = 'deputy' then
        select count(*) into v_count from group_staff gs join students st on st.id = gs.student_id
          where gs.group_id = p_group_id and gs.kind = 'deputy' and st.active and st.group_id = p_group_id;
        if v_count >= 4 then raise exception 'Замов уже 4 — сначала сними одного'; end if;
      end if;
      v_id := 'gs_' || encode(gen_random_bytes(8), 'hex');
      insert into group_staff(id, group_id, student_id, kind, granted_by)
      values (v_id, p_group_id, p_student_id, v_kind, s.code_id);
    end if;
  else
    delete from group_staff
    where group_id = p_group_id and student_id = p_student_id and kind = v_kind;
  end if;

  insert into audit_log(action, group_id, detail, by_role)
  values (
    case when coalesce(p_on, true) then 'staff_add' else 'staff_remove' end,
    p_group_id, v_kind || ':' || p_student_id, s.role
  );

  return public.rasp_staff_list(p_token, p_group_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_delete_student(p_token text, p_student_id text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s sessions%rowtype;
  v_group text;
  v_name text;
  v_cap text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;

  select group_id, coalesce(full_name, surname) into v_group, v_name
  from public.students where id = p_student_id and active for update;
  if v_group is null then raise exception 'Студент не найден'; end if;

  v_cap := public._group_capability(p_token, v_group);
  if v_cap is null or v_cap not in ('admin', 'curator', 'starosta') then
    raise exception 'Удалять студентов может староста группы, куратор или админ';
  end if;

  if not exists (
    select 1 from public.students st where st.id = p_student_id and (
      v_cap = 'admin' or (v_cap = 'curator' and coalesce(st.role,'student') <> 'teacher')
      or (v_cap = 'starosta' and coalesce(st.role,'student') = 'student')
    )
  ) then raise exception 'Недостаточно прав для этой учётной записи'; end if;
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
$function$;

CREATE OR REPLACE FUNCTION public.rasp_set_student_active(p_token text, p_student_id text, p_active boolean)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  from public.students where id = p_student_id for update;
  if v_group is null then raise exception 'Студент не найден'; end if;

  v_cap := public._group_capability(p_token, v_group);
  if v_cap is null or v_cap not in ('admin', 'curator', 'starosta') then
    raise exception 'Менять состав может староста группы, куратор или админ';
  end if;

  if not exists (
    select 1 from public.students st where st.id = p_student_id and (
      v_cap = 'admin' or (v_cap = 'curator' and coalesce(st.role,'student') <> 'teacher')
      or (v_cap = 'starosta' and coalesce(st.role,'student') = 'student')
    )
  ) then raise exception 'Недостаточно прав для этой учётной записи'; end if;
  if not coalesce(p_active, true) and p_student_id = s.code_id then
    raise exception 'Нельзя отключить самого себя';
  end if;
  update public.students set active = coalesce(p_active, true) where id = p_student_id;
  if not coalesce(p_active, true) then
    delete from public.sessions where code_id = p_student_id;
  end if;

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
$function$;

CREATE OR REPLACE FUNCTION public.rasp_list_students_archive(p_token text, p_group_id text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s sessions%rowtype;
  v_cap text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;

  v_cap := public._group_capability(p_token, p_group_id);
  if v_cap is null or v_cap not in ('admin', 'curator', 'starosta') then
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
$function$;

CREATE OR REPLACE FUNCTION public.rasp_add_starosta_code(p_token text, p_group_id text, p_code text, p_label text DEFAULT ''::text, p_role_title text DEFAULT ''::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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

  -- «Все группы» — только админ.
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
    if v_cap is null or v_cap not in ('admin', 'curator') then
      raise exception 'Коды старост выдаёт куратор или администратор';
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
$function$;

CREATE OR REPLACE FUNCTION public.rasp_list_starosta_codes(p_token text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  s sessions%rowtype;
  v_is_admin boolean := false;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;
  v_is_admin := (s.role = 'admin');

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
        and (v_is_admin or (gc.group_id is not null and public._curator_for(p_token, gc.group_id)))
    ) q
  ), '[]'::json);
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_revoke_starosta_code(p_token text, p_code_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
    if not coalesce(public._curator_for(p_token, v_group), false) then
      raise exception 'Коды старост отзывает куратор или администратор';
    end if;
    if v_group is null then
      raise exception 'Код на все группы отзывает только администратор';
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
$function$;

CREATE OR REPLACE FUNCTION public.rasp_set_student_code(p_token text, p_student_id text, p_code text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_cap text;
  s sessions%rowtype;
  v_group text;
  v_name text;
  v_plain text;
  v_hash text;
begin
  v_plain := trim(coalesce(p_code, ''));
  if length(v_plain) < 8 then
    raise exception 'Код слишком короткий (мин. 8)';
  end if;
  select group_id, surname into v_group, v_name from students where id = p_student_id and active for update;
  if v_group is null then
    raise exception 'Студент не найден';
  end if;
  s := public._journal_editor(p_token, v_group);
  v_cap := public._group_capability(p_token, v_group);
  if not exists (
    select 1 from public.students st where st.id = p_student_id and (
      v_cap = 'admin' or (v_cap = 'curator' and coalesce(st.role,'student') <> 'teacher')
      or (v_cap = 'starosta' and coalesce(st.role,'student') = 'student')
    )
  ) then raise exception 'Недостаточно прав для этой учётной записи'; end if;
  v_hash := public.hash_access_code(v_plain);
  update students set code_hash = v_hash, code_plain = left(v_plain, 64) where id = p_student_id;
  perform public._write_audit('student_code', v_group, left(v_name, 64), s.role, null);
  return json_build_object(
    'id', p_student_id,
    'code', left(v_plain, 64),
    'shared', exists (
      select 1 from students o where o.id <> p_student_id and o.active and o.code_hash = v_hash
    ) or exists (select 1 from group_codes gc where gc.code_hash = v_hash)
      or v_hash = (select admin_code_hash from app_meta where id = 'main')
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_list_students(p_token text, p_group_id text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cap text;
  s sessions%rowtype;
begin
  s := public._journal_editor(p_token, p_group_id);
  v_cap := public._group_capability(p_token, p_group_id);
  return coalesce((
    select json_agg(json_build_object(
      'id', st.id,
      'fullName', st.full_name,
      'surname', st.surname,
      'hasCode', st.code_hash is not null,
      'role', coalesce(st.role, 'student'),
      'shared', st.code_hash is not null and (
        exists (select 1 from students o where o.id <> st.id and o.active and o.code_hash = st.code_hash)
        or exists (select 1 from group_codes gc where gc.code_hash = st.code_hash)
        or st.code_hash = (select admin_code_hash from app_meta where id = 'main')
      ),
      'code', case when v_cap = 'admin' or st.id = s.code_id
        or (v_cap = 'curator' and coalesce(st.role,'student') <> 'teacher')
        or (v_cap = 'starosta' and coalesce(st.role,'student') = 'student')
        then coalesce(st.code_plain, '') else '' end
    ) order by st.sort_order, st.surname)
    from students st
    where st.group_id = p_group_id and st.active
  ), '[]'::json);
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_my_marks(p_token text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s sessions%rowtype;
  v_student_id text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then
    raise exception 'Нужен вход студента';
  end if;

  -- id студента: либо прямой вход студента, либо староста-студент по своему коду
  if s.role = 'student' then
    v_student_id := s.code_id;
  elsif s.code_id is not null then
    select id into v_student_id
    from public.students
    where id = s.code_id and active;
  end if;

  if v_student_id is null then
    raise exception 'Нужен вход студента';
  end if;
  if not exists (select 1 from students where id = v_student_id and active) then
    delete from sessions where token = p_token;
    raise exception 'Код студента отключён';
  end if;

  return coalesce((
    with facts as (
      select
        g.id,
        g.on_date as date,
        g.slot_start as start,
        g.slot_end as "end",
        g.subject,
        g.group_id,
        'present'::text as attendance,
        g.value as grade,
        g.comment,
        g.author_label as author,
        g.created_at as at
      from journal_grades g
      where g.student_id = v_student_id

      union all

      select
        m.id,
        m.on_date,
        m.slot_start,
        m.slot_end,
        m.subject,
        m.group_id,
        m.attendance,
        null::smallint,
        m.comment,
        m.author_label,
        m.updated_at
      from journal_marks m
      where m.student_id = v_student_id
        and m.grade is null
        and coalesce(m.attendance, '') <> ''
    )
    select json_agg(json_build_object(
      'id', f.id,
      'date', f.date,
      'start', f.start,
      'end', f."end",
      'subject', f.subject,
      'sessionKind', (
        select coalesce(nullif(trim(sl.kind), ''), 'Сессия')
          from public.session_lessons sl
         where sl.group_id = f.group_id and sl.on_date = f.date
           and left(sl.start_time, 5) = left(f.start, 5)
           and lower(trim(sl.subject)) = lower(trim(f.subject))
         limit 1
      ),
      'attendance', f.attendance,
      'grade', f.grade,
      'comment', f.comment,
      'author', f.author
    ) order by f.date desc, f.start)
    from facts f
  ), '[]'::json);
end;
$function$;
-- Narrow homework/news permissions must not grant control over timetable or formation.
CREATE OR REPLACE FUNCTION public._require_write(p_token text, p_group_id text)
 RETURNS sessions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  s sessions%rowtype;
  v_cap text;
  v_on boolean;
begin
  select * into s from sessions where token = p_token;
  if s.token is null or s.expires_at < now() then
    raise exception 'Нужен вход старосты или админа';
  end if;

  v_cap := public._group_capability(p_token, p_group_id);
  if v_cap is null then
    raise exception 'Нет прав на эту группу';
  end if;

  if v_cap <> 'admin' then
    select coalesce(site_enabled, true) into v_on from app_meta where id = 'main';
    if v_on is distinct from true then
      raise exception 'Сайт временно закрыт';
    end if;
  end if;

  -- General timetable/formation writes do not follow from a narrow editor role.
  if v_cap not in ('admin','curator','starosta','deputy') then
    raise exception 'Нет прав на расписание этой группы';
  end if;

  return s;
end;
$function$;

CREATE OR REPLACE FUNCTION public._require_hw_write(p_token text, p_group_id text)
 RETURNS sessions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  s sessions%rowtype;
  v_cap text;
  v_on boolean;
begin
  select * into s from sessions where token = p_token;
  if s.token is null or s.expires_at < now() then
    raise exception 'Нужен вход старосты или админа';
  end if;

  v_cap := public._group_capability(p_token, p_group_id);
  if v_cap is null then
    raise exception 'Нет прав на эту группу';
  end if;

  if v_cap <> 'admin' then
    select coalesce(site_enabled, true) into v_on from app_meta where id = 'main';
    if v_on is distinct from true then
      raise exception 'Сайт временно закрыт';
    end if;
  end if;

  if v_cap not in ('admin','curator','starosta','deputy','hw') then
    raise exception 'Нет прав на домашние задания этой группы';
  end if;

  return s;
end;
$function$;

REVOKE ALL ON FUNCTION public._require_hw_write(text,text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rasp_add_homework(p_token text, p_group_id text, p_subject text, p_body text, p_due_date date, p_lesson_id text, p_images text[] DEFAULT '{}'::text[], p_attachments jsonb DEFAULT '[]'::jsonb)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  s sessions%rowtype;
  v_id text;
  v_imgs text[];
  v_att jsonb := '[]'::jsonb;
  v_len int;
  elem jsonb;
  u text;
  cleaned jsonb := '[]'::jsonb;
  v_author_code text;
  v_author_label text;
  v_author_ava text;
begin
  s := public._require_hw_write(p_token, p_group_id);
  if length(trim(coalesce(p_subject, ''))) = 0 then
    raise exception 'Укажите предмет';
  end if;

  v_imgs := coalesce(p_images, '{}');
  v_att := coalesce(p_attachments, '[]'::jsonb);
  if jsonb_typeof(v_att) <> 'array' then
    raise exception 'Неверный формат вложений';
  end if;
  v_len := jsonb_array_length(v_att);

  for elem in select * from jsonb_array_elements(v_att)
  loop
    u := coalesce(elem->>'url', '');
    if u <> '' and not (
      u ~* '^https://[a-z0-9.-]+\.supabase\.co/storage/v1/object/public/hw-'
      or u ~* '^https://[a-z0-9.-]+\.workers\.dev/storage/v1/object/public/hw-'
    ) then
      raise exception 'Недопустимая ссылка вложения';
    end if;
    cleaned := cleaned || jsonb_build_array(elem);
  end loop;
  v_att := cleaned;

  if length(trim(coalesce(p_body, ''))) = 0
     and coalesce(array_length(v_imgs, 1), 0) = 0
     and jsonb_array_length(v_att) = 0 then
    raise exception 'Укажите текст ДЗ или прикрепите файл';
  end if;
  if length(coalesce(p_body, '')) > 1000 then raise exception 'ДЗ слишком длинное'; end if;
  if coalesce(array_length(v_imgs, 1), 0) > 8 then raise exception 'Максимум 8 фото'; end if;
  if jsonb_array_length(v_att) > 8 then raise exception 'Максимум 8 файлов'; end if;

  if s.role = 'admin' then
    v_author_code := 'admin';
  else
    v_author_code := s.code_id;
  end if;
  v_author_label := public._session_display_label(s);
  v_author_ava := public._session_avatar(s);

  v_id := 'hw_' || encode(gen_random_bytes(8), 'hex');
  insert into homework(
    id, group_id, subject, body, due_date, lesson_id, images, attachments,
    author_code_id, author_label, author_avatar_url
  ) values (
    v_id,
    p_group_id,
    left(trim(p_subject), 80),
    left(trim(coalesce(p_body, '')), 1000),
    p_due_date,
    p_lesson_id,
    v_imgs,
    v_att,
    v_author_code,
    v_author_label,
    v_author_ava
  );

  begin
    insert into audit_log(action, group_id, detail, by_role)
      values (
        'homework_add',
        p_group_id,
        left(coalesce(v_author_label, s.role) || ' · ' || trim(p_subject) || ' · ' || v_id, 200),
        s.role
      );
  exception when others then
    insert into audit_log(action, group_id, detail, actor_role)
      values ('homework_add', p_group_id, left(trim(p_subject), 80), s.role);
  end;

  return json_build_object('id', v_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_delete_homework(p_token text, p_group_id text, p_hw_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare s sessions%rowtype;
begin
  s := public._require_hw_write(p_token, p_group_id);
  delete from homework where id = p_hw_id and group_id = p_group_id;
  perform public._write_audit(
    'homework_delete',
    p_group_id,
    left(public._actor_tag(s) || ' · ' || coalesce(p_hw_id, ''), 200),
    s.role
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.rasp_issue_hw_upload_ticket(p_token text, p_group_id text, p_ext text, p_folder text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  s sessions%rowtype;
  v_ext text;
  v_id text;
  v_folder text;
  v_path text;
  v_bucket text := 'hw-files';
begin
  s := public._require_hw_write(p_token, p_group_id);

  v_ext := lower(trim(both from coalesce(p_ext, '')));
  v_ext := regexp_replace(v_ext, '[^a-z0-9]', '', 'g');
  if v_ext not in (
    'jpg','jpeg','png','webp','gif',
    'mp4','webm','mov','m4v',
    'pdf','doc','docx','ppt','pptx','xls','xlsx','txt','rtf','odt','odp'
  ) then
    raise exception 'Тип файла не разрешён';
  end if;

  delete from public.hw_upload_tickets
  where expires_at < now() - interval '1 day'
     or (used = true and created_at < now() - interval '1 day');

  v_id := encode(gen_random_bytes(16), 'hex');
  v_folder := coalesce(
    nullif(regexp_replace(trim(both from coalesce(p_folder, '')), '[^a-zA-Z0-9_]+', '', 'g'), ''),
    'g'
  );
  v_folder := left(v_folder, 48);
  v_path := v_folder || '/' || v_id || '.' || v_ext;

  insert into public.hw_upload_tickets (id, group_id, bucket_id, object_path, expires_at)
  values (v_id, p_group_id, v_bucket, v_path, now() + interval '10 minutes');

  return json_build_object(
    'ticketId', v_id,
    'bucket', v_bucket,
    'path', v_path,
    'expiresAt', (now() + interval '10 minutes')
  );
end;
$function$;


COMMIT;
