import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { hedgedRead, isReadOnlyRequest, bindAvatarCandidates } from '../src/lib/transport.js'
const routes=[{kind:'direct',href:'direct'},{kind:'proxy',href:'proxy'}]
assert.equal(isReadOnlyRequest('POST','/rest/v1/rpc/rasp_list_students'),true)
assert.equal(isReadOnlyRequest('POST','/rest/v1/rpc/rasp_list_students_archive'),true)
for(const n of ['rasp_add_grade','rasp_set_student_code','rasp_import_session','rasp_login','rasp_session','rasp_my_marks'])assert.equal(isReadOnlyRequest('POST','/rest/v1/rpc/'+n),false,n)
assert.equal(isReadOnlyRequest('GET','/rest/v1/groups'),true)
let called=[],aborted=false,preferred=''
const result=await hedgedRead(routes,{},(href,init)=>{called.push(href);if(href==='proxy')return Promise.resolve(new Response('ok',{status:200}));return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{aborted=true;reject(Error('aborted'))},{once:true}))},kind=>preferred=kind,{delay:5})
assert.equal(await result.text(),'ok');assert.equal(preferred,'proxy');assert.equal(aborted,true);assert.deepEqual(called,['direct','proxy'])
called=[]
const gateway=await hedgedRead(routes,{},(href)=>{called.push(href);return Promise.resolve(new Response(href,{status:href==='direct'?503:200}))},kind=>preferred=kind,{delay:1000})
assert.equal(await gateway.text(),'proxy');assert.deepEqual(called,['direct','proxy'])
called=[]
const forbidden=await hedgedRead(routes,{},href=>{called.push(href);return Promise.resolve(new Response('forbidden',{status:403}))},()=>{},{delay:10})
assert.equal(forbidden.status,403);assert.deepEqual(called,['direct'])
await assert.rejects(hedgedRead(routes,{},()=>Promise.reject(Error('offline')),()=>{},{delay:1}),/offline/)
const w=new JSDOM('<body><button><img></button></body>',{url:'https://example.test/'}).window
const d=w.document,img=d.querySelector('img'),fallback=()=>d.createElement('span')
bindAvatarCandidates(img,['https://direct.test/a.png','https://proxy.test/a.png'],fallback,{firstMs:10,nextMs:10})
assert.equal(img.src,'https://direct.test/a.png');img.dispatchEvent(new w.Event('error'))
assert.equal(img.src,'https://proxy.test/a.png');img.dispatchEvent(new w.Event('load'));assert.equal(d.querySelector('img'),img)
const broken=d.createElement('img');d.body.append(broken);bindAvatarCandidates(broken,['https://direct.test/a.png','https://proxy.test/a.png'],fallback,{firstMs:10,nextMs:10});broken.dispatchEvent(new w.Event('error'));broken.dispatchEvent(new w.Event('error'));assert.equal(broken.isConnected,false);assert.ok(d.querySelector('span'))
w.close();console.log('PASS mobile network read-only failover and avatar fallback')
