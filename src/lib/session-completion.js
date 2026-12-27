
import { termOf } from './academic-periods.js'
import { scoreText } from './diary.js'

const norm = v => String(v||'').normalize('NFC').trim().toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ')
const kindKey = v => norm(v).replace(/[.\s]+/g,'')
const key = (name,kind) => norm(name)+'|'+kindKey(kind)
const startKey = v => String(v||'').slice(0,5)
const validGrade = v => Number.isInteger(Number(v)) && Number(v)>=2 && Number(v)<=5
function endMinutes(value) {
  const match=String(value||'').match(/^(\d{1,2}):(\d{2})/)
  return match && +match[1]<24 && +match[2]<60 ? +match[1]*60 + +match[2] : null
}
function rankOf(r) {
  const time=Date.parse(r.at||r.updatedAt||r.createdAt||'')
  return Number.isFinite(time)?time:0
}
function latest(a,b) { return String(a.date).localeCompare(String(b.date)) || startKey(a.start).localeCompare(startKey(b.start)) || rankOf(a)-rankOf(b) }
function required(slot) {
  return !!slot.date && !!norm(slot.subject) && !/консультац|организационн|установочн/.test(norm(slot.kind))
}
export function sessionProgress(rows, schedule, selected, nowDate, nowMinutes) {
  const all=(Array.isArray(schedule)?schedule:[]).filter(required).sort((a,b)=>a.date.localeCompare(b.date)||String(a.end||a.start).localeCompare(String(b.end||b.start)))
  const terms=[...new Set(all.map(s=>termOf(s.date)))].filter(Boolean).sort()
  const current=termOf(nowDate)
  const term=selected || (terms.includes(current)?current:terms.filter(t=>t<=current).at(-1)||terms[0]) || current
  const slots=all.filter(s=>termOf(s.date)===term)
  const expected=new Map()
  for (const slot of slots) {
    const k=key(slot.subject,slot.kind)
    if(!expected.has(k)) expected.set(k,{key:k,subject:slot.subject,kind:slot.kind,slots:[]})
    expected.get(k).slots.push(slot)
  }
  const last=slots.at(-1),end=endMinutes(last?.end)
  const ended=!!last && (nowDate>last.date || (Number.isFinite(nowMinutes)&&nowDate===last.date&&end!==null&&nowMinutes>=end))
  const relevant=(Array.isArray(rows)?rows:[]).filter(r=>termOf(r.date)===term)
  let count=0,fives=0,n=0,sum=0
  const missing=[]
  for(const entry of expected.values()) {
    // Match legitimate assessment slots exactly; a recorded retake with the same subject and assessment type can complete it too.
    const candidates=relevant.filter(r=>entry.slots.some(s=>s.date===r.date&&startKey(s.start)===startKey(r.start)&&norm(s.subject)===norm(r.subject)) ||
      (String(r.sessionKind||'').trim()&&key(r.subject,r.sessionKind)===entry.key))
    const grades=candidates.filter(r=>validGrade(r.grade)).sort(latest)
    if(grades.length) {
      const grade=Number(grades.at(-1).grade);count++;sum+=grade;if(grade===5)fives++
    } else if(candidates.some(r=>r.attendance==='absent')) n++
    else missing.push(entry)
  }
  const total=expected.size, completed=count+n
  const ready=!!total&&ended&&completed===total
  const trueAverage=count?scoreText(sum/count):'—'
  // An explicit N is a recorded result, not a grade. For game ranking only it has the weight of an unsatisfactory result.
  const awardScore=ready?scoreText((sum+2*n)/total):null
  const result=ready?{term,average:trueAverage,awardScore,count,subjects:new Set(slots.map(s=>norm(s.subject))).size,fives,absent:n,total}:null
  return {term,total,completed,missing,ended,ready,endDate:last?.date||'',endTime:last?.end||'',result}
}
