BEGIN;
-- Link elevated access to the actual student record, without duplicating passwords.
ALTER TABLE public.group_codes ADD COLUMN IF NOT EXISTS student_id text REFERENCES public.students(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS group_codes_active_student_idx ON public.group_codes(student_id) WHERE active AND student_id IS NOT NULL;
CREATE OR REPLACE FUNCTION public._rasp_personal_student(s public.sessions) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
 SELECT st.id FROM public.students st WHERE st.active AND (
  st.id=s.code_id OR EXISTS (SELECT 1 FROM public.group_codes gc WHERE gc.id=s.code_id AND gc.active AND NOT coalesce(gc.banned,false) AND gc.student_id=st.id AND st.role='starosta' AND (gc.all_groups OR gc.group_id=st.group_id))
 ) LIMIT 1
$$;
REVOKE ALL ON FUNCTION public._rasp_personal_student(public.sessions) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public._rasp_link_commander(p_code_id text,p_group text,p_name text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public,extensions AS $$
DECLARE c public.group_codes%rowtype; st public.students%rowtype; n text; matches int;
BEGIN
 SELECT * INTO c FROM public.group_codes WHERE id=p_code_id AND active FOR UPDATE;
 IF c.id IS NULL OR coalesce(c.banned,false) THEN RAISE EXCEPTION 'Активный неблокированный код не найден'; END IF;
 IF NOT coalesce(c.all_groups,false) AND c.group_id IS DISTINCT FROM p_group THEN RAISE EXCEPTION 'Код относится к другой группе'; END IF;
 PERFORM 1 FROM public.groups WHERE id=p_group AND active FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Группа не найдена'; END IF;
 n:=regexp_replace(trim(coalesce(p_name,'')),'\s+',' ','g');
 IF length(n) NOT BETWEEN 5 AND 100 OR position(' ' in n)=0 THEN RAISE EXCEPTION 'Укажите фамилию и имя студента'; END IF;
 IF c.student_id IS NOT NULL THEN
  SELECT * INTO st FROM public.students WHERE id=c.student_id AND active AND group_id=p_group;
  IF st.id IS NOT NULL AND lower(st.full_name)=lower(n) THEN RETURN st.id; END IF;
  RAISE EXCEPTION 'Этот код уже связан с другим студентом';
 END IF;
 SELECT count(*) INTO matches FROM public.students WHERE group_id=p_group AND active AND lower(regexp_replace(trim(full_name),'\s+',' ','g'))=lower(n);
 IF matches>1 THEN RAISE EXCEPTION 'В группе несколько студентов с таким ФИО'; END IF;
 SELECT * INTO st FROM public.students WHERE group_id=p_group AND active AND lower(regexp_replace(trim(full_name),'\s+',' ','g'))=lower(n) FOR UPDATE;
 IF st.id IS NOT NULL THEN
  IF st.role='teacher' THEN RAISE EXCEPTION 'Нельзя заменить роль преподавателя'; END IF;
  IF EXISTS(SELECT 1 FROM public.group_codes gc WHERE gc.student_id=st.id AND gc.active AND gc.id<>c.id) THEN RAISE EXCEPTION 'У студента уже есть код командира'; END IF;
  IF st.code_hash IS NOT NULL AND st.code_hash IS DISTINCT FROM c.code_hash THEN RAISE EXCEPTION 'У студента уже есть личный код. Используйте тот же код или назначьте роль в составе группы'; END IF;
  IF st.code_hash IS NOT NULL AND EXISTS(SELECT 1 FROM public.students o WHERE o.id<>st.id AND o.active AND o.code_hash=st.code_hash) THEN RAISE EXCEPTION 'Сначала выдайте индивидуальный код'; END IF;
 ELSE
  INSERT INTO public.students(id,group_id,full_name,surname,role,active,sort_order) VALUES('st_'||encode(extensions.gen_random_bytes(12),'hex'),p_group,n,split_part(n,' ',1),'student',true,coalesce((SELECT max(sort_order)+1 FROM public.students WHERE group_id=p_group),1)) RETURNING * INTO st;
 END IF;
 UPDATE public.group_codes SET student_id=st.id,avatar_url=coalesce(nullif(avatar_url,''),st.avatar_url) WHERE id=c.id;
 UPDATE public.students SET role='starosta',code_hash=NULL,code_plain=NULL WHERE id=st.id;
 UPDATE public.sessions SET code_id=c.id,role='starosta',group_id=c.group_id WHERE code_id=st.id AND role IN ('student','starosta');
 DELETE FROM public.group_staff WHERE student_id=st.id AND group_id=p_group;
 RETURN st.id;
END $$;
REVOKE ALL ON FUNCTION public._rasp_link_commander(text,text,text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.rasp_link_commander_code(p_token text,p_code_id text,p_group_id text,p_full_name text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
DECLARE v_id text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.sessions WHERE token=p_token AND role='admin' AND expires_at>now()) THEN RAISE EXCEPTION 'Нужен администратор'; END IF;
 v_id:=public._rasp_link_commander(p_code_id,p_group_id,p_full_name);
 PERFORM public._write_audit('commander_link',p_group_id,'student='||v_id,'admin',null);
 RETURN json_build_object('studentId',v_id,'groupId',p_group_id);
END $$;
REVOKE ALL ON FUNCTION public.rasp_link_commander_code(text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rasp_link_commander_code(text,text,text,text) TO anon,authenticated;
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
  v_student text;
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
  if exists(select 1 from students st where st.active and st.code_hash=v_hash and (v_all or st.group_id is distinct from v_gid or lower(regexp_replace(trim(st.full_name),'\s+',' ','g'))<>lower(regexp_replace(v_label,'\s+',' ','g')))) or exists(select 1 from admin_codes where active and code_hash=v_hash) or exists(select 1 from curators where active and code_hash=v_hash) or exists(select 1 from teacher_accounts where active and code_hash=v_hash) then raise exception 'Такой код уже используется'; end if;
  if v_hash = (select admin_code_hash from app_meta where id = 'main') then
    raise exception 'Нельзя использовать админ-код';
  end if;

  v_id := 'gc_' || encode(gen_random_bytes(8), 'hex');
  insert into group_codes(id, group_id, code_hash, code_plain, label, role_title, active, all_groups)
    values (v_id, v_gid, v_hash, left(v_plain, 64), v_label, v_role, true, v_all);

  if not v_all then
    v_student:=public._rasp_link_commander(v_id,v_gid,v_label);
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
    'studentId',v_student,
    'groupId', case when v_all then '__all__' else v_gid end,
    'allGroups', v_all,
    'label', v_label,
    'roleTitle', v_role,
    'code', left(v_plain, 64)
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.rasp_issue_global_commander(p_token text,p_code text,p_full_name text,p_role_title text,p_home_group text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
DECLARE r json; v_student text; st public.students%rowtype; v_hash text;
BEGIN
 IF NOT EXISTS(select 1 from public.sessions where token=p_token and role='admin' and expires_at>now()) THEN RAISE EXCEPTION 'Нужен администратор'; END IF;
 PERFORM 1 FROM public.groups WHERE id=p_home_group AND active FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Группа не найдена'; END IF;
 v_hash:=public.hash_access_code(trim(coalesce(p_code,'')));
 SELECT * INTO st FROM public.students WHERE active AND group_id=p_home_group AND lower(trim(full_name))=lower(trim(p_full_name)) FOR UPDATE;
 IF st.id IS NOT NULL AND st.code_hash IS NOT NULL THEN
  IF st.code_hash IS DISTINCT FROM v_hash OR exists(select 1 from public.students o where o.id<>st.id and o.active and o.code_hash=v_hash) THEN RAISE EXCEPTION 'Используйте существующий индивидуальный код студента'; END IF;
  UPDATE public.students SET code_hash=null,code_plain=null WHERE id=st.id;
 END IF;
 r:=public.rasp_add_starosta_code(p_token,'__all__',p_code,p_full_name,p_role_title);
 v_student:=public._rasp_link_commander(r->>'id',p_home_group,p_full_name);
 RETURN (r::jsonb||jsonb_build_object('studentId',v_student,'homeGroupId',p_home_group))::json;
END $$;
REVOKE ALL ON FUNCTION public.rasp_issue_global_commander(text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rasp_issue_global_commander(text,text,text,text,text) TO anon,authenticated;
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
      if exists(select 1 from group_codes gc where gc.id=s.code_id and gc.student_id is not null) and public._rasp_personal_student(s) is null then return null; end if;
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
  v_personal text;
  v_home text;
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

  v_personal:=public._rasp_personal_student(s);
  if exists(select 1 from group_codes gc where gc.id=s.code_id and gc.student_id is not null) and v_personal is null then delete from sessions where token=p_token; return null; end if;
  select group_id into v_home from students where id=v_personal;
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
    'studentId',v_personal,
    'homeGroupId',v_home,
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
  v_personal text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then
    raise exception 'Нужен вход';
  end if;

  v_personal:=public._rasp_personal_student(s);
  v_group := nullif(trim(coalesce(p_group_id, '')), '');
  if v_group is null then
    v_group := s.group_id;
  end if;
  if v_group is null and s.code_id is not null then
    select group_id into v_group from students where id = v_personal and active;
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
    'me', case when v_personal is null then null else (
      select json_build_object(
        'phone', coalesce(contact_phone, ''),
        'email', coalesce(contact_email, ''),
        'telegram', coalesce(contact_telegram, ''),
        'visible', coalesce(contact_visible, false)
      ) from students where id = v_personal and group_id=v_group
    ) end,
    'students', coalesce((
      select json_agg(json_build_object(
        'id', st.id,
        'fullName', st.full_name,
        'surname', st.surname,
        'role', coalesce(st.role, 'student'),
        'isMe', st.id = v_personal,
        'phone', case when st.id = v_personal or st.contact_visible then coalesce(st.contact_phone, '') else '' end,
        'email', case when st.id = v_personal or st.contact_visible then coalesce(st.contact_email, '') else '' end,
        'telegram', case when st.id = v_personal or st.contact_visible then coalesce(st.contact_telegram, '') else '' end
      ) order by st.sort_order, st.surname)
      from students st
      where st.group_id = v_group and st.active
    ), '[]'::json)
  );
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

  v_student_id:=public._rasp_personal_student(s);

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
CREATE OR REPLACE FUNCTION public.rasp_set_my_contacts(p_token text, p_phone text DEFAULT ''::text, p_email text DEFAULT ''::text, p_telegram text DEFAULT ''::text, p_visible boolean DEFAULT false)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s sessions%rowtype;
  v_phone text;
  v_email text;
  v_tg text;
  v_personal text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then
    raise exception 'Нужен вход';
  end if;
  v_personal:=public._rasp_personal_student(s);
  if v_personal is null then
    raise exception 'Контакты есть только у студента с личным кодом';
  end if;
  if not exists (select 1 from students where id = v_personal and active) then
    raise exception 'Студент не найден';
  end if;

  v_phone := left(trim(coalesce(p_phone, '')), 32);
  v_email := left(trim(coalesce(p_email, '')), 96);
  v_tg := left(trim(coalesce(p_telegram, '')), 64);

  if v_email <> '' and position('@' in v_email) = 0 then
    raise exception 'Почта без @ — похоже на опечатку';
  end if;

  update students
     set contact_phone = v_phone,
         contact_email = v_email,
         contact_telegram = v_tg,
         contact_visible = coalesce(p_visible, false)
   where id = v_personal;

  return json_build_object(
    'phone', v_phone,
    'email', v_email,
    'telegram', v_tg,
    'visible', coalesce(p_visible, false)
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
      'hasCode', st.code_hash is not null or gc.id is not null,
      'linkedCommander',gc.id is not null,
      'globalCommander',coalesce(gc.all_groups,false),
      'role', coalesce(st.role, 'student'),
      'shared', st.code_hash is not null and (
        exists (select 1 from students o where o.id <> st.id and o.active and o.code_hash = st.code_hash)
        or exists (select 1 from group_codes gc where gc.active and gc.code_hash = st.code_hash)
        or st.code_hash = (select admin_code_hash from app_meta where id = 'main')
      ),
      'code', case when gc.id is not null then case when v_cap='admin' or gc.id=s.code_id or (v_cap='curator' and not gc.all_groups) then coalesce(gc.code_plain,'') else '' end
        when v_cap = 'admin' or st.id = s.code_id
        or (v_cap = 'curator' and coalesce(st.role,'student') <> 'teacher')
        or (v_cap = 'starosta' and coalesce(st.role,'student') = 'student')
        then coalesce(st.code_plain, '') else '' end
    ) order by st.sort_order, st.surname)
    from students st left join group_codes gc on gc.student_id=st.id and gc.active
    where st.group_id = p_group_id and st.active
  ), '[]'::json);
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
          'studentId',gc.student_id,
          'homeGroupId',st.group_id,
          'homeGroupName',home.name,
          'studentName',st.full_name,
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
      left join students st on st.id=gc.student_id and st.active
      left join groups home on home.id=st.group_id
      where gc.active
        and (v_is_admin or (gc.group_id is not null and public._curator_for(p_token, gc.group_id)))
    ) q
  ), '[]'::json);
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
  linked public.group_codes%rowtype;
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
  select * into linked from group_codes where student_id=p_student_id and active for update;
  if linked.id is not null then
    if v_cap not in ('admin','curator') or (linked.all_groups and v_cap<>'admin') then raise exception 'Код командира меняет администратор или куратор своей группы'; end if;
    if exists(select 1 from group_codes where active and id<>linked.id and code_hash=v_hash) or exists(select 1 from students where active and code_hash=v_hash) or exists(select 1 from admin_codes where active and code_hash=v_hash) or exists(select 1 from curators where active and code_hash=v_hash) or exists(select 1 from teacher_accounts where active and code_hash=v_hash) or exists(select 1 from app_meta where admin_code_hash=v_hash) then raise exception 'Такой код уже используется'; end if;
    update group_codes set code_hash=v_hash,code_plain=left(v_plain,64) where id=linked.id;
    update groups set starosta_code_hash=v_hash where id=linked.group_id and starosta_code_hash=linked.code_hash;
    if v_hash is distinct from linked.code_hash then delete from sessions where code_id=linked.id; end if;
    perform public._write_audit('commander_code_replace',v_group,left(v_name,64),s.role,null);
    return json_build_object('id',p_student_id,'code',left(v_plain,64),'shared',false);
  end if;
  update students set code_hash = v_hash, code_plain = left(v_plain, 64) where id = p_student_id;
  perform public._write_audit('student_code', v_group, left(v_name, 64), s.role, null);
  return json_build_object(
    'id', p_student_id,
    'code', left(v_plain, 64),
    'shared', exists (
      select 1 from students o where o.id <> p_student_id and o.active and o.code_hash = v_hash
    ) or exists (select 1 from group_codes gc where gc.active and gc.code_hash = v_hash)
      or v_hash = (select admin_code_hash from app_meta where id = 'main')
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
  linked public.group_codes%rowtype;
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
  v_role := lower(trim(coalesce(p_role, '')));
  if v_cap is null then raise exception 'Нет доступа к группе'; end if;
  if v_role<>'starosta' and v_cap not in ('admin','curator') then raise exception 'Основные роли меняет куратор или администратор'; end if;
  if v_role='teacher' then raise exception 'Преподавателей добавляют отдельно в разделе Преподаватели'; end if;
  if v_role not in ('student', 'starosta') then raise exception 'Неизвестная роль'; end if;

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

  select * into linked from group_codes where student_id=p_student_id and active for update;
  if linked.id is not null then
    if linked.all_groups and v_cap<>'admin' then raise exception 'Командира всех групп снимает только администратор'; end if;
    if linked.banned then raise exception 'Сначала снимите блокировку кода, чтобы не обойти бан'; end if;
    if v_role<>'student' then raise exception 'Преподавателю требуется отдельная учётная запись'; end if;
    if exists(select 1 from students o where o.id<>p_student_id and o.active and o.code_hash=linked.code_hash) then raise exception 'Код уже используется другим студентом'; end if;
    update group_codes set active=false where id=linked.id;
    update groups set starosta_code_hash=null where id=linked.group_id and starosta_code_hash=linked.code_hash;
    update students set code_hash=linked.code_hash,code_plain=linked.code_plain,avatar_url=coalesce(nullif(avatar_url,''),linked.avatar_url) where id=p_student_id;
    update sessions set role='student',group_id=v_group,code_id=p_student_id,label=(select full_name from students where id=p_student_id) where code_id=linked.id;
  end if;
  -- A personal access code is independent of the role. Update active claims immediately.
  update sessions set role=case when v_role='student' then 'student' else 'starosta' end where code_id=p_student_id and role in ('student','starosta') and exists (select 1 from students where id=p_student_id and role is distinct from v_role);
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
  v_student text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;

  select group_id, label, code_hash,student_id into v_group, v_label, v_hash,v_student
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
  update groups set starosta_code_hash=null where id=v_group and starosta_code_hash=v_hash;
  if v_student is not null then update students set role='student' where id=v_student; delete from group_staff where student_id=v_student; end if;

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
-- Deactivating a student cannot leave their linked elevated credential active.
CREATE OR REPLACE FUNCTION public._rasp_deactivate_linked_commander() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
DECLARE c record;
BEGIN
 IF NOT new.active OR new.role<>'starosta' THEN
  FOR c IN UPDATE public.group_codes SET active=false WHERE student_id=new.id AND active RETURNING id,group_id,code_hash LOOP
   UPDATE public.groups SET starosta_code_hash=null WHERE id=c.group_id AND starosta_code_hash=c.code_hash;
   DELETE FROM public.sessions WHERE code_id=c.id;
  END LOOP;
 END IF;
 RETURN new;
END $$;
REVOKE ALL ON FUNCTION public._rasp_deactivate_linked_commander() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS rasp_deactivate_linked_commander ON public.students;
CREATE TRIGGER rasp_deactivate_linked_commander AFTER UPDATE OF active,role ON public.students FOR EACH ROW EXECUTE FUNCTION public._rasp_deactivate_linked_commander();
-- The administrator explicitly asked to link this existing all-groups code; keep its actual code and scope.
DO $$
DECLARE cid text; gid text; n int;
BEGIN
 SELECT count(*),min(id) INTO n,cid FROM public.group_codes WHERE active AND all_groups AND lower(trim(label))=lower('Лукина М.А');
 SELECT id INTO gid FROM public.groups WHERE name='0903-ПД6' AND active;
 IF n=1 AND gid IS NOT NULL THEN PERFORM public._rasp_link_commander(cid,gid,'Лукина Милана'); END IF;
END $$;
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

  if v_cap <> 'admin' and exists(select 1 from public.group_codes gc where gc.student_id=p_student_id and gc.active and gc.all_groups) then raise exception 'Аккаунт всех групп изменяет только администратор'; end if;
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

  if v_cap <> 'admin' and exists(select 1 from public.group_codes gc where gc.student_id=p_student_id and gc.active and gc.all_groups) then raise exception 'Аккаунт всех групп изменяет только администратор'; end if;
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
COMMIT;
