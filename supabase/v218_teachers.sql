-- Teacher accounts are isolated from general group/admin sessions.
-- New tables contain only hashed credentials. No existing records are changed.
BEGIN;
CREATE TABLE IF NOT EXISTS public.teacher_accounts (
  id text PRIMARY KEY, label text NOT NULL, alias_key text NOT NULL UNIQUE,
  code_hash text UNIQUE, active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.teacher_permissions (
  teacher_id text NOT NULL REFERENCES public.teacher_accounts(id) ON DELETE CASCADE,
  group_id text NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  subject_key text NOT NULL, subject_label text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('schedule','manual')),
  PRIMARY KEY(teacher_id,group_id,subject_key)
);
CREATE TABLE IF NOT EXISTS public.teacher_sessions (
  token_hash text PRIMARY KEY, teacher_id text NOT NULL REFERENCES public.teacher_accounts(id) ON DELETE CASCADE,
  visitor_id text NOT NULL DEFAULT '', expires_at timestamptz NOT NULL
);
ALTER TABLE public.teacher_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teacher_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teacher_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.teacher_accounts,public.teacher_permissions,public.teacher_sessions FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public._teacher_key(v text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO pg_catalog AS $$
 SELECT lower(regexp_replace(trim(coalesce(v,'')),'\s+',' ','g'))
$$;
-- Normalize only teacher aliases; subjects retain their own exact textual identity.
CREATE OR REPLACE FUNCTION public._teacher_alias(v text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path TO pg_catalog AS $$
DECLARE p text[]; k text;
BEGIN
 p:=regexp_split_to_array(trim(regexp_replace(translate(lower(coalesce(v,'')),'ё,.','е  '),'\s+',' ','g')),' ');
 IF coalesce(p[1],'')='' THEN RETURN ''; END IF;
 k:=p[1];
 IF cardinality(p)>=3 THEN k:=k||' '||left(p[2],1)||left(p[3],1);
 ELSIF cardinality(p)=2 THEN k:=k||' '||CASE WHEN length(p[2])<=2 THEN p[2] ELSE left(p[2],1) END;
 END IF;
 -- Known exact corrections already used by the existing teacher directory.
 RETURN CASE k WHEN 'басхакова св' THEN 'баскакова св' WHEN 'мишенева оо' THEN 'мишенева оа' WHEN 'тимченкова ап' THEN 'тимченкова сп' ELSE k END;
END $$;
CREATE OR REPLACE FUNCTION public._teacher_reference() RETURNS TABLE(alias_key text,label text)
LANGUAGE sql IMMUTABLE SET search_path TO pg_catalog,public AS $$
 SELECT public._teacher_alias(v.label),v.label FROM (VALUES
  ('Базыль Артем Владимирович'),
  ('Балова Наталья Александровна'),
  ('Баскакова Светлана Валерьевна'),
  ('Батриев Алексей Маратович'),
  ('Батурин Евгений Валерьевич'),
  ('Галахова Наталья Алексеевна'),
  ('Гербова Герль Мунраевна'),
  ('Головятенко Андрей Юрьевич'),
  ('Грузинов Сергей Игоревич'),
  ('Гусев Виктор Александрович'),
  ('Жарова Екатерина Александровна'),
  ('Зволев Николай Павлович'),
  ('Калинин Владимир Викторович'),
  ('Кащеев Вячеслав Алексеевич'),
  ('Кизеева Мария Владимировна'),
  ('Костин Алексей Владимирович'),
  ('Крупнова Анна Алексеевна'),
  ('Кузнецова Лариса Михайловна'),
  ('Лебедев Андрей Владимирович'),
  ('Лобасова Тамара Алексеевна'),
  ('Маглиев Эренцен Бадмаевич'),
  ('Магомедова Наида Габибулаевна'),
  ('Маркелов Сергей Николаевич'),
  ('Михайлов Сергей Александрович'),
  ('Мишенёва Ольга Анатольевна'),
  ('Петросян Наталья Николаевна'),
  ('Силаев Алексей Викторович'),
  ('Смирнов Алексей Евгеньевич'),
  ('Стариков Константин Сергеевич'),
  ('Степанов Сергей Иванович'),
  ('Тимченкова Снежанна Петровна'),
  ('Финогенова Ольга Олеговна'),
  ('Фирсова Алена Алексеевна'),
  ('Ходова Светлана Ярославна'),
  ('Чекменев Эдуард Александрович'),
  ('Чуприс Сергей Николаевич'),
  ('Чурикова Елена Владимировна'),
  ('Шагиморданова Фатима Юрьевна')
 ) v(label)
$$;
CREATE OR REPLACE FUNCTION public._teacher_token_hash(v text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path TO pg_catalog,extensions AS $$
 SELECT encode(extensions.digest(coalesce(v,''),'sha256'),'hex')
$$;
CREATE OR REPLACE FUNCTION public._teacher_admin(p_token text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public,extensions AS $$
BEGIN
 IF NOT EXISTS(select 1 from public.sessions s where s.token=p_token and s.role='admin' and s.expires_at>now()) THEN
  RAISE EXCEPTION 'Требуется вход администратора';
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public._teacher_require(p_token text) RETURNS public.teacher_accounts
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public,extensions AS $$
DECLARE a public.teacher_accounts%rowtype;
BEGIN
 SELECT t.* INTO a FROM public.teacher_sessions s JOIN public.teacher_accounts t ON t.id=s.teacher_id
 WHERE s.token_hash=public._teacher_token_hash(p_token) AND s.expires_at>now()
   AND t.active AND t.code_hash IS NOT NULL
   AND NOT EXISTS(select 1 from public.device_bans b where b.active and b.visitor_id=s.visitor_id and length(s.visitor_id)>=8);
 IF a.id IS NULL THEN RAISE EXCEPTION 'Требуется вход преподавателя'; END IF;
 IF NOT coalesce((select site_enabled from public.app_meta where id='main'),true) THEN RAISE EXCEPTION 'Сайт временно закрыт'; END IF;
 RETURN a;
END $$;
CREATE OR REPLACE FUNCTION public._teacher_catalog()
RETURNS TABLE(alias_key text,teacher text,group_id text,group_name text,subject_key text,subject text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
 SELECT public._teacher_alias(x.teacher), min(regexp_replace(trim(x.teacher),',$','.')), x.group_id,g.name,
        public._teacher_key(x.subject),min(trim(x.subject))
 FROM (
  SELECT teacher,subject,group_id FROM public.lessons
  UNION ALL SELECT teacher,subject,group_id FROM public.session_lessons
 ) x JOIN public.groups g ON g.id=x.group_id AND g.active
 WHERE public._teacher_alias(x.teacher)<>'' AND public._teacher_key(x.subject)<>''
 GROUP BY public._teacher_alias(x.teacher),x.group_id,g.name,public._teacher_key(x.subject)
$$;
CREATE OR REPLACE FUNCTION public._teacher_sync(p_id text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
 INSERT INTO public.teacher_permissions(teacher_id,group_id,subject_key,subject_label,mode)
 SELECT t.id,c.group_id,c.subject_key,c.subject,'schedule'
 FROM public.teacher_accounts t JOIN public._teacher_catalog() c ON c.alias_key=t.alias_key
 WHERE t.id=p_id ON CONFLICT DO NOTHING
$$;
CREATE OR REPLACE FUNCTION public.rasp_teacher_admin_directory(p_token text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
BEGIN
 PERFORM public._teacher_admin(p_token);
 RETURN coalesce((
 WITH c AS MATERIALIZED (SELECT * FROM public._teacher_catalog()),
 names AS (SELECT DISTINCT ON (alias_key) alias_key,label FROM (
  SELECT alias_key,label,0 AS priority FROM public._teacher_reference()
  UNION ALL SELECT alias_key,min(teacher),1 FROM c GROUP BY alias_key
  UNION ALL SELECT t.alias_key,t.label,2 FROM public.teacher_accounts t
 ) v ORDER BY alias_key,priority)
 SELECT json_agg(json_build_object(
   'id',t.id,'aliasKey',n.alias_key,'label',coalesce(t.label,n.label),'hasCode',coalesce(t.active AND t.code_hash IS NOT NULL,false),
   'suggested',coalesce((select json_agg(json_build_object('groupId',x.group_id,'groupName',x.group_name,'subject',x.subject,'subjectKey',x.subject_key) ORDER BY x.group_name,x.subject) from c x where x.alias_key=n.alias_key),'[]'::json),
   'scope',coalesce((select json_agg(json_build_object('groupId',p.group_id,'groupName',g.name,'subject',p.subject_label,'subjectKey',p.subject_key,'mode',p.mode) ORDER BY g.name,p.subject_label)
      from public.teacher_permissions p join public.groups g on g.id=p.group_id where p.teacher_id=t.id),'[]'::json)
 ) ORDER BY coalesce(t.label,n.label)) FROM names n LEFT JOIN public.teacher_accounts t ON t.alias_key=n.alias_key
 ),'[]'::json);
END $$;

CREATE OR REPLACE FUNCTION public.rasp_teacher_admin_add(p_token text,p_label text,p_alias text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public,extensions AS $$
DECLARE v_id text;
BEGIN
 PERFORM public._teacher_admin(p_token);
 IF length(trim(coalesce(p_label,''))) NOT BETWEEN 3 AND 100 OR length(trim(coalesce(p_alias,''))) NOT BETWEEN 2 AND 100 THEN RAISE EXCEPTION 'Укажите ФИО и имя из расписания'; END IF;
 INSERT INTO public.teacher_accounts(id,label,alias_key) VALUES('t_'||encode(extensions.gen_random_bytes(12),'hex'),trim(p_label),public._teacher_alias(p_alias))
 ON CONFLICT(alias_key) DO NOTHING RETURNING id INTO v_id;
 IF v_id IS NULL THEN RAISE EXCEPTION 'Такой преподаватель уже добавлен'; END IF;
 PERFORM public._teacher_sync(v_id);
 RETURN json_build_object('id',v_id);
END $$;

CREATE OR REPLACE FUNCTION public.rasp_teacher_admin_issue(p_token text,p_alias text,p_label text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public,extensions AS $$
DECLARE t public.teacher_accounts%rowtype; code text; h text; v_id text;
BEGIN
 PERFORM public._teacher_admin(p_token);
 SELECT * INTO t FROM public.teacher_accounts WHERE alias_key=public._teacher_alias(p_alias) FOR UPDATE;
 IF t.id IS NULL THEN
  IF NOT EXISTS(select 1 from public._teacher_catalog() where alias_key=public._teacher_alias(p_alias)) AND NOT EXISTS(select 1 from public._teacher_reference() where alias_key=public._teacher_alias(p_alias)) THEN RAISE EXCEPTION 'Сначала добавьте преподавателя'; END IF;
  INSERT INTO public.teacher_accounts(id,label,alias_key) VALUES('t_'||encode(extensions.gen_random_bytes(12),'hex'),left(trim(p_label),100),public._teacher_alias(p_alias))
   ON CONFLICT(alias_key) DO NOTHING;
  SELECT * INTO t FROM public.teacher_accounts WHERE alias_key=public._teacher_alias(p_alias) FOR UPDATE;
  PERFORM public._teacher_sync(t.id);
 END IF;
 LOOP
  code:='TEACH-'||upper(encode(extensions.gen_random_bytes(12),'hex')); h:=public.hash_access_code(code);
  EXIT WHEN NOT EXISTS(select 1 from public.teacher_accounts where code_hash=h)
    AND NOT EXISTS(select 1 from public.students where code_hash=h)
    AND NOT EXISTS(select 1 from public.group_codes where code_hash=h)
    AND NOT EXISTS(select 1 from public.curators where code_hash=h)
    AND NOT EXISTS(select 1 from public.admin_codes where code_hash=h)
    AND NOT EXISTS(select 1 from public.app_meta where admin_code_hash=h);
 END LOOP;
 UPDATE public.teacher_accounts SET code_hash=h,active=true WHERE id=t.id;
 DELETE FROM public.teacher_sessions WHERE teacher_id=t.id;
 PERFORM public._write_audit('teacher_code_issue',null,'teacher='||t.id,'admin','');
 RETURN json_build_object('id',t.id,'code',code);
END $$;

CREATE OR REPLACE FUNCTION public.rasp_teacher_admin_rename(p_token text,p_teacher_id text,p_label text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
BEGIN
 PERFORM public._teacher_admin(p_token);
 IF length(trim(coalesce(p_label,''))) NOT BETWEEN 3 AND 100 THEN RAISE EXCEPTION 'Укажите ФИО преподавателя'; END IF;
 UPDATE public.teacher_accounts SET label=trim(p_label) WHERE id=p_teacher_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Преподаватель не найден'; END IF;
 PERFORM public._write_audit('teacher_rename',null,'teacher='||p_teacher_id,'admin','');
 RETURN json_build_object('ok',true);
END $$;

CREATE OR REPLACE FUNCTION public.rasp_teacher_admin_revoke(p_token text,p_teacher_id text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
BEGIN
 PERFORM public._teacher_admin(p_token);
 UPDATE public.teacher_accounts SET active=false,code_hash=null WHERE id=p_teacher_id;
 DELETE FROM public.teacher_sessions WHERE teacher_id=p_teacher_id;
 PERFORM public._write_audit('teacher_code_revoke',null,'teacher='||p_teacher_id,'admin','');
 RETURN json_build_object('ok',true);
END $$;
CREATE OR REPLACE FUNCTION public.rasp_teacher_admin_sync(p_token text,p_teacher_id text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
BEGIN PERFORM public._teacher_admin(p_token); PERFORM public._teacher_sync(p_teacher_id); RETURN json_build_object('ok',true); END $$;

CREATE OR REPLACE FUNCTION public.rasp_teacher_admin_scope(p_token text,p_teacher_id text,p_group_id text,p_subject text,p_mode text,p_on boolean) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
DECLARE t public.teacher_accounts%rowtype; k text:=public._teacher_key(p_subject);
BEGIN
 PERFORM public._teacher_admin(p_token);
 SELECT * INTO t FROM public.teacher_accounts WHERE id=p_teacher_id;
 IF t.id IS NULL THEN RAISE EXCEPTION 'Преподаватель не найден'; END IF;
 IF p_on IS NOT TRUE THEN DELETE FROM public.teacher_permissions WHERE teacher_id=t.id AND group_id=p_group_id AND subject_key=k; PERFORM public._write_audit('teacher_scope_revoke',p_group_id,'teacher='||t.id||'; subject='||left(coalesce(p_subject,''),120),'admin',''); RETURN json_build_object('ok',true); END IF;
 IF p_mode NOT IN ('manual','schedule') OR p_mode IS NULL THEN RAISE EXCEPTION 'Неверный тип доступа'; END IF;
 IF NOT EXISTS(select 1 from public.groups where id=p_group_id and active) THEN RAISE EXCEPTION 'Группа не найдена'; END IF;
 IF p_mode='schedule' AND NOT EXISTS(select 1 from public._teacher_catalog() where alias_key=t.alias_key and group_id=p_group_id and subject_key=k) THEN RAISE EXCEPTION 'Нет такого назначения в расписании'; END IF;
 IF NOT EXISTS(select 1 from public.lessons where group_id=p_group_id and public._teacher_key(subject)=k UNION ALL select 1 from public.session_lessons where group_id=p_group_id and public._teacher_key(subject)=k) THEN RAISE EXCEPTION 'Нет такого предмета у группы'; END IF;
 INSERT INTO public.teacher_permissions(teacher_id,group_id,subject_key,subject_label,mode) VALUES(t.id,p_group_id,k,left(trim(p_subject),120),p_mode)
 ON CONFLICT(teacher_id,group_id,subject_key) DO UPDATE SET mode=excluded.mode,subject_label=excluded.subject_label;
 PERFORM public._write_audit('teacher_scope_grant',p_group_id,'teacher='||t.id||'; subject='||left(coalesce(p_subject,''),120)||'; mode='||p_mode,'admin','');
 RETURN json_build_object('ok',true);
END $$;

CREATE OR REPLACE FUNCTION public.rasp_teacher_login(p_code text,p_visitor_id text DEFAULT NULL) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public,extensions AS $$
DECLARE t public.teacher_accounts%rowtype; h text; tok text; vid text:=left(regexp_replace(trim(coalesce(p_visitor_id,'')),'[^a-zA-Z0-9_-]','','g'),64); exp timestamptz:=now()+interval '30 days';
BEGIN
 IF NOT coalesce((select site_enabled from public.app_meta where id='main'),true) THEN RETURN json_build_object('error','Сайт временно закрыт','noFallback',true); END IF;
 IF length(vid)<8 THEN RETURN json_build_object('error','Не удалось определить устройство','noFallback',true); END IF;
 IF length(vid)>=8 AND EXISTS(select 1 from public.device_bans where visitor_id=vid and active) THEN RETURN json_build_object('error','Доступ с этого устройства закрыт.','noFallback',true); END IF;
 h:=public.hash_access_code(upper(trim(coalesce(p_code,''))));
 PERFORM public._rasp_login_check(h,vid);
 SELECT * INTO t FROM public.teacher_accounts WHERE code_hash=h AND active;
 IF t.id IS NULL THEN PERFORM public._rasp_login_failure(h,vid); RETURN json_build_object('error','Неверный код преподавателя','noFallback',true); END IF;
 PERFORM public._rasp_login_success(h);
 tok:=encode(extensions.gen_random_bytes(32),'hex');
 INSERT INTO public.teacher_sessions VALUES(public._teacher_token_hash(tok),t.id,vid,exp);
 PERFORM public._write_audit('login_teacher',null,'teacher='||t.id,'teacher',vid);
 RETURN json_build_object('token',tok,'role','teacher','codeId',t.id,'label',t.label,'roleTitle','Преподаватель',
 'groupId',(select group_id from public.teacher_permissions where teacher_id=t.id order by group_id limit 1),'expiresAt',extract(epoch from exp)*1000);
END $$;
CREATE OR REPLACE FUNCTION public.rasp_teacher_session(p_token text,p_visitor_id text DEFAULT NULL) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
DECLARE t public.teacher_accounts%rowtype; exp timestamptz;
BEGIN
 BEGIN t:=public._teacher_require(p_token); EXCEPTION WHEN OTHERS THEN RETURN NULL; END;
 IF length(coalesce(p_visitor_id,''))>=8 AND EXISTS(select 1 from public.device_bans where visitor_id=p_visitor_id and active) THEN RETURN NULL; END IF;
 SELECT expires_at INTO exp FROM public.teacher_sessions WHERE token_hash=public._teacher_token_hash(p_token);
 RETURN json_build_object('token',p_token,'role','teacher','codeId',t.id,'label',t.label,'roleTitle','Преподаватель','groupId',(select group_id from public.teacher_permissions where teacher_id=t.id order by group_id limit 1),'expiresAt',extract(epoch from exp)*1000);
END $$;
CREATE OR REPLACE FUNCTION public.rasp_teacher_logout(p_token text) RETURNS json
LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
 WITH d AS (DELETE FROM public.teacher_sessions WHERE token_hash=public._teacher_token_hash(p_token) RETURNING token_hash) SELECT json_build_object('ok',true)
$$;

-- A lesson is valid only on its real calendar day. Session dates and their
-- intervening gaps suppress repeating semester lessons; changed subjects and
-- cancellations are excluded rather than guessing the replacement teacher.
CREATE OR REPLACE FUNCTION public._teacher_slots(p_id text,p_date date)
RETURNS TABLE(lesson_id text,group_id text,group_name text,subject text,teacher text,slot_start text,slot_end text,room text,kind text,remote boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
 WITH ranges AS (SELECT group_id,min(on_date) AS lo,max(on_date) AS hi FROM public.session_lessons GROUP BY group_id),
 slots AS (
  SELECT l.id,l.group_id,l.subject,l.teacher,l.start_time,l.end_time,l.room,l.remote,''::text AS kind FROM public.lessons l
   LEFT JOIN ranges r ON r.group_id=l.group_id
   WHERE l.day=extract(isodow from p_date)::int AND l.day BETWEEN 1 AND 6
   AND (r.lo IS NULL OR p_date<r.lo OR p_date>r.hi)
  UNION ALL SELECT s.id,s.group_id,s.subject,s.teacher,s.start_time,s.end_time,s.room,s.remote,s.kind FROM public.session_lessons s WHERE s.on_date=p_date
 )
 SELECT DISTINCT l.id,l.group_id,g.name,l.subject,l.teacher,l.start_time,coalesce(nullif(l.end_time,''),l.start_time),
   coalesce(o.new_room,l.room),coalesce(l.kind,''),coalesce(l.remote,false)
 FROM slots l JOIN public.groups g ON g.id=l.group_id AND g.active
 JOIN public.teacher_permissions p ON p.group_id=l.group_id AND p.subject_key=public._teacher_key(l.subject) AND p.teacher_id=p_id
 JOIN public.teacher_accounts t ON t.id=p.teacher_id AND t.active
 LEFT JOIN LATERAL (SELECT ov.type,ov.new_subject,ov.new_room FROM public.overrides ov WHERE ov.group_id=l.group_id AND ov.lesson_id=l.id AND ov.on_date=p_date ORDER BY ov.id LIMIT 1) o ON true
 WHERE (p.mode='manual' OR public._teacher_alias(l.teacher)=t.alias_key)
   AND coalesce(o.type,'')<>'cancelled'
   AND (coalesce(trim(o.new_subject),'')='' OR public._teacher_key(o.new_subject)=public._teacher_key(l.subject))
   AND p_date BETWEEN ((now() AT TIME ZONE 'Europe/Moscow')::date-365) AND ((now() AT TIME ZONE 'Europe/Moscow')::date+90)
$$;
CREATE OR REPLACE FUNCTION public._teacher_slot(p_id text,p_date date,p_lesson_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
DECLARE v jsonb;
BEGIN
 SELECT to_jsonb(s) INTO v FROM public._teacher_slots(p_id,p_date) s WHERE lesson_id=p_lesson_id;
 IF v IS NULL THEN RAISE EXCEPTION 'Нет доступа к этому занятию'; END IF;
 RETURN v;
END $$;
CREATE OR REPLACE FUNCTION public.rasp_teacher_lessons(p_token text,p_date date) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
DECLARE t public.teacher_accounts%rowtype;
BEGIN t:=public._teacher_require(p_token); RETURN coalesce((SELECT json_agg(row_to_json(s) ORDER BY s.slot_start,s.group_name) FROM public._teacher_slots(t.id,p_date) s),'[]'::json); END $$;
CREATE OR REPLACE FUNCTION public.rasp_teacher_journal(p_token text,p_date date,p_lesson_id text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
DECLARE t public.teacher_accounts%rowtype; l jsonb;
BEGIN
 t:=public._teacher_require(p_token);l:=public._teacher_slot(t.id,p_date,p_lesson_id);
 RETURN json_build_object('lesson',l,'students',coalesce((SELECT json_agg(json_build_object('id',st.id,'fullName',st.full_name,
 'attendance',coalesce((select jm.attendance from public.journal_marks jm where jm.student_id=st.id AND jm.group_id=l->>'group_id' AND jm.on_date=p_date AND jm.slot_start=l->>'slot_start' AND jm.slot_end=l->>'slot_end' AND public._teacher_key(jm.subject)=public._teacher_key(l->>'subject') limit 1),''),
 'grades',coalesce((select json_agg(json_build_object('id',jg.id,'value',jg.value,'kind',jg.kind,'comment',jg.comment,'mine',jg.author_code_id=t.id) ORDER BY jg.created_at) from public.journal_grades jg where jg.student_id=st.id AND jg.group_id=l->>'group_id' AND jg.on_date=p_date AND jg.slot_start=l->>'slot_start' AND jg.slot_end=l->>'slot_end' AND public._teacher_key(jg.subject)=public._teacher_key(l->>'subject')),'[]'::json)) ORDER BY st.sort_order,st.full_name)
 FROM public.students st WHERE st.group_id=l->>'group_id' AND st.active),'[]'::json));
END $$;

CREATE OR REPLACE FUNCTION public.rasp_teacher_grade_add(p_token text,p_date date,p_lesson_id text,p_student_id text,p_value integer,p_kind text,p_comment text,p_request_id text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public,extensions AS $$
DECLARE t public.teacher_accounts%rowtype; l jsonb; gid text;
BEGIN
 t:=public._teacher_require(p_token);l:=public._teacher_slot(t.id,p_date,p_lesson_id);
 IF p_date>(now() AT TIME ZONE 'Europe/Moscow')::date THEN RAISE EXCEPTION 'Нельзя выставить отметку за будущую дату'; END IF;
 IF NOT EXISTS(select 1 from public.students where id=p_student_id and group_id=l->>'group_id' and active) THEN RAISE EXCEPTION 'Студент не входит в эту группу'; END IF;
 IF p_value IS NULL OR p_value NOT BETWEEN 2 AND 5 OR coalesce(p_kind,'') NOT IN ('answer','test','independent','project','oral','other') THEN RAISE EXCEPTION 'Неверная оценка или тип работы'; END IF;
 IF coalesce(p_request_id,'') !~ '^[a-fA-F0-9-]{32,36}$' THEN RAISE EXCEPTION 'Неверный идентификатор запроса'; END IF;
 gid:='tg_'||lower(replace(p_request_id,'-',''));
 INSERT INTO public.journal_grades(id,group_id,student_id,on_date,lesson_id,slot_start,slot_end,subject,value,kind,comment,author_label,author_code_id)
 VALUES(gid,l->>'group_id',p_student_id,p_date,p_lesson_id,l->>'slot_start',l->>'slot_end',l->>'subject',p_value,p_kind,left(coalesce(p_comment,''),300),t.label,t.id)
 ON CONFLICT(id) DO NOTHING;
 IF NOT EXISTS(select 1 from public.journal_grades where id=gid AND author_code_id=t.id AND student_id=p_student_id AND on_date=p_date AND lesson_id=p_lesson_id AND value=p_value) THEN RAISE EXCEPTION 'Конфликт сохранения оценки'; END IF;
 RETURN json_build_object('id',gid,'value',p_value);
END $$;
CREATE OR REPLACE FUNCTION public.rasp_teacher_mark(p_token text,p_date date,p_lesson_id text,p_student_id text,p_attendance text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public,extensions AS $$
DECLARE t public.teacher_accounts%rowtype; l jsonb; v_count integer;
BEGIN
 t:=public._teacher_require(p_token);l:=public._teacher_slot(t.id,p_date,p_lesson_id);
 IF p_date>(now() AT TIME ZONE 'Europe/Moscow')::date THEN RAISE EXCEPTION 'Нельзя выставить отметку за будущую дату'; END IF;
 IF NOT EXISTS(select 1 from public.students where id=p_student_id and group_id=l->>'group_id' and active) THEN RAISE EXCEPTION 'Студент не входит в эту группу'; END IF;
 IF coalesce(p_attendance,'?') NOT IN ('present','absent','sick','duty','event','excused','') THEN RAISE EXCEPTION 'Неверная отметка'; END IF;
 INSERT INTO public.journal_marks(id,group_id,student_id,on_date,lesson_id,slot_start,slot_end,subject,attendance,comment,author_label,author_code_id)
 VALUES('tm_'||encode(extensions.gen_random_bytes(12),'hex'),l->>'group_id',p_student_id,p_date,p_lesson_id,l->>'slot_start',l->>'slot_end',l->>'subject',p_attendance,'',t.label,t.id)
 ON CONFLICT(student_id,on_date,slot_start,slot_end) DO UPDATE SET attendance=excluded.attendance,author_label=excluded.author_label,author_code_id=excluded.author_code_id,updated_at=now()
 WHERE journal_marks.group_id=excluded.group_id AND public._teacher_key(journal_marks.subject)=public._teacher_key(excluded.subject);
 GET DIAGNOSTICS v_count=ROW_COUNT;
 IF v_count=0 THEN RAISE EXCEPTION 'Отметка относится к другому предмету. Обратитесь к администратору'; END IF;
 RETURN json_build_object('ok',true);
END $$;
CREATE OR REPLACE FUNCTION public.rasp_teacher_grade_delete(p_token text,p_grade_id text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
DECLARE t public.teacher_accounts%rowtype; g public.journal_grades%rowtype; l jsonb;
BEGIN
 t:=public._teacher_require(p_token);
 SELECT * INTO g FROM public.journal_grades WHERE id=p_grade_id AND author_code_id=t.id FOR UPDATE;
 IF g.id IS NULL THEN RAISE EXCEPTION 'Можно удалить только свою оценку'; END IF;
 l:=public._teacher_slot(t.id,g.on_date,g.lesson_id);
 IF g.group_id<>l->>'group_id' OR public._teacher_key(g.subject)<>public._teacher_key(l->>'subject') THEN RAISE EXCEPTION 'Нет доступа к оценке'; END IF;
 DELETE FROM public.journal_grades WHERE id=g.id AND author_code_id=t.id;
 RETURN json_build_object('ok',true);
END $$;

-- Only the intentional RPC entry points may be executed by the API roles.
DO $$
DECLARE f record;
BEGIN
 FOR f IN SELECT p.oid::regprocedure AS sig,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND (left(p.proname,9)='_teacher_' OR left(p.proname,13)='rasp_teacher_') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated',f.sig);
  IF left(f.proname,13)='rasp_teacher_' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated',f.sig); END IF;
 END LOOP;
END $$;
COMMIT;
