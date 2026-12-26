import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')
const source=read('dist-test/app.js')
const fn='async function resolveJournalEditor(session, groupId) {'
assert.ok(source.includes(fn))
const app=source.replace(fn,fn+" if(['st_hw','st_news'].includes(session.codeId)){const capability=session.codeId==='st_hw'?'hw':'news'; journalCapabilityCache.set(journalCapabilityKey(session,groupId),{allowed:false,capability,at:Date.now()});return false;} ")
const groupId='g_0903_пд3'
const snap=JSON.parse(read('smoke/session-snap.json'));snap.homework=[]
const wait=ms=>new Promise(r=>setTimeout(r,ms))
for(const [role,id] of [['starosta','st_demo'],['student','st_hw'],['student','st_news']]){
 const w=new JSDOM(read('index.html'),{url:'https://example.test/chuikov-rasp/?now=2026-12-26T17:08',pretendToBeVisual:true,runScripts:'outside-only'}).window
 const d=w.document,errors=[];w.addEventListener('error',e=>errors.push(e.message));w.scrollTo=w.Element.prototype.scrollTo=w.Element.prototype.scrollIntoView=()=>{}
 w.matchMedia=q=>({matches:/max-width/.test(q),addEventListener(){},removeEventListener(){}})
 for(const [k,v] of Object.entries({rasp_selected_group_v3:groupId,rasp_schedule_view_v1:'simple',rasp_schedule_view_picked_v1:'1',rasp_db_v4:JSON.stringify(snap),rasp_offline_snap_v1:JSON.stringify(snap),rasp_session_v3:JSON.stringify({role,groupId,codeId:id,label:'Demo',token:'test-'+id})}))w.localStorage.setItem(k,v)
 try{
 w.eval(read('public/boot-gate.js'));w.eval(app);await wait(1800)
 if(role==='starosta'){
  d.querySelector('nav.nav > button:nth-child(3)').click();await wait(100)
  assert.equal(d.querySelector('.journal-day-chip.active')?.dataset.day,'5');assert.equal(d.querySelector('.journal-day-chip[data-day="6"]'),null)
  d.querySelector('.journal-day-chip[data-day="1"]').click()
  assert.equal(d.querySelector('.journal-day-chip.active')?.dataset.day,'1')
 }else{
  d.querySelector('nav.nav > button:nth-child(2)').click()
  const day=d.querySelector('[data-tab="schedule"] .days [data-day="4"]');assert.ok(day);day.click();await wait(150)
  assert.ok(d.querySelector('[data-tab="schedule"] .lesson'))
  assert.equal(!!d.querySelector('[data-tab="schedule"] .lesson-journal-link'),false)
  const toggle=d.querySelector('[data-tab="schedule"] .hw-toggle');if(toggle){toggle.click();await wait(50)}
  assert.equal(!!d.querySelector('[data-tab="schedule"] .hw-body form textarea'),id==='st_hw')
 }
 assert.deepEqual(errors,[]);console.log('PASS',role,id)
 }finally{w.close()}
}
