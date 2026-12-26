import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')
const snap=JSON.parse(read('smoke/session-snap.json'))
const group=snap.groups.find(g=>g.name==='0903-ПД3'),source=read('dist-test/app.js')
const fn='async function teacherRpc(name, args = {}) {'
assert.ok(source.includes(fn))
const app=source.replace(fn,fn+'return await window.__teachers(name,args);')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
for(const role of ['guest','admin','teacher']){
 const w=new JSDOM(read('index.html'),{url:'https://example.test/chuikov-rasp/?now=2026-12-24T11:00',pretendToBeVisual:true,runScripts:'outside-only'}).window
 const d=w.document,errors=[];w.addEventListener('error',e=>errors.push(e.message));w.scrollTo=w.Element.prototype.scrollTo=w.Element.prototype.scrollIntoView=()=>{}
 w.matchMedia=q=>({matches:/max-width/.test(q),addEventListener(){},removeEventListener(){}});w.confirm=()=>true
 const slot={lesson_id:'l_teacher',group_id:group.id,group_name:group.name,subject:'Тестовый предмет',teacher:'Педагог Т.Т.',slot_start:'09:00',slot_end:'10:10',room:'101'}
 const initial={aliasKey:'педагогтт',label:'Педагог Т.Т.',id:null,hasCode:false,suggested:[{groupId:group.id,groupName:group.name,subject:slot.subject,subjectKey:'тестовый предмет'}],scope:[]}
 let rows=[initial],students=[{id:'student1',fullName:'Тестовый Студент',attendance:'',grades:[]}],issued=false
 w.__teachers=async(name,args)=>{
  if(name==='rasp_teacher_admin_directory')return structuredClone(rows)
  if(name==='rasp_teacher_admin_issue'){issued=true;rows[0]={...initial,id:'t_demo',hasCode:true,scope:initial.suggested.map(x=>({...x,mode:'schedule'}))};return{id:'t_demo',code:'TEACH-DEMO'} }
  if(name==='rasp_teacher_lessons')return [slot]
  if(name==='rasp_teacher_journal')return{lesson:slot,students:structuredClone(students)}
  if(name==='rasp_teacher_grade_add'){students[0].grades.push({id:'g1',value:args.p_value,kind:args.p_kind,mine:true});return{id:'g1'}}
  if(name==='rasp_teacher_mark'){students[0].attendance=args.p_attendance;return{ok:true}}
  if(name==='rasp_teacher_grade_delete'){students[0].grades=[];return{ok:true}}
  throw Error('unexpected '+name)
 }
 for(const [k,v] of Object.entries({rasp_selected_group_v3:group.id,rasp_db_v4:JSON.stringify(snap),rasp_offline_snap_v1:JSON.stringify(snap)}))w.localStorage.setItem(k,v)
 if(role!=='guest')w.localStorage.setItem('rasp_session_v3',JSON.stringify({role,groupId:group.id,codeId:role==='teacher'?'t_demo':'admin_test',label:'Demo',token:'fake'}))
 try {
  w.eval(read('public/boot-gate.js'));w.eval(app);await wait(1500)
  if(role==='guest'){
   d.querySelector('nav.nav > button:nth-child(5)').click()
   assert.match(d.querySelector('.more-login').textContent,/Код выдаёт админ. Напишите в поддержку/)
   assert.ok(d.querySelector('#more-login-code').getAttribute('aria-label'))
   assert.equal([...d.querySelectorAll('.more-login label')].some(l=>l.textContent==='Код доступа'),false)
  }else if(role==='admin'){
   d.querySelector('nav.nav > button:nth-child(5)').click()
   const teacher=[...d.querySelectorAll('.admin-acc-head')].find(x=>x.textContent.includes('Преподаватели'));assert.ok(teacher);teacher.click();await wait(150)
   d.querySelector('.teacher-admin-head').click();const issue=[...d.querySelectorAll('.teacher-admin-card button')].find(b=>b.textContent==='Создать код');assert.ok(issue);issue.click();await wait(250)
   assert.ok(issued);assert.equal(d.querySelector('.teacher-issued input').value,'TEACH-DEMO');assert.match(d.querySelector('.teacher-admin-card').textContent,/Код выдан/)
  }else{
   d.querySelector('nav.nav > button:nth-child(3)').click();await wait(200)
   assert.ok(d.querySelector('.teacher-study'));assert.equal(d.querySelector('.study-group-gate'),null)
   d.querySelector('.teacher-lesson-button').click();await wait(150)
   const grade=[...d.querySelectorAll('.teacher-grade-buttons button')].find(b=>b.textContent==='5');grade.click();await wait(150)
   assert.equal(students[0].grades.length,1);assert.match(d.querySelector('.teacher-existing-grades').textContent,/5/)
   const attend=[...d.querySelectorAll('.teacher-attendance button')].find(b=>b.textContent==='Был');attend.click();await wait(150)
   assert.equal(students[0].attendance,'present')
   d.querySelector('.teacher-grade-delete').click();await wait(150);assert.equal(students[0].grades.length,0)
   assert.equal(d.querySelector('.admin-panel'),null)
  }
  await wait(300);assert.deepEqual(errors,[]);console.log('PASS teacher UI',role)
 }finally{w.close()}
}
