import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
let PGlite
try { ({PGlite}=await import('@electric-sql/pglite')) }
catch { ({PGlite}=await import('../../db-tests/node_modules/@electric-sql/pglite/dist/index.js')) }
const db=new PGlite()
const q=async(sql,args=[]) => (await db.query(sql,args)).rows
const value=async(sql,args=[]) => (await q(sql,args))[0]
const migration=readFileSync(new URL('../supabase/v220_group_stats.sql',import.meta.url),'utf8')
try {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE TABLE public.groups(id text PRIMARY KEY,name text,active boolean DEFAULT true);
    INSERT INTO public.groups VALUES ('g1','0903-ПД3',true),('g2','0903-ПД8',true),('inactive','Old group',false);
    CREATE TABLE public.sessions(token text PRIMARY KEY,role text,expires_at timestamptz);
    INSERT INTO public.sessions VALUES ('admin-good','admin',now()+interval '1 hour'),
      ('student-good','student',now()+interval '1 hour'),('admin-expired','admin',now()-interval '1 hour');
  `)
  await db.exec(readFileSync(new URL('../supabase/site_stats.sql',import.meta.url),'utf8'))
  await db.exec(`
    INSERT INTO public.site_visits(day,visitor_id,hits,last_seen,group_id) VALUES
      (current_date-1,'browser-B',4,now()-interval '1 day','g1'),
      (current_date-9,'browser-D',1,now()-interval '9 days','g1'),
      (current_date-2,'browser-E',1,now()-interval '2 days','inactive'),
      (current_date-31,'browser-F',1,now()-interval '31 days','g1');
  `)
  await db.exec(migration)
  assert.equal((await value("select has_table_privilege('anon','public.site_visits','select') as ok")).ok,false)
  assert.equal((await value("select has_table_privilege('authenticated','public.site_visits','update') as ok")).ok,false)
  assert.equal((await value("select relrowsecurity as ok from pg_class where oid='public.site_visits'::regclass")).ok,true)
  await db.exec('SET ROLE anon')
  await q('SELECT public.rasp_track_visit($1,$2)',['browser-A','g1'])
  await q('SELECT public.rasp_track_group_selection($1,$2)',['browser-A','g2'])
  await q('SELECT public.rasp_track_group_selection($1,$2)',['browser-A','g2'])
  await q('SELECT public.rasp_track_group_selection($1,$2)',['browser-A','invalid group'])
  await q('SELECT public.rasp_track_visit($1,$2)',['browser-B','g2'])
  await q('SELECT public.rasp_track_visit($1,$2)',['browser-C','invalid group'])
  await q('SELECT public.rasp_track_group_selection($1,$2)',['short','g1'])
  await assert.rejects(q('select visitor_id from public.site_visits'),/permission denied/)
  for(const token of ['missing','student-good','admin-expired']) await assert.rejects(q('select public.rasp_site_stats($1)',[token]),/Нужен вход админа/)
  const stats=(await value("select public.rasp_site_stats('admin-good') as v")).v
  assert.equal(stats.todayUnique,3)
  assert.equal(stats.todayHits,3)
  assert.equal(stats.yesterdayUnique,1)
  assert.equal(stats.last7Unique,4)
  assert.equal(stats.last30Unique,5)
  const groups=new Map(stats.groupUsage.map(row=>[row.groupId,row]))
  assert.deepEqual(groups.get('g2'),{groupId:'g2',groupName:'0903-ПД8',todayUnique:2,last7Unique:2,last30Unique:2})
  assert.deepEqual(groups.get('g1'),{groupId:'g1',groupName:'0903-ПД3',todayUnique:0,last7Unique:0,last30Unique:1})
  assert.deepEqual(groups.get(null),{groupId:null,groupName:'Без выбранной группы',todayUnique:1,last7Unique:2,last30Unique:2})
  assert.equal(/browser-|visitor_id|last_seen|token/i.test(JSON.stringify(stats)),false)
  for(const key of ['todayUnique','last7Unique','last30Unique']) assert.equal(stats.groupUsage.reduce((acc,row)=>acc+row[key],0),stats[key])
  await db.exec('RESET ROLE')
  assert.deepEqual(await value("select group_id,hits from public.site_visits where day=current_date and visitor_id='browser-A'"),{group_id:'g2',hits:1})
  assert.equal((await value("select group_id from public.site_visits where day=current_date and visitor_id='browser-C'")).group_id,null)
  await db.exec(migration)
  assert.equal((await value("select count(*)::int as v from public.site_visits")).v,7)
  console.log('PASS group stats: exactly one group per anonymous browser/period, no extra selection hits, invalid groups ignored, admin token only, raw table inaccessible, migration idempotent')
  const reset=readFileSync(new URL('../supabase/v221_group_usage_reset.sql',import.meta.url),'utf8')
  await db.exec(reset)
  let fresh=(await value("select public.rasp_site_stats('admin-good') as v")).v
  assert.equal(fresh.last7Unique,4);assert.deepEqual(fresh.groupUsage,[]);assert.ok(fresh.groupUsageSince)
  assert.equal((await value("select count(*)::int as v from public.site_visits")).v,7)
  await q('SELECT public.rasp_track_group_selection($1,$2)',['browser-A','g1'])
  await q('SELECT public.rasp_track_visit($1,$2)',['browser-C',null])
  fresh=(await value("select public.rasp_site_stats('admin-good') as v")).v
  assert.equal(fresh.last7Unique,4);assert.equal(fresh.groupUsage.length,1);assert.equal(fresh.groupUsage[0].groupId,'g1');assert.equal(fresh.groupUsage[0].last7Unique,1)
  await db.exec(reset)
  assert.equal((await value("select public.rasp_site_stats('admin-good') as v")).v.groupUsage[0].last7Unique,1)
  console.log('PASS group-only reset, historical totals retained, only actual new selection counted')
} finally { await db.close() }
