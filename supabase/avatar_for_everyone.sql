-- Аватар для ЛЮБОГО вошедшего: студент по личному коду, староста, куратор, админ.
--
-- Проблема, которую лечим:
--   1) Клиент брал билет на загрузку через rasp_issue_hw_upload_ticket, а он
--      требует прав старосты (_require_write). Студент получал «Нет прав на
--      эту группу» и фото не загружалось.
--   2) _session_avatar читал аватар только из group_codes, поэтому фото
--      студента (students.avatar_url) в профиль вообще не возвращалось.
--
-- Что делает файл:
--   • rasp_issue_avatar_ticket — билет на загрузку для любого залогиненного;
--   • _session_avatar — читает students.avatar_url, потом group_codes;
--   • rasp_clear_avatar разрешён куратору;
--   • rasp_session возвращает avatarUrl и для студента.
--
-- Выполни один раз в Supabase → SQL Editor. Можно повторять.

-- Сентинел «все группы» тот же, что в приложении.
create or replace function public.public_all_groups_id()
returns text
language sql
immutable
as $$ select '__all__'::text $$;

grant execute on function public.public_all_groups_id() to anon, authenticated;

-- ── 1. Билет на загрузку аватара для любого вошедшего ─────────────────
-- Папка строится на сервере из сессии, а не приходит от клиента: иначе любой
-- мог бы писать в чужую папку. Для «Все группы» — отдельная папка avatars_all.
create or replace function public.rasp_issue_avatar_ticket(
  p_token text,
  p_ext text
)
returns json
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  s sessions%rowtype;
  v_on boolean;
  v_ext text;
  v_id text;
  v_folder text;
  v_path text;
  v_bucket text := 'hw-files';
begin
  select * into s from sessions where token = p_token;
  if s.token is null or s.expires_at < now() then
    raise exception 'Сначала войди';
  end if;

  -- Kill-switch: при закрытом сайте фото тоже не меняем (кроме админа).
  if s.role <> 'admin' then
    select coalesce(site_enabled, true) into v_on from app_meta where id = 'main';
    if v_on is distinct from true then
      raise exception 'Сайт временно закрыт';
    end if;
  end if;

  v_ext := lower(trim(both from coalesce(p_ext, '')));
  v_ext := regexp_replace(v_ext, '[^a-z0-9]', '', 'g');
  if v_ext in ('jpeg', 'jpg') then v_ext := 'jpg'; end if;
  if v_ext not in ('jpg', 'png', 'webp') then
    raise exception 'Нужен JPEG, PNG или WebP';
  end if;

  -- Чистим просроченные билеты, чтобы таблица не пухла.
  delete from public.hw_upload_tickets
  where expires_at < now() - interval '1 day'
     or (used = true and created_at < now() - interval '1 day');

  -- Папка: группа -> безопасный слаг; «Все группы» и админ — отдельно.
  if s.role = 'admin' then
    v_folder := 'avatars_admin';
  elsif s.group_id is null or s.group_id = public_all_groups_id() then
    v_folder := 'avatars_all';
  else
    v_folder := 'avatars_' || left(nullif(regexp_replace(s.group_id, '[^a-zA-Z0-9_]+', '', 'g'), ''), 40);
  end if;

  v_id := encode(gen_random_bytes(16), 'hex');
  v_path := v_folder || '/' || v_id || '.' || v_ext;

  insert into public.hw_upload_tickets (id, group_id, bucket_id, object_path, expires_at)
  values (v_id, coalesce(s.group_id, 'admin'), v_bucket, v_path, now() + interval '10 minutes');

  return json_build_object(
    'ticketId', v_id,
    'bucket', v_bucket,
    'path', v_path,
    'expiresAt', (now() + interval '10 minutes')
  );
end;
$$;

revoke all on function public.rasp_issue_avatar_ticket(text, text) from public;
grant execute on function public.rasp_issue_avatar_ticket(text, text) to anon, authenticated;

-- ── 2. Аватар в профиле: студент тоже ────────────────────────────────
-- Раньше смотрели только group_codes. Теперь: админ -> app_meta,
-- код старосты -> group_codes, студент -> students.avatar_url.
create or replace function public._session_avatar(s sessions)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v text;
begin
  if s.role = 'admin' then
    select nullif(trim(admin_avatar_url), '') into v from app_meta where id = 'main';
    return v;
  end if;
  if s.code_id is not null then
    select nullif(trim(avatar_url), '') into v
    from group_codes where id = s.code_id and active;
    if v is not null then return v; end if;
  end if;
  if s.code_id is not null then
    select nullif(trim(avatar_url), '') into v
    from students where id = s.code_id;
    if v is not null then return v; end if;
  end if;
  return null;
end;
$$;

-- ── 3. Сброс фото: куратору тоже можно ───────────────────────────────
create or replace function public.rasp_clear_avatar(p_token text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  s sessions%rowtype;
  v_is_code boolean;
begin
  select * into s from sessions where token = p_token and expires_at > now();
  if s.token is null then raise exception 'Сначала войди'; end if;

  if s.role = 'admin' then
    update app_meta set admin_avatar_url = null where id = 'main';
    update homework set author_avatar_url = null
      where author_code_id = 'admin'
         or (coalesce(author_code_id, '') = '' and author_label = 'admin');
  elsif s.code_id is not null then
    select exists (select 1 from group_codes where id = s.code_id) into v_is_code;
    if v_is_code then
      update group_codes set avatar_url = null where id = s.code_id;
    else
      update students set avatar_url = null where id = s.code_id;
    end if;
    update homework set author_avatar_url = null where author_code_id = s.code_id;
  else
    raise exception 'Нет прав';
  end if;

  insert into audit_log(action, group_id, detail, by_role)
    values ('avatar_clear', s.group_id, coalesce(s.code_id, 'admin'), s.role);
end;
$$;

grant execute on function public.rasp_clear_avatar(text) to anon, authenticated;

-- ── 4. Админ может посмотреть фото студента (нужно для списков) ──────
create or replace function public.rasp_student_avatar(p_student_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select nullif(trim(avatar_url), '') from public.students where id = p_student_id;
$$;

grant execute on function public.rasp_student_avatar(text) to anon, authenticated;
