import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
const sw=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8')
const S='/chuikov-rasp/',CACHE='rasp-shell-v219',OLD='rasp-shell-v216'
const html='<html><script src="/chuikov-rasp/assets/new.js"></script><script src="/chuikov-rasp/boot-gate.js"></script><link href="/chuikov-rasp/assets/new.css" rel="stylesheet"></html>'
const oldHtml='<html><script src="/chuikov-rasp/assets/old.js"></script></html>'
const maps=new Map(),key=x=>typeof x==='string'?x:x.url
function getCache(name){if(!maps.has(name))maps.set(name,new Map());const m=maps.get(name);return{match:async q=>m.get(key(q))?.clone(),put:async(q,r)=>m.set(key(q),r.clone()),keys:async()=>[...m.keys()].map(url=>({url}))}}
const caches={open:async n=>getCache(n),keys:async()=>[...maps.keys()],delete:async n=>maps.delete(n),match:async q=>{for(const n of maps.keys()){const r=await getCache(n).match(q);if(r)return r}return undefined}}
const events={},calls=[]
const self={location:{origin:'https://example.test'},addEventListener:(n,fn)=>events[n]=fn,skipWaiting:async()=>{},clients:{claim:async()=>{}}}
const fetch=async (u)=>{calls.push(String(u));return new Response(u===S?html:'asset',{status:200})}
vm.runInNewContext(sw,{self,caches,fetch,URL,Response,AbortController,setTimeout,clearTimeout,Promise,console})
const cache=await caches.open(CACHE)
await cache.put(S,new Response(oldHtml));await cache.put(S+'assets/old.js',new Response('old'));await caches.open(OLD);await caches.open('another-application')
let response,background
events.fetch({request:{method:'GET',url:'https://example.test'+S,mode:'navigate',destination:'document'},respondWith:p=>response=p,waitUntil:p=>background=p})
assert.ok(response);assert.ok(background);assert.equal(await (await response).text(),oldHtml)
await background
assert.equal(await (await cache.match(S)).text(),html)
assert.ok(await cache.match(S+'assets/new.js'));assert.ok(await cache.match(S+'assets/new.css'))
const fetched=calls.length
events.fetch({request:{method:'GET',url:'https://example.test'+S,mode:'navigate',destination:'document'},respondWith:p=>response=p,waitUntil:p=>background=p})
await background;assert.equal(await(await response).text(),html);assert.equal(calls.length,fetched+1,'unchanged shell should not refetch assets')
let activation;events.activate({waitUntil:p=>activation=p});await activation
assert.ok(maps.has('another-application'));assert.ok(maps.has(CACHE));assert.ok(!maps.has(OLD))
console.log('PASS service worker background update, unchanged assets, unrelated caches')
