-- Prevent unauthorized schedule deletion before per-row authorization.
-- Keep the existing group/date replacement semantics for confirmed admin imports.
BEGIN;
CREATE OR REPLACE FUNCTION public.rasp_import_session(p_token text, p_batch text, p_rows jsonb, p_replace boolean DEFAULT true)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  s sessions%rowtype;
  r jsonb;
  v_ok int := 0;
  v_skip int := 0;
  v_batch text := left(coalesce(nullif(trim(p_batch), ''), 'imp_' || encode(gen_random_bytes(4), 'hex')), 40);
  v_id text;
  v_dates date[];
  v_groups text[];
begin
  select * into s from sessions where token = p_token;
  if s.token is null or s.expires_at < now() then
    raise exception 'Нужен вход';
  end if;
  -- Import is an admin-panel operation, never a group/student mutation.
  if s.role is distinct from 'admin' then
    raise exception 'Только администратор может импортировать расписание';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Нет строк для импорта';
  end if;
  if jsonb_array_length(p_rows) = 0 then
    raise exception 'Нет строк для импорта';
  end if;

  -- Validate every row and permission before deleting any old lesson.
  -- Reject the batch rather than deleting lessons for a skipped input row.
  for r in select * from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(r) is distinct from 'object'
       or coalesce(trim(r->>'groupId'), '') = ''
       or coalesce(trim(r->>'subject'), '') = ''
       or coalesce(r->>'date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or coalesce(r->>'start', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
       or (coalesce(r->>'end', '') <> '' and r->>'end' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
       or not exists (select 1 from public.groups g where g.id = r->>'groupId') then
      raise exception 'Некорректная строка расписания; импорт отменён';
    end if;
    perform (r->>'date')::date;
    perform coalesce((r->>'remote')::boolean, false);
    perform public._require_write(p_token, r->>'groupId');
  end loop;

  select array_agg(distinct (x->>'date')::date), array_agg(distinct x->>'groupId')
    into v_dates, v_groups
    from jsonb_array_elements(p_rows) as x
   where coalesce(x->>'date', '') ~ '^\d{4}-\d{2}-\d{2}$';

  if coalesce(p_replace, false) and v_dates is not null then
    delete from public.session_lessons sl
     where sl.on_date = any(v_dates)
       and sl.group_id = any(v_groups);
  end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    v_id := 'sl_' || encode(gen_random_bytes(8), 'hex');
    insert into public.session_lessons(
      id, group_id, on_date, start_time, end_time, subject, teacher, room, kind, remote, batch_id
    ) values (
      v_id,
      r->>'groupId',
      (r->>'date')::date,
      r->>'start',
      coalesce(nullif(r->>'end', ''), r->>'start'),
      left(r->>'subject', 120),
      left(coalesce(r->>'teacher', ''), 80),
      left(coalesce(r->>'room', ''), 32),
      left(coalesce(r->>'kind', ''), 40),
      coalesce((r->>'remote')::boolean, false),
      v_batch
    );
    v_ok := v_ok + 1;
  end loop;

  begin
    insert into audit_log(action, group_id, detail, actor_role)
    values ('session_import', null,
            format('%s пар, пропущено %s, пачка %s', v_ok, v_skip, v_batch), 'admin');
  exception when others then
    null;
  end;

  return json_build_object('imported', v_ok, 'skipped', v_skip, 'batch', v_batch);
end;
$function$;
REVOKE ALL ON FUNCTION public.rasp_import_session(text,text,jsonb,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rasp_import_session(text,text,jsonb,boolean) TO anon, authenticated;
COMMIT;
