// Standard full-time SPO duration by entry qualification; individual plans may differ.
// PD: orders 509 (2014), 3 (2025); law: order 798 (2023); IBAS: 1553 (2016); EBAS: 2 (2023).
const durations = {
  'ПД': { 9: 7, 11: 5 },
  'Ю': { 9: 6, 11: 4 },
  'ПСА': { 9: 6, 11: 4 },
  'ПСО': { 9: 6, 11: 4 },
  'ИБАС': { 9: 8, 11: 6 },
  'ЭБАС': { 9: 8, 11: 6 },
}
export function academicYear(date) {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(date || '')
  if (!match || +match[2] < 1 || +match[2] > 12) return null
  return +match[1] - Number(+match[2] < 9)
}
function termKey(year, half) {
  return year + '–' + (year + 1) + ' · ' + half + ' семестр'
}
export function termOf(date) {
  const year = academicYear(date)
  if (year == null) return ''
  const month = +date.slice(5, 7)
  return termKey(year, month >= 9 || month === 1 ? 1 : 2)
}
export function academicPeriods(group, semesterLabel, today, dates = []) {
  const observed = new Set(dates.map(termOf).filter(Boolean))
  const currentKey = termOf(today)
  const ref = /^(\d{4})\s*[-–—]\s*(\d{4})/.exec(semesterLabel || '')
  const refYear = ref && +ref[2] === +ref[1] + 1 ? +ref[1] : academicYear(today)
  const name = String(group?.name || '').toUpperCase()
  const prefix = /^(09|11)(0[1-4])(?=[-\sЮ])/.exec(name)
  // User-approved provisional cohort assumption for the four unprefixed 2026 groups.
  const assumed = /^(ИБАС|ЭБАС)-0[12]$/.test(name)
  const base = Number(group?.entryBase ?? prefix?.[1] ?? (assumed ? 9 : undefined))
  const course = Number(prefix?.[2] ?? (assumed ? 1 : undefined))
  const faculty = String(group?.faculty || '').toUpperCase()
  const count = Number(group?.semesterCount ?? durations[faculty]?.[base])
  const admission = Number(group?.admissionYear ?? (assumed ? 2026 : refYear != null && course ? refYear - course + 1 : NaN))
  const known = Number.isInteger(count) && count >= 1 && count <= 12
    && Number.isInteger(admission) && admission >= 2000 && admission <= 2100
    && (group?.admissionYear != null || course <= Math.ceil(count / 2))
  const entries = []
  let current = null
  if (known) {
    for (let n = 1; n <= count; n++) {
      const year = admission + Math.floor((n - 1) / 2)
      const key = termKey(year, n % 2 ? 1 : 2)
      const isCurrent = key === currentKey
      const future = !!currentKey && key > currentKey
      if (isCurrent) current = n
      entries.push({key, number:n, label: n + ' семестр · ' + Math.ceil(n / 2) + ' курс · ' + year + '–' + (year + 1) + (isCurrent ? ' · сейчас' : future ? ' · впереди' : ''), disabled: future && !observed.has(key)})
      observed.delete(key)
    }
  }
  for (const key of observed) entries.push({key, label:key + (known ? ' · архив' : ''), disabled:false})
  return {known, count:known ? count : null, current, entries:entries.sort((a,b)=>b.key.localeCompare(a.key)) }
}
