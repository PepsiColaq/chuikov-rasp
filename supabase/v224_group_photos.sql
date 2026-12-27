-- Only the existing permission-checked group response includes photos.
begin;
CREATE OR REPLACE FUNCTION public.rasp_groupmates(p_token text, p_group_id text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO pg_catalog, public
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
        'avatarUrl', coalesce((
          select nullif(trim(c.avatar_url),'') from public.group_codes c
          where c.student_id=st.id and c.active and not coalesce(c.banned,false)
            and nullif(trim(c.avatar_url),'') is not null
          order by c.created_at desc, c.id limit 1
        ), nullif(trim(st.avatar_url),''), ''),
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
revoke all on function public.rasp_groupmates(text,text) from public;
grant execute on function public.rasp_groupmates(text,text) to anon,authenticated;
commit;
