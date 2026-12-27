import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')
const snap=JSON.parse(read('smoke/session-snap.json'))
const mine=snap.groups.find(g=>g.name==='0903-ПД3'),other=snap.groups.find(g=>g.name==='1101-ПД1')
const source=read('dist-test/app.js')
const fn='async function listMyMarks() {'
assert.ok(source.includes(fn))
const app=source.replace(fn,fn+'return [];')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
for(const [role,id] of [['student','st_demo'],['starosta','gc_demo'],['admin','admin_demo'],['global','gc_global_demo'],['guest','']]){
 const w=new JSDOM(read('index.html'),{url:'https://example.test/chuikov-rasp/?now=2026-12-26T17:08',pretendToBeVisual:true,runScripts:'outside-only'}).window
 const d=w.document,errors=[];w.addEventListener('error',e=>errors.push(e.message));w.scrollTo=w.Element.prototype.scrollTo=w.Element.prototype.scrollIntoView=()=>{}
 w.matchMedia=q=>({matches:/max-width|pointer: coarse|prefers-color-scheme: dark/.test(q),addEventListener(){},removeEventListener(){}})
 for(const [k,v] of Object.entries({rasp_selected_group_v3:role==='global'?mine.id:other.id,rasp_db_v4:JSON.stringify(snap),rasp_offline_snap_v1:JSON.stringify(snap)}))w.localStorage.setItem(k,v)
 if(id)w.localStorage.setItem('rasp_session_v3',JSON.stringify(role==='global'?{role:'starosta',groupId:null,homeGroupId:mine.id,studentId:'st_global_demo',allGroups:true,codeId:id,label:'Demo',token:'test-'+id}:{role,groupId:mine.id,codeId:id,label:'Demo',token:'test-'+id}))
 try {
  w.eval(read('public/boot-gate.js'));assert.equal(d.documentElement.dataset.theme,'light')
  w.eval(app);await wait(1500)
  assert.equal(w.localStorage.getItem('rasp_theme_v1'),'light')
  const theme=d.querySelector('.mobile-theme')
  theme.click();assert.equal(w.localStorage.getItem('rasp_theme_v1'),'dark')
  w.eval(read('public/boot-gate.js'));assert.equal(d.documentElement.dataset.theme,'dark')
  theme.click();assert.equal(w.localStorage.getItem('rasp_theme_v1'),'light')
  d.querySelector('nav.nav > button:nth-child(3)').click();await wait(150)
  if(role==='student'||role==='starosta'){
   const gate=d.querySelector('.study-group-gate');assert.ok(gate)
   assert.match(gate.textContent,/1101-ПД1/);assert.match(gate.textContent,/0903-ПД3/)
   assert.equal(d.querySelector('.diary'),null)
   if(role==='student'){
    d.querySelector('nav.nav > button:nth-child(5)').click();await wait(150)
    assert.ok(d.querySelector('.cabinet-open'),'empty diary must remain reachable')
    d.querySelector('.cabinet-open').click()
   }else gate.querySelector('.study-own-group').click()
   await wait(250);assert.equal(w.localStorage.getItem('rasp_selected_group_v3'),mine.id)
   assert.equal(d.querySelector('.study-group-gate'),null)
  }else if(role==='global'){
   assert.ok(d.querySelector('.diary'));assert.ok(d.querySelector('.diary-period-info').textContent.includes('5'));assert.ok(d.querySelector('.diary-period-info').textContent.includes('7'));
  }else if(role==='admin'){
   assert.equal(d.querySelector('.study-group-gate'),null)
   assert.ok(d.querySelector('.journal-editor'));assert.equal(w.localStorage.getItem('rasp_selected_group_v3'),other.id)
  }else{
   assert.equal(d.querySelector('.study-group-gate'),null);assert.ok(d.querySelector('.grades-signin'))
   d.querySelector('.study-tab:last-child').click();assert.ok(d.querySelector('.study-panel .days'))
  }
  await wait(300);assert.deepEqual(errors,[])
  console.log('PASS study navigation and theme',role)
 }finally{w.close()}
}
