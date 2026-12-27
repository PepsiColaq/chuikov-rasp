import { semesterAward, SEMESTER_RANKS } from '../src/lib/semester-award.js'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import {JSDOM} from 'jsdom'
import { publicCache } from '../src/lib/public-cache.js'
import { sessionProgress } from '../src/lib/session-completion.js'

const read = f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')
let calls = 0
const cached = publicCache(async()=>new Response(String(++calls)))
const base = 'https://example.test/rest/v1/'
const get = (path,options) => cached(base+path,options).then(r=>r.text())
assert.deepEqual(await Promise.all([get('homework?a=1'),get('homework?a=1')]),['1','1'])
assert.equal(await get('homework?a=2'),'2')
await get('rpc/rasp_news',{method:'POST',body:'{"p_group_id":"x"}'})
assert.equal(await get('rpc/rasp_news',{method:'POST',body:'{"p_group_id":"x"}'}),'3')
await get('rpc/rasp_session',{method:'POST'})
assert.equal(await get('rpc/rasp_session',{method:'POST'}),'5')
assert.equal(await get('homework?a=1'),'6')
cached.clear()
assert.equal(await get('homework?a=1'),'7')

const schedule = [
  {date:'2026-12-01',start:'09:00',end:'10:10',subject:'A',kind:'Зачёт'},
  {date:'2027-01-11',start:'11:50',end:'13:00',subject:'B',kind:'Экзамен'},
  {date:'2027-01-12',start:'09:00',end:'10:10',subject:'C',kind:'Контрольная работа'},
  {date:'2027-01-13',start:'09:00',end:'10:10',subject:'A',kind:'Консультация'}
]
const marks = [
  {date:'2026-12-01',start:'09:00',grade:5,subject:'A',sessionKind:'Зачёт'},
  {date:'2026-12-02',grade:5,subject:'C',sessionKind:''},
  {date:'2027-01-11',start:'11:50',grade:5,subject:'B',sessionKind:'Экзамен'},
  {date:'2027-01-12',start:'09:00',attendance:'present',subject:'C',sessionKind:'Контрольная работа'}
]
const partial=sessionProgress(marks,schedule,'','2027-01-15',600)
assert.equal(partial.completed,2);assert.equal(partial.total,3);assert.equal(partial.ready,false)
const complete=[...marks,{date:'2027-01-12',start:'09:00',grade:2,subject:'C',sessionKind:'Контрольная работа'}]
assert.equal(sessionProgress(complete,schedule,'','2027-01-12',609).ready,false)
assert.equal(sessionProgress(complete,schedule,'','2027-01-12',610).ready,true)
assert.equal(sessionProgress(complete,schedule,'','2027-01-15',600).result.average,'4,00')
assert.equal(sessionProgress(complete,schedule,'2025–2026 · 2 семестр','2027-01-15',600).ready,false)
assert.equal(sessionProgress(complete,[],'','2027-01-15',600).ready,false)
const absent=[...marks,{date:'2027-01-12',start:'09:00',attendance:'absent',subject:'C',sessionKind:'Контрольная работа'}]
const n=sessionProgress(absent,schedule,'','2027-01-15',600)
assert.equal(n.ready,true);assert.equal(n.result.average,'5,00');assert.equal(n.result.awardScore,'4,00');assert.equal(n.result.absent,1)
const sick=[...marks,{date:'2027-01-12',start:'09:00',attendance:'sick',subject:'C',sessionKind:'Контрольная работа'}]
assert.equal(sessionProgress(sick,schedule,'','2027-01-15',600).ready,false)
const duplicate=[...complete,{date:'2027-01-12',start:'09:00',grade:4,subject:'C',sessionKind:'Контрольная работа',at:'2027-01-12T11:30:00Z'}]
assert.equal(sessionProgress(duplicate,schedule,'','2027-01-15',600).result.count,3)
assert.equal(sessionProgress(duplicate,schedule,'','2027-01-15',600).result.average,'4,67')
const pd3=JSON.parse(read('smoke/session-snap.json')).sessionLessons.filter(s=>s.groupId==='g_0903_пд3')
const pd3Progress=sessionProgress(pd3.slice(0,5).map(s=>({...s,grade:5,sessionKind:s.kind})),pd3,'','2026-12-27',1200)
assert.equal(pd3Progress.total,14);assert.equal(pd3Progress.completed,5);assert.equal(pd3Progress.endDate,'2027-01-15');assert.equal(pd3Progress.ready,false)
for (const rank of SEMESTER_RANKS) assert.equal(semesterAward(rank.min).title,rank.title)
assert.equal(SEMESTER_RANKS.length,14)
assert.equal(semesterAward('4,50').stars,3)
assert.equal(semesterAward('4,00').stars,4)
assert.equal(semesterAward('2,50').kind,'bar')
console.log('PASS public cache, private exclusions, semester selection')

const listeners = {}
const scope = 'https://example.test/chuikov-rasp/'
let notification, target, pending
const self = { addEventListener:(id,fn)=>listeners[id]=fn, location:{origin:'https://example.test'},
 registration:{scope,showNotification:(title,opts)=>{notification={title,...opts,close(){}}}},
 clients:{matchAll:async()=>[],openWindow:async url=>{target=url}} }
vm.runInNewContext(read('public/sw.js'),{self,URL,console})
const waitUntil = promise => {pending=promise}
listeners.push({data:{json:()=>({title:'Тест',body:'Проверка',topic:'overrides',group:'g1',url:'https://example.org'})},waitUntil})
await pending
assert.equal(notification.title,'Тест')
listeners.notificationclick({notification,waitUntil})
await pending
assert.equal(target,scope+'?notice=overrides&forGroup=g1')
console.log('PASS push display and in-scope click destination')

const source = read('src/main.js')
const rpcCalls=[]
let revision = {data:{homework:'1',overrides:'1',app_meta:'1',news:'1',session_lessons:'1'},valid:null}
const context={supabaseConfigured:true,supabase:{rpc:async name=>{rpcCalls.push(name);return {data:revision}}},
  getSession:()=>null,state:{groupId:'g'},getAppSettings:()=>({}),isOfflineMode:()=>false,isRemoteMode:()=>true,
  isSiteEnabled:()=>true,refreshSiteGate:async()=>rpcCalls.push('meta'),refreshNews:async()=>rpcCalls.push('news'),
  refreshMutable:async()=>rpcCalls.push('mutable'),refreshSessionLessons:async()=>rpcCalls.push('session'),
  syncWinterSnow(){},syncWinterGarland(){},mutableSignature:()=>'',tryFlushPendingRedraw(){},cachedFetch:cached,console}
vm.runInNewContext(source.slice(source.indexOf('let syncInFlight'),source.indexOf('function scheduleSync(')),context)
await context.syncFromCloud('poll')
rpcCalls.length=0
await Promise.all([context.syncFromCloud('poll'),context.syncFromCloud('visible')])
assert.deepEqual(rpcCalls,['rasp_sync_probe'])
revision={...revision,data:{...revision.data,news:'2'}}
rpcCalls.length=0
await context.syncFromCloud('poll')
assert.deepEqual(rpcCalls,['rasp_sync_probe','news'])
rpcCalls.length=0
await context.syncFromCloud('ptr')
assert.deepEqual(rpcCalls,['rasp_sync_probe','meta','mutable','session','news'])
console.log('PASS one idle probe, targeted reload and swipe bypass')
for (const [time,expected] of [
  ['2026-12-24T09:10','Осталось 1:00:00'], ['2026-12-09T13:05','Перемена · 15:00'],
  ['2026-12-09T13:20','Осталось 1:10:00'], ['2026-12-09T17:10',undefined]
]) {
  const {window:w}=new JSDOM(read('index.html'),{url:'http://127.0.0.1/?now='+time,runScripts:'outside-only',pretendToBeVisual:true})
  try {
    w.scrollTo=w.Element.prototype.scrollTo=w.Element.prototype.scrollIntoView=()=>{}
    w.matchMedia=q=>({matches:/max-width|prefers-reduced-motion/.test(q),addEventListener(){},removeEventListener(){}})
    w.localStorage.setItem('rasp_selected_group_v3','g_0903_пд3')
    for(const key of ['rasp_db_v4','rasp_offline_snap_v1'])w.localStorage.setItem(key,read('smoke/session-snap.json'))
    w.eval(read('public/boot-gate.js'))
    w.eval(read('dist-test/app.js'))
    await new Promise(resolve=>setTimeout(resolve,380))
    assert.equal(w.document.querySelector('.agenda-foot .class-countdown')?.textContent,expected,time)
    assert.equal(w.document.querySelector('.home-now-timer')?.textContent,expected,time)
  } finally {w.close()}
}
console.log('PASS lesson, break, minute boundary, end of day')