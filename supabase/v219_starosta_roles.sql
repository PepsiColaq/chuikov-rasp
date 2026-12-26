BEGIN;
CREATE TABLE IF NOT EXISTS public.starosta_assignment_grants (student_id text PRIMARY KEY REFERENCES public.students(id) ON DELETE CASCADE, group_id text NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE, used_at timestamptz, assigned_student_id text);
ALTER TABLE public.starosta_assignment_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.starosta_assignment_grants FROM PUBLIC,anon,authenticated;
INSERT INTO public.starosta_assignment_grants(student_id,group_id) SELECT s.id,s.group_id FROM public.students s JOIN public.groups g ON g.id=s.group_id WHERE s.active AND g.name='0903-ПД8' AND lower(trim(s.full_name))=lower('Ременник Ева Романовна') ON CONFLICT(student_id) DO NOTHING;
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
  v_delegated boolean := false;
  v_current_role text;
  v_hash text;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Нужен вход'; end if;

  v_cap := public._group_capability(p_token, p_group_id);
  if v_cap is null then raise exception 'Нет доступа к группе'; end if;
  if v_cap not in ('admin','curator') then
    if s.code_id is null or s.code_id=p_student_id then raise exception 'Нельзя назначить себя'; end if;
    select true into v_delegated from public.starosta_assignment_grants a join public.students st on st.id=a.student_id and st.active and st.group_id=a.group_id where a.student_id=s.code_id and a.group_id=p_group_id and a.used_at is null for update of a;
    if not coalesce(v_delegated,false) then raise exception 'Старост назначает куратор или админ, одноразовое право недоступно'; end if;
  end if;

  -- Serializes competing assignments for the same group.
  perform 1 from groups where id = p_group_id for update;
  if not found or not exists (select 1 from students where id = p_student_id and group_id = p_group_id and active) then
    raise exception 'Такого студента нет в группе';
  end if;

  if v_cap <> 'admin' and exists (select 1 from students where id = p_student_id and role = 'teacher') then
    raise exception 'Роль преподавателя меняет администратор';
  end if;
  select role,code_hash into v_current_role,v_hash from students where id=p_student_id and group_id=p_group_id and active for update;
  if v_current_role='starosta' then raise exception 'Этот студент уже староста'; end if;
  if coalesce(v_delegated,false) and v_current_role<>'student' then raise exception 'Одноразовое право действует только для обычного студента'; end if;
  if v_hash is not null and (exists(select 1 from students o where o.id<>p_student_id and o.active and o.code_hash=v_hash) or exists(select 1 from group_codes gc where gc.active and gc.code_hash=v_hash) or exists(select 1 from app_meta where id='main' and admin_code_hash=v_hash)) then raise exception 'Сначала выдайте студенту отдельный личный код'; end if;
  update students set role='starosta' where id=p_student_id;
  update sessions set role='starosta' where code_id=p_student_id and role in ('student','starosta');
  if coalesce(v_delegated,false) then update public.starosta_assignment_grants set used_at=now(),assigned_student_id=p_student_id where student_id=s.code_id and group_id=p_group_id and used_at is null; end if;

  -- Старосте больше не нужны делегированные права: он и так главный.
  delete from group_staff where group_id = p_group_id and student_id = p_student_id;

  select full_name into v_label from students where id = p_student_id;

  insert into audit_log(action, group_id, detail, by_role)
  values ('starosta_set', p_group_id, left(coalesce(v_label, p_student_id), 80), s.role);

  return json_build_object('studentId', p_student_id, 'role', 'starosta');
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
  v_role := lower(trim(coalesce(p_role, '')));
  if v_cap is null then raise exception 'Нет доступа к группе'; end if;
  if v_role<>'starosta' and v_cap not in ('admin','curator') then raise exception 'Основные роли меняет куратор или администратор'; end if;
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
    'canAssignStarosta', (v_cap in ('admin','curator') or exists(select 1 from public.starosta_assignment_grants a join public.sessions x on x.code_id=a.student_id and x.token=p_token and x.expires_at>now() join public.students st on st.id=a.student_id and st.group_id=a.group_id and st.active where a.group_id=p_group_id and a.used_at is null)),
    'starostaGrantRemaining', case when v_cap in ('admin','curator') then null else (select count(*) from public.starosta_assignment_grants a join public.sessions x on x.code_id=a.student_id and x.token=p_token and x.expires_at>now() where a.group_id=p_group_id and a.used_at is null) end,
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
COMMIT;
