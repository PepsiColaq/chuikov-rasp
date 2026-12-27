import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')
const src=read('dist-test/app.js'),fn='async function setAppSettings(patch = {}) {'
assert.ok(src.includes(fn))
// Mock the server response; the test never sends settings to production.
const app=src.replace(fn,fn+' Object.assign(db,patch);return getAppSettings(); ')
const groupId=read('smoke/diary.mjs').match(/const groupId = '([^']+)'/)[1]
const snap=JSON.parse(read('smoke/session-snap.json'))
const key='rasp_winter_snow_personal_v1'
const wait=ms=>new Promise(r=>setTimeout(r,ms))
for(const [role,on] of [['guest',true],['guest',false],['student',true],['admin',true]]) {
  const {window:w}=new JSDOM(read('index.html'),{url:'https://example.test/chuikov-rasp/?now=2026-12-24T17:08',pretendToBeVisual:true,runScripts:'outside-only'})
  const doc=w.document;const errors=[];w.addEventListener('error',e=>errors.push(e.message))
  w.scrollTo=w.Element.prototype.scrollTo=w.Element.prototype.scrollIntoView=()=>{}
  w.matchMedia=q=>({matches:/max-width/.test(q),addEventListener(){},removeEventListener(){}})
  const fixture={...snap,winterSnowEnabled:on}
  for(const [k,v] of Object.entries({rasp_selected_group_v3:groupId,rasp_schedule_view_v1:'simple',rasp_schedule_view_picked_v1:'1',rasp_db_v4:JSON.stringify(fixture),rasp_offline_snap_v1:JSON.stringify(fixture)}))w.localStorage.setItem(k,v)
  if(role!=='guest')w.localStorage.setItem('rasp_session_v3',JSON.stringify({role,groupId,codeId:role==='admin'?'admin_demo':'st_demo',label:'Demo',token:'test-token'}))
  try{
    w.eval(read('public/boot-gate.js'));w.eval(app);await wait(1800);doc.querySelector('nav.nav > button:nth-child(5)').click();await wait(250)
    if(role==='admin'){doc.querySelector('[data-section=site]').click();doc.querySelector('#admin-acc-winter .admin-acc-head').click();await wait(250)}
    const personal=()=>doc.querySelector('.winter-snow-personal'),global=()=>doc.querySelector('.winter-snow-setting:not(.winter-snow-personal)'),layer=()=>doc.querySelector('.winter-snow')
    assert.ok(personal());assert.equal(personal().hidden,!on);assert.equal(!!global(),role==='admin');assert.equal(!!layer(),on)
    if(on){personal().click();assert.equal(personal().getAttribute('aria-checked'),'false');assert.equal(w.localStorage.getItem(key),'off');assert.equal(layer(),null);doc.querySelector('nav.nav > button:nth-child(1)').click();doc.querySelector('nav.nav > button:nth-child(5)').click();assert.equal(personal().getAttribute('aria-checked'),'false');assert.equal(layer(),null)}
    if(role==='admin'){
      global().click();await wait(200);assert.equal(global().getAttribute('aria-checked'),'false');assert.equal(personal().hidden,true);assert.equal(layer(),null)
      global().click();await wait(200);assert.equal(global().getAttribute('aria-checked'),'true');assert.equal(personal().hidden,false);assert.equal(personal().getAttribute('aria-checked'),'false');assert.equal(layer(),null);personal().click();assert.equal(!!layer(),true);assert.equal(global().getAttribute('aria-checked'),'true')
    }else if(on){personal().click();assert.equal(!!layer(),true);assert.equal(w.localStorage.getItem(key),'on')}
    if(layer()){const delays=[...layer().children].map(f=>parseFloat(f.style.getPropertyValue('--flake-delay')));assert.ok(delays.every(d=>d>=0),'Snow must fall from the top, never start mid-animation');assert.equal(Math.min(...delays),0);assert.ok(new Set(delays).size>1,'Snow starts in staggered waves')};assert.deepEqual(errors,[]);console.log('Winter preference:',role,'global='+on,'passed')
  }finally{w.close()}
}
