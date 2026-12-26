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
 CREATE TABLE groups(id text primary key,name text); INSERT INTO groups VALUES('g8','0903-ПД8'),('g3','0903-ПД3');
 CREATE TABLE students(id text primary key,group_id text references groups(id),surname text,full_name text,role text,active boolean,code_hash text,sort_order int);
 INSERT INTO students VALUES('eva','g8','Ременник','Ременник Ева Романовна','student',true,'eva-hash',1),('commander','g8','Commander','Commander','student',true,'commander-hash',2),('other','g8','Other','Other','student',true,'other-hash',3),('existing','g8','Existing','Existing','starosta',true,'existing-hash',4),('g3student','g3','Student','Student','student',true,'g3-hash',1);
 CREATE TABLE sessions(token text primary key,role text,code_id text,expires_at timestamptz);
 INSERT INTO sessions VALUES('admin','admin','admin',now()+interval '1 day'),('eva-token','student','eva',now()+interval '1 day'),('other-token','student','other',now()+interval '1 day'),('commander-token','student','commander',now()+interval '1 day');
 CREATE TABLE group_staff(id text,group_id text,student_id text,kind text);
 CREATE TABLE group_codes(id text,active boolean,code_hash text);
 CREATE TABLE app_meta(id text,admin_code_hash text);
 CREATE TABLE audit_log(action text,group_id text,detail text,by_role text);
 CREATE FUNCTION _write_audit(text,text,text,text,text) RETURNS void LANGUAGE plpgsql AS $$ begin return; end $$;
 CREATE FUNCTION _group_capability(text,text) RETURNS text LANGUAGE sql AS $$ select case when s.role='admin' then 'admin' else (select st.role from students st where st.id=s.code_id and st.group_id=$2 and st.active) end from sessions s where s.token=$1 and s.expires_at>now() $$;
 `)
 const migration=readFileSync(new URL('../supabase/v219_starosta_roles.sql',import.meta.url),'utf8')
 await db.exec(migration)
 assert.equal(await one("select count(*)::int as v from starosta_assignment_grants"),1)
 assert.equal(await one("select has_table_privilege('anon','public.starosta_assignment_grants','select') as v"),false)
 assert.equal((await one("select public.rasp_staff_list('eva-token','g8') as v")).starostaGrantRemaining,1)
 await denied(()=>q("select rasp_set_student_role('other-token','commander','starosta')"),/одноразовое/)
 await denied(()=>q("select rasp_set_student_role('eva-token','eva','starosta')"),/себя/)
 await denied(()=>q("select rasp_set_student_role('eva-token','g3student','starosta')"),/доступа/)
 await one("select rasp_set_student_role('eva-token','commander','starosta') as v")
 assert.equal(await one("select role as v from students where id='commander'"),'starosta')
 assert.equal(await one("select role as v from sessions where token='commander-token'"),'starosta')
 assert.equal(await one("select role as v from students where id='existing'"),'starosta')
 assert.equal(await one("select code_hash as v from students where id='commander'"),'commander-hash')
 assert.equal((await one("select rasp_staff_list('eva-token','g8') as v")).starostaGrantRemaining,0)
 await denied(()=>q("select rasp_set_student_role('eva-token','other','starosta')"),/одноразовое/)
 await one("select rasp_set_student_role('admin','other','starosta') as v")
 assert.equal(await one("select count(*)::int as v from students where role='starosta'"),3)
 await one("select rasp_set_student_role('admin','commander','student') as v")
 assert.equal(await one("select role as v from students where id='commander'"),'student')
 assert.equal(await one("select role as v from sessions where token='commander-token'"),'student')
 assert.equal(await one("select code_hash as v from students where id='commander'"),'commander-hash')
 await db.exec(migration);assert.equal(await one("select count(*)::int as v from starosta_assignment_grants where used_at is not null"),1)
 console.log('PASS multiple starostas, one-time grant, role revocation preserves token and code, no cross-group or self escalation')
}finally{await db.close()}
