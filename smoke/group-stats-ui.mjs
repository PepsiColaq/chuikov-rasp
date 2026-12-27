import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8')
const source=process.env.RASP_STATS_SMOKE_APP?readFileSync(process.env.RASP_STATS_SMOKE_APP,'utf8'):read('dist-test/app.js')
const fn='async function fetchSiteStats() {'
assert.ok(source.includes(fn))
const app=source.replace(fn,fn+'return await window.__stats();')
const snap=JSON.parse(read('smoke/session-snap.json'))
const group=snap.groups.find(x=>x.name==='0903-ПД3')
const fixture={"todayUnique":10,"todayHits":18,"yesterdayUnique":8,"last7Unique":29,"last30Unique":43,"groupUsage":[{"groupId":"g_0903_пд3","groupName":"0903-ПД3","todayUnique":5,"last7Unique":13,"last30Unique":16},{"groupId":"g_0903_пд8","groupName":"0903-ПД8","todayUnique":3,"last7Unique":10,"last30Unique":14},{"groupId":"g_0903_пд6","groupName":"0903-ПД6","todayUnique":1,"last7Unique":4,"last30Unique":8},{"groupId":null,"groupName":"Без выбранной группы","todayUnique":1,"last7Unique":2,"last30Unique":5}]}
const wait=ms=>new Promise(r=>setTimeout(r,ms))
for(const [role,payload] of [['admin',fixture],['admin',{todayUnique:7,todayHits:9}],['guest',fixture]]){
  const w=new JSDOM(read('index.html'),{url:'https://example.test/chuikov-rasp/?now=2026-12-27T13:00',pretendToBeVisual:true,runScripts:'outside-only'}).window
  const d=w.document,errors=[]
  w.addEventListener('error',e=>errors.push(e.message))
  w.scrollTo=w.Element.prototype.scrollTo=w.Element.prototype.scrollIntoView=()=>{}
  w.matchMedia=q=>({matches:/max-width/.test(q),addEventListener(){},removeEventListener(){}})
  let requests=0
  w.__stats=async()=>{requests++;return structuredClone(payload)}
  for(const [k,v] of Object.entries({rasp_selected_group_v3:group.id,rasp_db_v4:JSON.stringify(snap),rasp_offline_snap_v1:JSON.stringify(snap)}))w.localStorage.setItem(k,v)
  if(role==='admin')w.localStorage.setItem('rasp_session_v3',JSON.stringify({role,groupId:group.id,codeId:'admin_test',label:'Demo',token:'fake-admin'}))
  try{
    w.eval(read('public/boot-gate.js'));w.eval(app);await wait(1800)
    d.querySelector('nav.nav > button:nth-child(5)').click()
    const acc=[...d.querySelectorAll('.admin-acc-head')].find(x=>x.textContent.includes('Посещения'))
    if(role!=='admin'){assert.equal(acc,undefined);assert.equal(requests,0)}
    else{
      assert.ok(acc);acc.click();await wait(150)
      const usage=d.querySelector('.stats-group-usage');assert.ok(usage);assert.match(usage.textContent,/Посещения по группам/)
      assert.equal(requests,1)
      if(!payload.groupUsage){assert.match(usage.textContent,/пока недоступна/);assert.equal(usage.querySelector('.stats-group-row'),null)}
      else{
        assert.match(usage.querySelector('.stats-group-summary').textContent,/Групп: 3 · Браузеров: 29/)
        const btn=period=>usage.querySelector('[data-period="'+period+'"]')
        const head=()=>[...usage.querySelectorAll('.stats-group-row-head')].map(e=>[e.querySelector('.stats-group-name').textContent,e.querySelector('strong').textContent])
        assert.equal(btn('last7Unique').getAttribute('aria-pressed'),'true')
        assert.deepEqual(head()[0],['0903-ПД3','13'])
        assert.ok(head().some(x=>x[0]==='Без выбранной группы'&&x[1]==='2'))
        btn('todayUnique').click();assert.match(usage.querySelector('.stats-group-summary').textContent,/Браузеров: 10/);assert.equal(head()[0][1],'5')
        btn('last30Unique').click();assert.match(usage.querySelector('.stats-group-summary').textContent,/Браузеров: 43/);assert.equal(head()[0][1],'16')
        assert.equal(btn('last30Unique').getAttribute('aria-pressed'),'true')
      }
    }
    await wait(100);assert.deepEqual(errors,[])
    console.log('PASS group stats UI',role,payload.groupUsage?'group breakdown':'fallback')
  }finally{w.close()}
}
