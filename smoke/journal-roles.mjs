import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const src = read('dist-test/app.js')
const marksFn = 'async function listMyMarks() {'
const accessFn = 'async function resolveJournalEditor(session, groupId) {'
assert.ok(src.includes(marksFn) && src.includes(accessFn))
const app = src.replace(marksFn, marksFn + " return [{subject:'Test subject', attendance:'present',grade:5}]; ").replace(accessFn, accessFn + " if(session.codeId==='st_deputy'){journalCapabilityCache.set(journalCapabilityKey(session,groupId),{allowed:true,at:Date.now()});return true;} ")
const groupId = read('smoke/diary.mjs').match(/const groupId = '([^']+)'/)[1]
const snap = JSON.parse(read('smoke/session-snap.json'))
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
for(const [role,codeId,editor,own] of [['admin','admin_code',true,false],['starosta','st_linked',true,true],['starosta','gc_shared',true,false],['student','st_deputy',true,true],['student','st_regular',false,true],['curator','curator_multi',true,false],['curator','curator_other',false,false]]) {
  const {window:w}=new JSDOM(read('index.html'),{url:'https://example.test/chuikov-rasp/?now=2026-12-24T17:08',pretendToBeVisual:true,runScripts:'outside-only'})
  const doc=w.document; const errors=[]; w.addEventListener('error',e=>errors.push(e.message))
  w.scrollTo=w.Element.prototype.scrollTo=w.Element.prototype.scrollIntoView=()=>{}
  w.matchMedia=q=>({matches:/max-width/.test(q),addEventListener(){},removeEventListener(){}})
  const session={role,groupId,codeId,label:'Demo',token:'test-token-'+codeId}
  if(role==='curator'){const other=(snap.groups||[]).find(g=>g.id!==groupId)?.id;assert.ok(other);session.groupId=other;session.curatorGroupIds=codeId==='curator_multi'?[other,groupId]:[other];session.allGroups=false}
  for(const [k,v] of Object.entries({rasp_selected_group_v3:groupId,rasp_schedule_view_v1:'simple',rasp_schedule_view_picked_v1:'1',rasp_db_v4:JSON.stringify(snap),rasp_offline_snap_v1:JSON.stringify(snap),rasp_session_v3:JSON.stringify(session)}))w.localStorage.setItem(k,v)
  try {
    w.eval(read('public/boot-gate.js'));w.eval(app);await wait(1800);doc.querySelector('nav.nav > button:nth-child(3)').click();await wait(350)
    const pane=doc.querySelector('[data-tab="grades"]')
    assert.equal(!!pane.querySelector('.journal-editor'),editor,role+'/'+codeId+' editor')
    assert.equal(!!pane.querySelector('.diary'),own,role+'/'+codeId+' personal diary')
    if(own)assert.equal(pane.querySelector('.score-ring')?.textContent,'5,00')
    if(editor){const label=pane.querySelector('.journal-week-controls strong').textContent;pane.querySelector('.journal-week-controls button:last-child').click();await wait(260);assert.notEqual(doc.querySelector('[data-tab="grades"] .journal-week-controls strong')?.textContent,label)}
    assert.deepEqual(errors,[])
    console.log('Journal roles:',role,codeId,'editor='+editor,'personal='+own)
  }finally{w.close()}
}
