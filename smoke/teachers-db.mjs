// Isolated PostgreSQL integration test. No production connection.
// Install @electric-sql/pglite in the project or sibling db-tests directory.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
let PGlite,pgcrypto
try {({PGlite}=await import('@electric-sql/pglite'));({pgcrypto}=await import('@electric-sql/pglite/contrib/pgcrypto'))}
catch {({PGlite}=await import('../../db-tests/node_modules/@electric-sql/pglite/dist/index.js'));({pgcrypto}=await import('../../db-tests/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js'))}
const db=new PGlite({extensions:{pgcrypto}})
const q=async(sql,params=[])=> (await db.query(sql,params)).rows
const one=async(sql,params=[])=> (await q(sql,params))[0]?.v
const denied=async(fn,pattern)=>assert.rejects(fn,pattern)
try{
 await db.exec(`
 CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
 CREATE TABLE public.app_meta(id text primary key,site_enabled boolean,admin_code_hash text);
 INSERT INTO public.app_meta VALUES('main',true,null);
 CREATE TABLE public.sessions(token text primary key,role text,group_id text,expires_at timestamptz,label text,code_id text,code_hash text);
 INSERT INTO public.sessions VALUES('admin-token','admin',null,now()+interval '1 day','Admin','a',null),('student-token','student','g1',now()+interval '1 day','Student','s1',null);
 CREATE TABLE public.groups(id text primary key,name text,active boolean default true);
 INSERT INTO public.groups VALUES('g1','Group 1',true),('g2','Group 2',true),('g3','Group 3',true);
 CREATE TABLE public.lessons(id text primary key,group_id text,day smallint,start_time text,end_time text,subject text,teacher text,room text,remote boolean,week_type text,pair smallint);
 CREATE TABLE public.session_lessons(id text primary key,group_id text,on_date date,start_time text,end_time text,subject text,teacher text,room text,kind text,remote boolean);
 CREATE TABLE public.overrides(id text primary key,group_id text,lesson_id text,on_date date,type text,new_room text,new_subject text,note text);
 CREATE TABLE public.students(id text primary key,group_id text,full_name text,surname text,active boolean,sort_order int,code_hash text);
 INSERT INTO public.students VALUES('s1','g1','Student One','One',true,1,null),('s2','g2','Student Two','Two',true,1,null),('s3','g3','Student Three','Three',true,1,null),('s4','g1','Inactive','Inactive',false,2,null);
 CREATE TABLE group_codes(id text,code_hash text);CREATE TABLE curators(id text,code_hash text);CREATE TABLE admin_codes(id text,code_hash text);
 CREATE TABLE device_bans(visitor_id text,active boolean);
 CREATE TABLE journal_grades(id text primary key,group_id text,student_id text,on_date date,lesson_id text,slot_start text,slot_end text,subject text,value smallint,kind text,comment text,author_label text,author_code_id text,created_at timestamptz default now());
 CREATE TABLE journal_marks(id text primary key,group_id text,student_id text,on_date date,lesson_id text,slot_start text,slot_end text,subject text,attendance text,grade smallint,comment text,author_label text,author_code_id text,updated_at timestamptz default now(),unique(student_id,on_date,slot_start,slot_end));
 CREATE FUNCTION public.hash_access_code(text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ select encode(extensions.digest($1,'sha256'),'hex') $$;
 CREATE FUNCTION public._rasp_login_check(text,text) RETURNS void LANGUAGE plpgsql AS $$ begin return;end $$;
 CREATE FUNCTION public._rasp_login_failure(text,text) RETURNS void LANGUAGE plpgsql AS $$ begin return;end $$;
 CREATE FUNCTION public._rasp_login_success(text) RETURNS void LANGUAGE plpgsql AS $$ begin return;end $$;
 CREATE FUNCTION public._write_audit(text,text,text,text,text) RETURNS void LANGUAGE plpgsql AS $$ begin return;end $$;
 `)
 const day=await one("SELECT ((now() AT TIME ZONE 'Europe/Moscow')::date - (extract(isodow from now() AT TIME ZONE 'Europe/Moscow')::int-1))::text AS v")
 await db.exec(`INSERT INTO public.lessons VALUES
 ('l1','g1',1,'09:00','10:10','Civics','Teacher A','101',false,'every',1),
 ('l2','g2',1,'10:20','11:30','Civics','Teacher B','102',false,'every',2),
 ('l3','g1',1,'11:50','13:00','Math','Teacher B','103',false,'every',3),
 ('l4','g3',1,'09:00','10:10','Civics','Teacher A','104',false,'every',1);
 INSERT INTO public.overrides VALUES('cancel','g3','l4','${day}','cancelled',null,null,'');
 `)
 await db.exec(readFileSync(new URL('../supabase/v218_teachers.sql',import.meta.url),'utf8'))
 assert.equal(await one("SELECT has_table_privilege('anon','public.teacher_accounts','select') AS v"),false)
 assert.equal(await one("SELECT has_function_privilege('anon','public._teacher_require(text)','execute') AS v"),false)
 assert.equal(await one("SELECT has_function_privilege('anon','public.rasp_teacher_journal(text,date,text)','execute') AS v"),true)
 await denied(()=>q("SELECT public.rasp_teacher_admin_directory('student-token')"),/администратора/)
 const directory=await one("select public.rasp_teacher_admin_directory('admin-token') as v")
 assert.equal(directory.length,40)
 const reference=directory.find(x=>x.label==="Смирнов Алексей Евгеньевич")
 assert.ok(reference);assert.equal(reference.suggested.length,0)
 const refCode=await one("select public.rasp_teacher_admin_issue('admin-token',$1,$2) as v",[reference.aliasKey,reference.label]); assert.match(refCode.code,/^TEACH-[A-F0-9]{24}$/)
 const issued=await one("select public.rasp_teacher_admin_issue('admin-token','teacher a','Teacher A') as v")
 assert.match(issued.code,/^TEACH-[A-F0-9]{24}$/)
 assert.equal(await one("select count(*)::int as v from public.teacher_permissions where teacher_id=$1",[issued.id]),2)
 assert.equal(await one("select code_hash=$1 as v from public.teacher_accounts where id=$2",[issued.code,issued.id]),false)
 const logged=await one("select public.rasp_teacher_login($1,'device-123') as v",[issued.code])
 assert.equal(logged.role,'teacher')
 assert.equal(await one("select count(*)::int as v from public.sessions where token=$1",[logged.token]),0)
 assert.equal(await one("select count(*)::int as v from public.teacher_sessions where token_hash=$1",[logged.token]),0)
 const slots=await one("select public.rasp_teacher_lessons($1,$2::date) as v",[logged.token,day])
 assert.deepEqual(slots.map(r=>r.lesson_id),['l1'])
 const journal=await one("select public.rasp_teacher_journal($1,$2::date,'l1') as v",[logged.token,day])
 assert.equal(journal.students.length,1);assert.equal(journal.students[0].id,'s1');assert.equal(Object.hasOwn(journal.students[0],'code_hash'),false)
 await denied(()=>q("select public.rasp_teacher_journal($1,$2::date,'l2')",[logged.token,day]),/Нет доступа/)
 await denied(()=>q("select public.rasp_teacher_journal($1,$2::date,'l4')",[logged.token,day]),/Нет доступа/)
 const req='01234567-89ab-cdef-0123-456789abcdef'
 const grade=()=>one("select public.rasp_teacher_grade_add($1,$2::date,'l1','s1',5,'answer','Test',$3) as v",[logged.token,day,req])
 const g=await grade();await grade()
 assert.equal(await one("select count(*)::int as v from journal_grades"),1)
 await denied(()=>q("select public.rasp_teacher_grade_add($1,$2::date,'l1','s2',5,'answer','',$3)",[logged.token,day,req]),/Студент/)
 await one("select public.rasp_teacher_mark($1,$2::date,'l1','s1','present') as v",[logged.token,day])
 assert.equal(await one("select attendance as v from journal_marks"),'present')
 const other=await one("select public.rasp_teacher_admin_issue('admin-token','teacher b','Teacher B') as v")
 const loginB=await one("select public.rasp_teacher_login($1,'device-456') as v",[other.code])
 await denied(()=>q("select public.rasp_teacher_grade_delete($1,$2)",[loginB.token,g.id]),/свою оценку/)
 await one("select public.rasp_teacher_grade_delete($1,$2) as v",[logged.token,g.id])
 assert.equal(await one("select count(*)::int as v from journal_grades"),0)
 await one("select public.rasp_teacher_admin_scope('admin-token',$1,'g2','Civics','manual',true) as v",[issued.id])
 assert.ok((await one("select public.rasp_teacher_lessons($1,$2::date) as v",[logged.token,day])).some(x=>x.lesson_id==='l2'))
 await one("select public.rasp_teacher_admin_scope('admin-token',$1,'g2','Civics','manual',false) as v",[issued.id])
 await denied(()=>q("select public.rasp_teacher_journal($1,$2::date,'l2')",[logged.token,day]),/Нет доступа/)
 await one("select public.rasp_teacher_admin_issue('admin-token','teacher a','Teacher A') as v")
 await denied(()=>q("select public.rasp_teacher_lessons($1,$2::date)",[logged.token,day]),/Требуется вход/)
 const teacher=await one("select public.rasp_teacher_admin_add('admin-token','Manual Teacher','Manual Teacher') as v")
 assert.ok(teacher.id)
 await db.exec(readFileSync(new URL('../supabase/v218_teachers.sql',import.meta.url),'utf8'))
 assert.equal(await one("select count(*)::int as v from public.sessions"),2)
 console.log('PASS teacher isolated auth, directory, scope, grade idempotency, attendance, revoke, manual access')
}finally{await db.close()}
