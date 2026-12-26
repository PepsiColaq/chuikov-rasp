import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import {stableWeekDays,visibleWeekDay} from '../src/lib/week-strip.js'
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')
const week={groupId:'test',weekStart:'2026-12-21',saturday:'2026-12-26',sunday:'2026-12-27',today:'2026-12-26'}
assert.deepEqual(stableWeekDays({...week,selected:6}),[1,2,3,4,5])
assert.deepEqual(stableWeekDays({...week,selected:7}),[1,2,3,4,5])
assert.deepEqual(stableWeekDays({...week,hasSaturday:true,selected:1}),[1,2,3,4,5,6])
assert.deepEqual(stableWeekDays({...week,hasSunday:true,selected:1}),[1,2,3,4,5,7])
assert.deepEqual(stableWeekDays({...week,hasSaturday:true,hasSunday:true}),[1,2,3,4,5,6,7])
assert.equal(visibleWeekDay([1,2,3,4,5],6),5)
assert.equal(visibleWeekDay([1,2,3,4,5,7],6),5)
assert.equal(visibleWeekDay([1,2,3,4,5,7],7),7)
const snap=JSON.parse(read('smoke/session-snap.json'));const groupId='g_0903_пд3'
const marks='async function listMyMarks() {'
const src=read('dist-test/app.js').replace(marks,marks+" return [{subject:'Test',date:'2026-12-24',start:'10:20',grade:5,attendance:'present'}];")
const wait=ms=>new Promise(r=>setTimeout(r,ms))
for(const [now,weekend] of [['2026-12-26T17:08',0],['2026-12-27T17:08',0],['2026-12-26T17:08',6],['2026-12-27T17:08',7]]){
 const fixture=structuredClone(snap);if(weekend)fixture.homework.push({id:'weekend-test',groupId,dueDate:weekend===6?'2026-12-26':'2026-12-27',subject:'Weekend test',text:'Task'})
 const w=new JSDOM(read('index.html'),{url:'https://example.test/chuikov-rasp/?now='+now,pretendToBeVisual:true,runScripts:'outside-only'}).window
 const d=w.document,errors=[];w.addEventListener('error',e=>errors.push(e.message));w.scrollTo=w.Element.prototype.scrollTo=w.Element.prototype.scrollIntoView=()=>{}
 w.matchMedia=q=>({matches:/max-width/.test(q),addEventListener(){},removeEventListener(){}})
 for(const [k,v] of Object.entries({rasp_selected_group_v3:groupId,rasp_schedule_view_v1:'simple',rasp_schedule_view_picked_v1:'1',rasp_db_v4:JSON.stringify(fixture),rasp_offline_snap_v1:JSON.stringify(fixture),rasp_session_v3:JSON.stringify({role:'starosta',groupId,codeId:'st_fixture',label:'Demo',token:'test-token'})}))w.localStorage.setItem(k,v)
 try{
 w.eval(read('public/boot-gate.js'));w.eval(src);await wait(1800)
 const nav=i=>d.querySelector('nav.nav > button:nth-child('+i+')').click()
 const strip='[data-tab="schedule"] .days',hw='.study-panel .days',j='.journal-date-strip'
 const list=sel=>[...d.querySelectorAll(sel+' [data-day]')].map(x=>Number(x.dataset.day))
 const active=sel=>Number(d.querySelector(sel+' .active')?.dataset.day)
 const click=(sel,day)=>{const b=d.querySelector(sel+' [data-day="'+day+'"]');assert.ok(b,sel+day);b.click()}
 const expected=weekend?[1,2,3,4,5,weekend]:[1,2,3,4,5]
 nav(2);assert.deepEqual(list(strip),expected);assert.equal(active(strip),expected.at(-1))
 const range=d.querySelector('[data-tab="schedule"] .week-nav-label .mobile-only').textContent
 const initial=d.querySelector(strip)
 for(const x of [4,2,expected.at(-1),5,expected.at(-1)]){click(strip,x);assert.deepEqual(list(strip),expected);assert.equal(active(strip),x);assert.equal(d.querySelector(strip),initial);assert.equal(d.querySelector('[data-tab="schedule"] .week-nav-label .mobile-only').textContent,range)}
 nav(1);nav(2);assert.deepEqual(list(strip),expected)
 const prev=d.querySelector('[data-tab="schedule"] .week-nav-btn:first-child');prev.click();click(strip,1);d.querySelector('[data-tab="schedule"] .week-nav-label').click();assert.deepEqual(list(strip),expected)
 nav(3);assert.deepEqual(list(j),expected)
 for(const x of [3,expected.at(-1),1]){click(j,x);assert.deepEqual(list(j),expected);assert.equal(active(j),x)}
 d.querySelector('.journal-today').click();assert.equal(active(j),expected.at(-1));assert.deepEqual(list(j),expected)
 d.querySelector('.study-tab:last-child').click();assert.deepEqual(list(hw),expected)
 const hstrip=d.querySelector(hw)
 for(const x of [4,expected.at(-1),2,expected.at(-1)]){click(hw,x);assert.deepEqual(list(hw),expected);assert.equal(active(hw),x);assert.equal(d.querySelector(hw),hstrip)}
 click(hw,expected.at(-1));assert.deepEqual(list(hw),expected);assert.equal(d.querySelector(hw+' .active'),null)
 nav(2);assert.deepEqual(list(strip),expected)
 await wait(300);assert.deepEqual(errors,[]);console.log('PASS stable weekend',now,weekend,'schedule, diary, homework, week return, tabs, filter reset')
 }finally{w.close()}
}
