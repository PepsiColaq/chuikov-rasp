import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { academicPeriods, termOf } from '../src/lib/academic-periods.js'
const read = f => readFileSync(new URL('../' + f, import.meta.url), 'utf8')
const snap = JSON.parse(read('smoke/session-snap.json'))
const group = snap.groups.find(g=>g.name==='0903-ПД3')
const dates=['2026-12-10','2027-01-15','2025-02-01','2020-12-01']
const plan=academicPeriods(group,snap.semesterLabel,'2026-12-26',dates)
assert.equal(plan.count,7)
assert.equal(plan.current,5)
assert.equal(plan.entries.length,8)
assert.equal(plan.entries.find(e=>e.number===7).disabled,true)
assert.equal(plan.entries.find(e=>e.number===6).disabled,true)
assert.equal(plan.entries.find(e=>e.number===5).key,termOf('2027-01-15'))
assert.equal(academicPeriods(group,snap.semesterLabel,'2027-02-01').current,6)
assert.equal(plan.entries.find(e=>e.key===termOf('2020-12-01')).disabled,false)
for(const g of snap.groups) {
  const p=academicPeriods(g,snap.semesterLabel,'2026-12-26',dates)
  if(!/^(09|11)/.test(g.name)) { assert.equal(p.known,true,g.name); assert.equal(p.count,8,g.name); assert.equal(p.current,1,g.name); assert.equal(academicPeriods(g,'2027–2028','2027-12-26').current,3,g.name); continue }
  const expected=g.faculty==='ПД'?(g.name.startsWith('11')?5:7):['Ю','ПСА','ПСО'].includes(g.faculty)?6:8
  assert.equal(p.count,expected,g.name)
  assert.equal(p.current,2*Number(g.name.slice(2,4))-1,g.name)
}
assert.equal(academicPeriods({...group,admissionYear:2023,semesterCount:8},snap.semesterLabel,'2026-12-26').current,7)
assert.equal(termOf('2026-00-01'),'')
assert.equal(academicPeriods({name:'Другая группа',faculty:'ИБАС'},snap.semesterLabel,'2026-12-26').known,false)
const app=read('dist-test/app.js')
const fn='async function listMyMarks() {'
assert.ok(app.includes(fn))
const foreign=snap.groups.find(g=>g.name==='1101-ПД1')
assert.ok(foreign)
for(const selectedGroup of [group, foreign]) for(const rows of [[{subject:'Тест',date:dates[0],start:'10:20',grade:5,attendance:'present'},{subject:'Архив',date:dates[3],start:'10:20',grade:4,attendance:'present'}],[]]){
 const {window:w}=new JSDOM(read('index.html'),{url:'https://example.test/chuikov-rasp/?now=2026-12-26T17:08',pretendToBeVisual:true,runScripts:'outside-only'})
 const errors=[];w.addEventListener('error',e=>errors.push(e.message))
 w.scrollTo=w.Element.prototype.scrollTo=w.Element.prototype.scrollIntoView=()=>{}
 w.matchMedia=q=>({matches:/max-width/.test(q),addEventListener(){},removeEventListener(){}})
 for(const [k,v] of Object.entries({rasp_selected_group_v3:selectedGroup.id,rasp_db_v4:JSON.stringify(snap),rasp_offline_snap_v1:JSON.stringify(snap),rasp_session_v3:JSON.stringify({role:'starosta',groupId:group.id,label:'Демо',codeId:'st_demo'})}))w.localStorage.setItem(k,v)
 try {
  w.eval(read('public/boot-gate.js'));w.eval(app.replace(fn,fn+'return '+JSON.stringify(rows)+';'))
  const wait=ms=>new Promise(r=>setTimeout(r,ms));await wait(1800)
  w.document.querySelector('nav.nav > button:nth-child(3)').click();await wait(150)
  const gate=w.document.querySelector('.study-group-gate')
  if(selectedGroup===foreign) {
    assert.match(gate.textContent,/1101-ПД1/)
    assert.match(gate.textContent,/0903-ПД3/)
    assert.equal(w.document.querySelector('.diary-period'),null)
    gate.querySelector('.study-own-group').click();await wait(250)
    assert.equal(w.localStorage.getItem('rasp_selected_group_v3'),group.id)
    assert.equal(w.document.querySelector('.study-group-gate'),null)
  } else assert.equal(gate,null)
  const filter=w.document.querySelector('.diary-period');assert.ok(filter)
  assert.match(w.document.querySelector('.diary-period-info').textContent,/5 из 7/)
  assert.equal(filter.options.length,rows.length?9:8)
  const future=[...filter.options].find(o=>o.textContent.startsWith('7 семестр'));assert.equal(future.disabled,true)
  const current=[...filter.options].find(o=>o.textContent.startsWith('5 семестр'));assert.equal(current.disabled,false)
  filter.value=current.value;filter.dispatchEvent(new w.Event('change'))
  assert.equal(!!w.document.querySelector('.diary-body .diary-empty'),!rows.length)
  filter.value=termOf('2024-12-01');filter.dispatchEvent(new w.Event('change'))
  assert.ok(w.document.querySelector('.diary-body .diary-empty'))
  w.document.querySelectorAll('.diary-switch button')[1].click()
  assert.match(w.document.querySelector('.diary-body').textContent,/В сессии пока нет записей/)
  await wait(300);assert.deepEqual(errors,[])
 }finally{w.close()}
}
console.log('PASS academic periods: 60 groups, January, archive, empty periods, all modes')
