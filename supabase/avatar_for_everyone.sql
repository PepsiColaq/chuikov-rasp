-- Аватар для ЛЮБОГО вошедшего: студент по личному коду, староста, куратор, админ.
--
-- Зачем: клиент брал билет на загрузку через rasp_issue_hw_upload_ticket, а он
-- требует прав старосты (_require_write) — студент получал «Нет прав на эту
-- группу». Плюс _session_avatar читал только group_codes, поэтому фото
-- студента не возвращалось в профиль вообще.
--
-- КАК ЗАПУСКАТЬ: Supabase → SQL Editor → вставить ВЕСЬ файл целиком (Ctrl+A,
-- Ctrl+C из редактора) → Run. Если вставить только кусок, Postgres ответит
-- «syntax error at or near "from"» — это признак обрезанного текста, а не
-- ошибки в SQL.
--
-- Можно выполнять повторно.

-- ── 1. Билет на загрузку аватара для любого вошедшего ─────────────────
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

  -- Папку строит сервер из сессии, а не клиент: иначе можно было бы писать
  -- в чужую папку. «Все группы» и админ — отдельные папки.
  if s.role = 'admin' then
    v_folder := 'avatars_admin';
  elsif s.group_id is null or s.group_id = '__all__' then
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
-- Админ → app_meta; код старосты → group_codes; студент → students.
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
