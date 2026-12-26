import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')
const snap=JSON.parse(read('smoke/session-snap.json'))
const group=snap.groups.find(g=>g.name==='0903-ПД3'),other=snap.groups.find(g=>g.name==='1101-ПД1'),third=snap.groups.find(g=>g.name==='0903-ПД6')
const source=read('dist-test/app.js')
const fn='async function listStudents(groupId) {'
assert.ok(source.includes(fn))
const app=source.replace(fn,fn+'return await window.__studentRequest(groupId);')
const w=new JSDOM(read('index.html'),{url:'https://example.test/chuikov-rasp/?now=2026-12-26T17:08',pretendToBeVisual:true,runScripts:'outside-only'}).window
const d=w.document,errors=[];w.addEventListener('error',e=>errors.push(e.message));w.scrollTo=w.Element.prototype.scrollTo=w.Element.prototype.scrollIntoView=()=>{}
w.matchMedia=q=>({matches:/max-width/.test(q),addEventListener(){},removeEventListener(){}})
let fail=true
w.__studentRequest=async id=>{if(fail)throw Error('Нет связи с сервером');if(id===other.id)await new Promise(r=>setTimeout(r,150));return [{id:'s_'+id,fullName:id===other.id?'Старый Ответ':id===third.id?'Верный Ответ':'Тест Студент',role:'student',hasCode:true}]}
for(const [k,v] of Object.entries({rasp_selected_group_v3:group.id,rasp_db_v4:JSON.stringify(snap),rasp_offline_snap_v1:JSON.stringify(snap),rasp_session_v3:JSON.stringify({role:'admin',groupId:group.id,codeId:'admin_test',label:'Demo',token:'fake'})}))w.localStorage.setItem(k,v)
const wait=ms=>new Promise(r=>setTimeout(r,ms))
try{
 w.eval(read('public/boot-gate.js'));w.eval(app);await wait(1500)
 d.querySelector('nav.nav > button:nth-child(5)').click()
 const btn=[...d.querySelectorAll('.more-row')].find(x=>x.textContent.includes('Состав и коды группы'))
 assert.ok(btn);btn.click();await wait(100)
 const err=d.querySelector('.students-load-error');assert.ok(err)
 assert.match(err.textContent,/Нет связи/)
 assert.equal(d.querySelector('.students-list').textContent.includes('В группе пока нет студентов'),false)
 assert.equal(d.querySelector('.journal-code-row'),null)
 fail=false;d.querySelector('.students-retry').click();await wait(100)
 assert.match(d.querySelector('.students-list').textContent,/Тест/)
 const select=d.querySelector('.students-group-select')
 select.value=other.id;select.dispatchEvent(new w.Event('change'))
 select.value=third.id;select.dispatchEvent(new w.Event('change'))
 await wait(250)
 assert.match(d.querySelector('.students-list').textContent,/Верный/)
 assert.equal(d.querySelector('.students-list').textContent.includes('Старый'),false)
 await wait(250);assert.deepEqual(errors,[])
 console.log('PASS student codes retry and stale request protection')
}finally{w.close()}
