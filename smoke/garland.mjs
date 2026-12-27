import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')
const src=read('dist-test/app.js'),fn='async function setAppSettings(patch = {}) {'
assert.ok(src.includes(fn))
// Only the fixture changes, never an actual database or student's data.
const app=src.replace(fn,fn+' Object.assign(db,patch);return getAppSettings(); ')
const groupId=read('smoke/diary.mjs').match(/const groupId = '([^']+)'/)[1]
const snap=JSON.parse(read('smoke/session-snap.json'))
const key='rasp_winter_garland_mode_v2'
const wait=ms=>new Promise(r=>setTimeout(r,ms))
for(const [role,on,saved] of [['guest',true],['guest',false],['student',true],['admin',true],['guest',true,'warm']]) {
  const {window:w}=new JSDOM(read('index.html'),{url:'https://example.test/chuikov-rasp/?now=2026-12-25T10:22',pretendToBeVisual:true,runScripts:'outside-only'})
  const doc=w.document;const errors=[];w.addEventListener('error',e=>errors.push(e.message))
  w.scrollTo=w.Element.prototype.scrollTo=w.Element.prototype.scrollIntoView=()=>{}
  w.matchMedia=q=>({matches:/max-width/.test(q),addEventListener(){},removeEventListener(){}})
  const fixture={...snap,winterSnowEnabled:true,winterGarlandEnabled:on}
  for(const [k,v] of Object.entries({rasp_selected_group_v3:groupId,rasp_schedule_view_v1:'simple',rasp_schedule_view_picked_v1:'1',rasp_db_v4:JSON.stringify(fixture),rasp_offline_snap_v1:JSON.stringify(fixture)}))w.localStorage.setItem(k,v)
  // Ignore the old preference once, but preserve a choice made after this update.
  w.localStorage.setItem('rasp_winter_garland_mode_v1','off')
  if(saved)w.localStorage.setItem(key,saved)
  if(role!=='guest')w.localStorage.setItem('rasp_session_v3',JSON.stringify({role,groupId,codeId:role==='admin'?'admin_demo':'st_demo',label:'Demo',token:'test-token'}))
  try{
    w.eval(read('public/boot-gate.js'));w.eval(app);await wait(1800);doc.querySelector('nav.nav > button:nth-child(5)').click();await wait(250)
    if(role==='admin'){doc.querySelector('[data-section=site]').click();doc.querySelector('#admin-acc-winter .admin-acc-head').click();await wait(250)}
    const personal=()=>doc.querySelector('.garland-preference'),select=()=>personal().querySelector('select'),global=()=>doc.querySelector('.garland-global-setting'),layer=()=>doc.querySelector('.winter-garland'),snow=()=>doc.querySelector('.winter-snow'),snowGlobal=()=>doc.querySelector('.winter-snow-setting:not(.winter-snow-personal)')
    const choose=v=>{select().value=v;select().dispatchEvent(new w.Event('change',{bubbles:true}))}
    assert.ok(personal());assert.equal(personal().hidden,!on);assert.equal(!!global(),role==='admin');assert.equal(!!layer(),on);assert.ok(snow())
    if(on){
      const initial=layer()
      assert.equal(select().value,saved||'stars');assert.equal(initial.dataset.mode,saved||'stars')
      for(const mode of ['wave','warm','ice','stars','steady','twinkle']){choose(mode);assert.equal(layer(),initial);assert.equal(layer().dataset.mode,mode);assert.equal(w.localStorage.getItem(key),mode)}
      choose('off');assert.equal(layer(),null);assert.ok(snow());assert.equal(w.localStorage.getItem(key),'off');doc.querySelector('nav.nav > button:nth-child(1)').click();doc.querySelector('nav.nav > button:nth-child(5)').click();assert.equal(select().value,'off');assert.equal(layer(),null)
    }
    if(role==='admin'){
      global().click();await wait(200);assert.equal(global().getAttribute('aria-checked'),'false');assert.equal(personal().hidden,true);assert.equal(layer(),null);assert.ok(snow());assert.equal(snowGlobal().getAttribute('aria-checked'),'true')
      global().click();await wait(200);assert.equal(global().getAttribute('aria-checked'),'true');assert.equal(personal().hidden,false);assert.equal(select().value,'off');assert.equal(layer(),null);choose('warm');assert.equal(layer().dataset.mode,'warm')
      snowGlobal().click();await wait(200);assert.equal(snow(),null);assert.ok(layer());assert.equal(global().getAttribute('aria-checked'),'true')
      global().click();await wait(200);assert.equal(layer(),null);assert.equal(snow(),null)
    }else if(on){choose('wave');assert.equal(layer().dataset.mode,'wave');assert.ok(snow())}
    assert.deepEqual(errors,[]);console.log('Winter garland:',role,'global='+on,'passed')
  }finally{w.close()}
}
