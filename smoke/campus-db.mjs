import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { createServer, Agent, get } from 'node:http'
import { once } from 'node:events'
import { deliver } from '../supabase/functions/campus-send/delivery.mjs'
let PGlite
try { ({PGlite}=await import('@electric-sql/pglite')) }
catch { ({PGlite}=await import('../../db-tests/node_modules/@electric-sql/pglite/dist/index.js')) }
const db = new PGlite()
const sql = async (q,args=[]) => (await db.query(q,args)).rows
const one = async (...args) => Object.values((await sql(...args))[0])[0]
const migration = name => readFileSync(new URL('../supabase/'+name+'.sql',import.meta.url),'utf8')
await db.exec(`
create role anon; create role authenticated; create role service_role;
create table groups(id text primary key,name text,active boolean default true);
insert into groups values('a','Group A'),('b','Group B');
create table sessions(token text primary key, role text, expires_at timestamptz);
insert into sessions values ('admin','admin',now()+interval '1 hour'),('user','student',now()+interval '1 hour'),('old','admin',now()-interval '1 hour');
create table teacher_sessions(token_hash text, expires_at timestamptz);
create function _teacher_token_hash(text) returns text language sql as 'select $1';
create table homework(id int); create table news(id int); create table app_meta(id int); create table students(id int);
create table overrides(group_id text, on_date date); create table session_lessons(group_id text,on_date date);
`)
for(const file of ['v222_sync','v223_notifications']) {
  await db.exec(migration(file))
  await db.exec(migration(file))
}
const probe = "select rasp_sync_probe('user',false)"
const start = await one(probe)
assert.equal(start.valid,true)
assert.equal((await one("select rasp_sync_probe('old',false)")).valid,false)
await db.exec('begin; insert into news values(1); rollback;')
assert.deepEqual(await one(probe),start)
await db.exec('insert into students values (1); insert into homework values (1)')
const next = await one(probe)
assert.notEqual(start.access,next.access)
assert.notEqual(start.data.homework,next.data.homework)
assert.equal(start.data.news,next.data.news)
await db.exec('set role anon')
for (const q of ['select * from campus_drafts','select * from campus_devices','select * from campus_outbox','select campus_claim()','select * from rasp_revisions'])
  await assert.rejects(sql(q),/permission denied/)
const sub = (id,g='a',topics=['important','overrides','schedule'],owner=id,host='fcm.googleapis.com') =>
  one('select rasp_push_preferences($1,$2,$3,$4)',[owner.repeat(64),JSON.stringify({endpoint:'https://'+host+'/demo/'+id,
    keys:{p256dh:'B'.repeat(87),auth:'A'.repeat(22)}}),g,topics])
await sub('a')
await sub('b','b',['important'])
await sub('c','a',['schedule'])
await assert.rejects(sub('a','b',['important'],'d'),/Подписка/)
await assert.rejects(sub('f','a',['important'],'f','localhost'),/Проверьте/)
const send = (token,groups) => one("select rasp_push_announce($1,'Тест','Пример',$2)",[token,groups])
for(const token of ['old','user','bad']) await assert.rejects(send(token,null),/администратор/)
await assert.rejects(send('admin',[]),/Проверьте/)
assert.equal(await send('admin',['a']),1)
await assert.rejects(send('admin',null),/Подождите/)
await db.exec("reset role; set role service_role")
const claim = () => sql('select campus_claim() job').then(rows=>rows.map(r=>r.job))
const first = await claim()
assert.equal(first.length,1)
assert.equal((await claim()).length,0)
assert.equal(first[0].subscription.endpoint,'https://fcm.googleapis.com/demo/a')
const ack = async result => sql('select campus_finish($1,$2)',[result.p_sent,result.p_gone])
await ack(await deliver(first,async()=>{}))
await db.exec('reset role')
await assert.rejects(send('admin',null),/Подождите/)
await db.exec("insert into overrides values('a','2000-01-01'),('b','2099-01-01')")
assert.equal(await one('select count(*)::int from campus_outbox'),0)
await db.exec(`begin;
insert into session_lessons select 'a','2099-01-01'::date from generate_series(1,100);
update session_lessons set on_date=on_date+1;
insert into overrides values('a','2099-01-01');commit;
`)
const review=(token,id=null,action='list')=>one('select rasp_push_review($1,$2,$3)',[token,id,action])
assert.deepEqual(await claim(),[])
await assert.rejects(review('user'),/администратор/)
const drafts=await review('admin')
assert.equal(drafts.length,3)
for(const draft of drafts) {
  await assert.rejects(review('user',draft.id,'approve'),/администратор/)
  if(draft.group==='Group B') {
    await review('admin',draft.id,'reject')
  } else if(draft.topic==='overrides') {
    await db.exec("insert into overrides values('a','2099-01-02')")
    await assert.rejects(review('admin',draft.id,'approve'),/Черновик/)
    const current=(await review('admin')).find(x=>x.topic==='overrides'&&x.group==='Group A')
    assert.equal((await review('admin',current.id,'approve')).queued,1)
  } else {
    assert.equal((await review('admin',draft.id,'approve')).queued,2)
  }
  await assert.rejects(review('admin',draft.id,'approve'),/Черновик/)
}
assert.deepEqual(await review('admin'),[])
const batch=await claim()
assert.equal(batch.length,3)
const result = await deliver(batch,async(s,payload)=>{
  if(s.endpoint.endsWith('/c')) throw {statusCode:410}
  if(JSON.parse(payload).topic==='schedule') throw {statusCode:503}
})
assert.equal(result.p_sent.length,1)
assert.equal(result.p_gone.length,1)
await ack(result)
assert.equal(await one('select count(*)::int from campus_outbox'),1)
assert.equal(await one('select count(*)::int from campus_devices'),2)
await sub('a','a',[])
assert.equal(await one('select count(*)::int from campus_outbox'),0)
await db.exec("update campus_last_notice set sent_at=now()-interval '2 minutes'")
assert.equal(await send('admin',null),1)
console.log('PASS revision, RLS, consent, admin, group selection, batch coalescing, retries, opt-out')
const blob = await db.dumpDataDir()
const restored = new PGlite({loadDataDir:blob})
assert.deepEqual((await restored.query(probe)).rows,await sql(probe))
assert.equal((await restored.query('select count(*)::int n from session_lessons')).rows[0].n,100)
await restored.close()
console.log('PASS isolated database backup and restore',blob.size)
if(process.argv.includes('--load')) {
  const server = createServer(async (_req,res)=>{
    try { res.setHeader('content-type','application/json'); res.end(JSON.stringify(await one(probe))) }
    catch { res.writeHead(500); res.end() }
  })
  server.listen(0,'127.0.0.1',2048)
  await once(server,'listening')
  try {
    const url = 'http://127.0.0.1:'+server.address().port
    // A separate generator lets the HTTP listener accept while sockets are opened.
    const generator = new Worker(`
      const {parentPort,workerData} = require('node:worker_threads')
      const http = require('node:http')
      const start = performance.now()
      Promise.allSettled(Array.from({length:1000},()=>new Promise((resolve,reject)=>{
        http.get(workerData,{agent:false,signal:AbortSignal.timeout(30000)},res=>{
          let body=''
          res.on('data',chunk=>{body+=chunk})
          res.on('error',reject)
          res.on('end',()=>{
            try { if(!JSON.parse(body).data.session_lessons) throw Error('payload'); resolve(performance.now()-start) }
            catch(err) {reject(err)}
          })
        }).on('error',reject)
      }))).then(results=>{
        const times=results.filter(x=>x.status==='fulfilled').map(x=>x.value).sort((a,b)=>a-b)
        parentPort.postMessage({cold:times.length,p95:Math.round(times[949]),firstError:results.find(x=>x.reason)?.reason?.code})
      })
    `,{eval:true,workerData:url})
    const [cold] = await once(generator,'message')
    console.log(cold)
    // Each simulated device keeps a connection, then all poll simultaneously.
    const clients = Array.from({length:1000},()=>new Agent({keepAlive:true,maxSockets:1}))
    const poll = agent => new Promise((resolve,reject) => {
      const t=performance.now()
      get(url,{agent,signal:AbortSignal.timeout(30000)},res=>{
        let data=''
        res.on('data',chunk=>{data+=chunk})
        res.on('error',reject)
        res.on('end',()=>{
          try {
            assert.equal(res.statusCode,200)
            assert.ok(JSON.parse(data).data.session_lessons)
            resolve(performance.now()-t)
          } catch(error) { reject(error) }
        })
      }).on('error',reject)
    })
    server.keepAliveTimeout = 30000
    for (let i=0;i<clients.length;i+=40) await Promise.all(clients.slice(i,i+40).map(poll))
    console.log('Connected', await new Promise(resolve=>server.getConnections((_,n)=>resolve(n))))
    const t0 = performance.now()
    const timings = await Promise.allSettled(clients.map(poll))
    clients.forEach(agent=>agent.destroy())
    const ms = timings.filter(r=>r.status==='fulfilled').map(r=>r.value).sort((a,b)=>a-b)
    console.log(JSON.stringify({ok:ms.length,totalMs:Math.round(performance.now()-t0),p95:Math.round(ms[949]),max:Math.round(ms.at(-1))}))
    if (ms.length !== 1000) console.error(timings.find(t=>t.status==='rejected').reason)
    assert.equal(ms.length,1000)
    assert.equal(cold.cold,1000)
  } finally { server.close();server.closeAllConnections() }
}
await db.close()