import assert from 'node:assert/strict'
import {createVisitTracker} from '../src/lib/visit-tracking.js'
const calls=[]
const map=new Map()
const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)}
let date=new Date('2026-12-27T13:00:00Z')
let release
const gate = new Promise(r=>release=r)
let failNext=false
const tracker=createVisitTracker({
  rpc:async(name,args)=>{
    calls.push([name,args])
    if(calls.length===1)await gate
    if(failNext){failNext=false;return{error:'offline'}}
    return{error:null}
  },
  visitorId:()=> 'browser-fixture',
  storage:()=>storage,
  now:()=>date,
})
const initial=tracker.trackVisit('g1'),firstSwitch=tracker.trackGroupSelection('g2'),secondSwitch=tracker.trackGroupSelection('g1')
await Promise.resolve()
assert.equal(calls.length,1)
assert.equal(calls[0][0],'rasp_track_visit')
release()
await Promise.all([initial,firstSwitch,secondSwitch])
assert.deepEqual(calls.map(([name,args])=>[name,args.p_group_id]),[['rasp_track_visit','g1'],['rasp_track_group_selection','g2'],['rasp_track_group_selection','g1']])
assert.ok(calls.every(([,args])=>Object.keys(args).join(',')==='p_visitor_id,p_group_id'))
await tracker.trackGroupSelection('g1')
await tracker.trackVisit('g1')
assert.equal(calls.length,3)
failNext=true
await tracker.trackGroupSelection('g2')
await tracker.trackGroupSelection('g2')
assert.equal(calls.length,5,'selection retries after an RPC error')
date=new Date('2026-12-28T13:00:00Z')
await tracker.trackVisit('g2')
assert.equal(calls.at(-1)[0],'rasp_track_visit')
const brokenStorage=createVisitTracker({
  rpc:async(name,args)=>{calls.push([name,args]);return{}},
  visitorId:()=> 'private-browser',
  storage:()=>{throw new Error('disabled')},
  now:()=>date,
})
const previousCount=calls.length
await brokenStorage.trackGroupSelection('g3')
await brokenStorage.trackGroupSelection('g3')
await brokenStorage.trackVisit('g3')
assert.equal(calls.length,previousCount+1,'fallback memory and initial selection avoid extra hits')
const legacy=new Map([['rasp_tracked_session','1']])
const upgraded=createVisitTracker({rpc:async(name,args)=>{calls.push([name,args]);return{}},visitorId:()=> 'legacy-browser',storage:()=>({getItem:k=>legacy.get(k),setItem:(k,v)=>legacy.set(k,v)}),now:()=>date})
await upgraded.trackVisit('g5')
assert.equal(calls.at(-1)[0],'rasp_track_group_selection')
console.log('PASS anonymous visit tracker: serialized first visit/switches, per-day dedupe, retry, legacy tabs, private browser fallback')
