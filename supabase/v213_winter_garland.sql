-- Separate admin-controlled seasonal garland; existing snow, roles and data are unchanged.
-- Default on for the requested festive rollout; the admin can turn it off independently.
alter table public.app_meta add column if not exists winter_garland_enabled boolean not null default true;

create or replace function public.rasp_public_meta()
returns json
language sql
security definer
set search_path = public, extensions
as $$
  select json_build_object(
    'semesterLabel', semester_label,
    'siteEnabled', coalesce(site_enabled, true),
    'closedMessage', coalesce(
      nullif(trim(site_closed_message), ''),
      'Сайт временно закрыт. Зайдите позже.'
    ),
    'homeNoLessonsText', coalesce(home_no_lessons_text, ''),
    'homeNoLessonsUntil', home_no_lessons_until,
    'formationAutofill', coalesce(formation_autofill, false),
    'formationAutofillMinutes', coalesce(formation_autofill_minutes, 15),
    'formationAutofillNeedsMarks', coalesce(formation_autofill_needs_marks, true),
    'formationFaculties', coalesce(formation_faculties, array['ПД', 'МЧС']),
    'sessionStart', session_start,
    'sessionEnd', session_end,
    'sessionLabel', coalesce(session_label, ''),
    'winterSnowEnabled', coalesce(winter_snow_enabled, false),
    'winterGarlandEnabled', coalesce(winter_garland_enabled, false)
  )
  from app_meta
  where id = 'main';
$$;

grant execute on function public.rasp_public_meta() to anon, authenticated;

-- ── 3. Запись настроек: только админ ────────────────────────────────────
create or replace function public.rasp_set_app_settings(p_token text, p_patch jsonb)
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  s sessions%rowtype;
  v_text text;
  v_until timestamptz;
begin
  select * into s from sessions where token = p_token;
  if s.token is null or s.expires_at < now() then
    raise exception 'Нужен вход админа';
  end if;
  if s.role <> 'admin' then
    raise exception 'Только админ меняет настройки сайта';
  end if;

  v_text := left(coalesce(p_patch->>'homeNoLessonsText', ''), 120);

  if p_patch ? 'homeNoLessonsUntil' then
    if coalesce(p_patch->>'homeNoLessonsUntil', '') = '' then
      v_until := null;
    else
      v_until := (p_patch->>'homeNoLessonsUntil')::timestamptz;
    end if;
  end if;

  update public.app_meta set
    winter_garland_enabled =
      case when p_patch ? 'winterGarlandEnabled'
        then coalesce((p_patch->>'winterGarlandEnabled')::boolean, false)
        else winter_garland_enabled end,
    winter_snow_enabled =
      case when p_patch ? 'winterSnowEnabled'
        then coalesce((p_patch->>'winterSnowEnabled')::boolean, false)
        else winter_snow_enabled end,
    home_no_lessons_text =
      case when p_patch ? 'homeNoLessonsText' then v_text else home_no_lessons_text end,
    home_no_lessons_until =
      case when p_patch ? 'homeNoLessonsUntil' then v_until else home_no_lessons_until end,
    formation_autofill =
      case when p_patch ? 'formationAutofill'
        then coalesce((p_patch->>'formationAutofill')::boolean, false)
        else formation_autofill end,
    formation_autofill_minutes =
      case when p_patch ? 'formationAutofillMinutes'
        then greatest(0, least(120, coalesce((p_patch->>'formationAutofillMinutes')::int, 15)))
        else formation_autofill_minutes end,
    formation_autofill_needs_marks =
      case when p_patch ? 'formationAutofillNeedsMarks'
        then coalesce((p_patch->>'formationAutofillNeedsMarks')::boolean, true)
        else formation_autofill_needs_marks end,
    formation_faculties =
      case when p_patch ? 'formationFaculties'
        then coalesce(
          (select array_agg(upper(trim(x)))
             from jsonb_array_elements_text(p_patch->'formationFaculties') as x
            where trim(x) <> ''),
          array['ПД', 'МЧС'])
        else formation_faculties end,
    session_start =
      case when p_patch ? 'sessionStart'
        then nullif(p_patch->>'sessionStart', '')::date
        else session_start end,
    session_end =
      case when p_patch ? 'sessionEnd'
        then nullif(p_patch->>'sessionEnd', '')::date
        else session_end end,
    session_label =
      case when p_patch ? 'sessionLabel'
        then left(coalesce(p_patch->>'sessionLabel', ''), 60)
        else session_label end
  where id = 'main';

  begin
    insert into audit_log(action, group_id, detail, actor_role)
    values ('app_settings', null, left(p_patch::text, 120), 'admin');
  exception when others then
    null;
  end;

  return public.rasp_public_meta();
end;
$$;

revoke all on function public.rasp_set_app_settings(text, jsonb) from public;
grant execute on function public.rasp_set_app_settings(text, jsonb) to anon, authenticated;
