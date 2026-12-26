import assert from 'node:assert/strict'
import { summarizeSessionImport } from '../src/lib/session-import-diff.js'
const row=(groupId,date,start,subject='Право',room='413')=>({groupId,date,start,end:'11:30',subject,room,teacher:'Тест',kind:'Экзамен',remote:false})
const a=row('g1','2026-12-24','10:20')
const b=row('g1','2026-12-25','10:20')
const c=row('g2','2026-12-24','10:20')
const d=row('g2','2026-12-25','10:20')
const out=row('g3','2026-12-25','10:20')
const otherDate=row('g1','2026-12-26','10:20')
const existing=[a,b,c,d,out,otherDate]
const incoming=[{...a,room:'514'},d]
const replace=summarizeSessionImport(incoming,existing,true)
assert.deepEqual([replace.added,replace.changed,replace.removed,replace.unchanged,replace.outsideInput],[0,1,2,1,2])
assert.ok(replace.perGroup.every(g=>g.groupId!=='g3'))
const append=summarizeSessionImport(incoming,existing,false)
assert.deepEqual([append.added,append.changed,append.removed,append.duplicates,append.outsideInput],[2,0,0,1,0])
const empty=summarizeSessionImport([],existing,true)
assert.equal(empty.removed,0)
assert.equal(empty.affectedGroups,0)
console.log('PASS import preview: exact changes, cross-group/date deletion warning, duplicates and empty import')
