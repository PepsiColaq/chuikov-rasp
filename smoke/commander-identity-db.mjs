import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
let PGlite,pgcrypto
try {({PGlite}=await import('@electric-sql/pglite'));({pgcrypto}=await import('@electric-sql/pglite/contrib/pgcrypto'))}
catch {({PGlite}=await import('../../db-tests/node_modules/@electric-sql/pglite/dist/index.js'));({pgcrypto}=await import('../../db-tests/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js'))}
const db=new PGlite({extensions:{pgcrypto}})
const q=async(sql,params=[])=> (await db.query(sql,params)).rows
const one=async(sql,params=[])=> (await q(sql,params))[0]?.v
const denied=async(fn,pattern)=>assert.rejects(fn,pattern)
try {
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
 CREATE TABLE public.app_meta(id text primary key,site_enabled boolean,admin_code_hash text);
 INSERT INTO public.app_meta VALUES('main',true,'admin-hash');
 CREATE TABLE public.sessions(token text primary key,role text,group_id text,expires_at timestamptz,label text,code_id text,code_hash text);
 INSERT INTO public.sessions VALUES('admin-token','admin',null,now()+interval '1 day','Admin','a',null),('milana-token','starosta',null,now()+interval '1 day','Milana','gc_milana','milana-hash'),('ordinary-token','student','g6',now()+interval '1 day','Ordinary','st_ordinary','ordinary-hash');
 CREATE TABLE public.groups(id text primary key,name text,active boolean default true,starosta_code_hash text);
 INSERT INTO public.groups(id,name) VALUES('g3','0903-ПД3'),('g6','0903-ПД6'),('g8','0903-ПД8');
 CREATE TABLE public.students(id text primary key,group_id text,full_name text,surname text,active boolean,sort_order int,code_hash text,code_plain text,role text default 'student',avatar_url text,contact_phone text,contact_email text,contact_telegram text,contact_visible boolean);
 INSERT INTO students(id,group_id,full_name,surname,active,sort_order,code_hash,code_plain) VALUES('st_ordinary','g6','Обычный Студент','Обычный',true,1,'ordinary-hash','OLD-CODE');
 CREATE TABLE public.group_codes(id text primary key,group_id text,code_hash text,code_plain text,label text,role_title text,active boolean default true,all_groups boolean default false,avatar_url text,created_at timestamptz default now(),can_free_rooms boolean default false,can_compare_groups boolean default false,can_compare_session boolean default false,banned boolean default false,ban_reason text);
 INSERT INTO group_codes(id,code_hash,code_plain,label,role_title,all_groups) VALUES('gc_milana','milana-hash','DEMO-MILANA','Лукина М.А','Командир',true);
 CREATE TABLE public.group_staff(id text,group_id text,student_id text,kind text);
 CREATE TABLE curators(id text,code_hash text,active boolean,group_id text,group_ids text[]); CREATE TABLE admin_codes(id text,code_hash text,active boolean); CREATE TABLE teacher_accounts(id text,code_hash text,active boolean); CREATE TABLE device_bans(visitor_id text primary key,code_id text,label text,created_at timestamptz,active boolean);
 CREATE TABLE journal_grades(id text primary key,group_id text,student_id text,on_date date,slot_start text,slot_end text,subject text,value smallint,comment text,author_label text,created_at timestamptz default now());
 CREATE TABLE journal_marks(id text primary key,group_id text,student_id text,on_date date,slot_start text,slot_end text,subject text,attendance text,grade smallint,comment text,author_label text,updated_at timestamptz default now());
 CREATE TABLE session_lessons(group_id text,on_date date,start_time text,subject text,kind text);
 CREATE FUNCTION public.hash_access_code(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ select $1||'-hash' $$;
 CREATE FUNCTION public._curator_for(text,text) RETURNS boolean LANGUAGE sql AS $$ select false $$;
 CREATE FUNCTION public._write_audit(text,text,text,text,text) RETURNS void LANGUAGE plpgsql AS $$ begin return; end $$;
 CREATE FUNCTION public._touch_code_visitor(text,text) RETURNS void LANGUAGE plpgsql AS $$ begin return; end $$;
 CREATE FUNCTION public._session_avatar(s sessions) RETURNS text LANGUAGE sql AS $$ select null::text $$;
 CREATE FUNCTION public._session_display_label(s sessions) RETURNS text LANGUAGE sql AS $$ select s.label $$;
 CREATE FUNCTION public._session_role_title(s sessions) RETURNS text LANGUAGE sql AS $$ select 'Командир'::text $$;
 CREATE FUNCTION public._journal_editor(text,text) RETURNS sessions LANGUAGE sql AS $$ select s from sessions s where token=$1 $$;
 CREATE FUNCTION public.rasp_set_starosta(text,text,text) RETURNS json LANGUAGE sql AS $$select '{}'::json$$;
 `)
 const migration=readFileSync(new URL('../supabase/v220_commander_identity.sql',import.meta.url),'utf8')
 await db.exec(migration)
 const milana=await one("select student_id as v from group_codes where id='gc_milana'")
 assert.ok(milana);assert.equal(await one("select group_id as v from students where id=$1",[milana]),'g6')
 assert.equal(await one("select code_hash as v from group_codes where id='gc_milana'"),'milana-hash')
 assert.equal(await one("select code_hash as v from students where id=$1",[milana]),null)
 assert.equal(await one("select public._group_capability('milana-token','g8') as v"),'starosta')
 let current=await one("select public.rasp_session('milana-token',null) as v")
 assert.equal(current.homeGroupId,'g6');assert.equal(current.studentId,milana);assert.equal(current.allGroups,true)
 await q("insert into journal_grades(id,group_id,student_id,on_date,slot_start,slot_end,subject,value) values ('g1','g6',$1,current_date,'09:00','10:10','Math',5)",[milana])
 assert.equal((await one("select public.rasp_my_marks('milana-token') as v"))[0].grade,5)
 assert.equal((await one("select public.rasp_my_marks('ordinary-token') as v")).length,0)
 await db.exec(readFileSync(new URL('../supabase/v224_group_photos.sql',import.meta.url),'utf8'))
 await q("update group_codes set avatar_url='https://example.test/portrait.jpg' where id='gc_milana'")
 let gm=await one("select public.rasp_groupmates('milana-token','g6') as v")
 assert.ok(gm.students.some(st=>st.id===milana&&st.isMe&&st.avatarUrl==='https://example.test/portrait.jpg'))
 await one("select public.rasp_set_my_contacts('milana-token','123','','',false) as v")
 assert.equal(await one("select contact_phone as v from students where id=$1",[milana]),'123')
 const issued=await one("select public.rasp_add_starosta_code('admin-token','g3','newcode123','Новый Командир','Командир') as v")
 assert.ok(issued.studentId);assert.equal(await one("select role as v from students where id=$1",[issued.studentId]),'starosta')
 assert.equal(await one("select code_hash as v from students where id=$1",[issued.studentId]),null)
 const roster=await one("select public.rasp_list_students('admin-token','g3') as v")
 assert.equal(roster[0].hasCode,true);assert.equal(roster[0].code,'newcode123');assert.equal(roster[0].linkedCommander,true)
 await denied(()=>q("select public.rasp_add_starosta_code('ordinary-token','g6','badcode123','Другой Командир','')"),/куратор|администратор/)
 await denied(()=>q("select public.rasp_link_commander_code('ordinary-token','gc_milana','g6','Лукина Милана')"),/администратор/)
 await q("insert into sessions values ('commander-token','starosta','g3',now()+interval '1 day','Commander',$1,'newcode123-hash')",[issued.id])
 await one("select public.rasp_set_student_role('admin-token',$1,'student') as v",[issued.studentId])
 assert.equal(await one("select role as v from students where id=$1",[issued.studentId]),'student')
 assert.equal(await one("select code_hash as v from students where id=$1",[issued.studentId]),'newcode123-hash')
 assert.equal(await one("select active as v from group_codes where id=$1",[issued.id]),false)
 assert.equal(await one("select role as v from sessions where token='commander-token'"),'student')
 assert.equal(await one("select code_id as v from sessions where token='commander-token'"),issued.studentId)
 await db.exec(migration)
 assert.equal(await one("select count(*)::int as v from students where group_id='g6' and full_name='Лукина Милана'"),1)
 console.log('PASS commander creation, existing global identity, diary separation, role revocation retains credentials, permissions')
} finally { await db.close() }
