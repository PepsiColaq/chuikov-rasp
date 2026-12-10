// Структурная проверка SQL-файла перед тем, как отдавать его человеку.
//
// Полноценный парсер Postgres тут не нужен: 95% провалов в SQL Editor — это
// битый текст (обрезанная вставка, незакрытый $$). Ловим именно это:
//   • число $$ чётное;
//   • каждая функция: as $$ ... $$; — открылась и закрылась;
//   • внутри тела begin ... end; не разъехались;
//   • у каждой create-функции есть grant execute.

import fs from 'node:fs'

const file = process.argv[2] || 'supabase/avatar_for_everyone.sql'
const src = fs.readFileSync(file, 'utf8')
const lines = src.split(/\r?\n/)
let failed = 0
const check = (cond, msg) => {
  console.log((cond ? '✅ ' : '❌ ') + msg)
  if (!cond) failed++
}

// 1. Баланс $$
const dollars = (src.match(/\$\$/g) || []).length
check(dollars % 2 === 0, `$$ сбалансированы (${dollars}, должно быть чётно)`)

// 2. Разбор блоков as $$ ... $$;
const blocks = []
let open = null
lines.forEach((line, i) => {
  const n = (line.match(/\$\$/g) || []).length
  if (n === 0) return
  if (open == null) open = { start: i + 1 }
  else {
    blocks.push({ start: open.start, end: i + 1 })
    open = null
  }
})
check(open == null, 'нет незакрытого блока $$' + (open ? ` (открыт на строке ${open.start})` : ''))
check(blocks.length > 0, `блоков с телом: ${blocks.length}`)

// 3. У каждого блока перед ним должна быть шапка с create/returns/language
for (const b of blocks) {
  const header = lines.slice(Math.max(0, b.start - 12), b.start - 1).join('\n')
  const hasCreate = /create or replace function|create function/i.test(header)
  const hasReturns = /returns\s+\w+/i.test(header)
  const hasLang = /language\s+(plpgsql|sql)/i.test(header)
  check(
    hasCreate && hasReturns && hasLang,
    `блок ${b.start}–${b.end}: есть шапка create/returns/language`,
  )
  // Тело должно закрываться "$$;" — иначе следующий оператор склеится.
  check(/;\s*$/.test(lines[b.end - 1]), `блок ${b.start}–${b.end}: закрыт «$$;»`)
}

// 4. Функции vs grant
const fns = [...src.matchAll(/create or replace function\s+public\.(\w+)/gi)].map((m) => m[1])
const grants = [...src.matchAll(/grant execute on function\s+public\.(\w+)/gi)].map((m) => m[1])
check(fns.length > 0, `функций объявлено: ${fns.length} (${fns.join(', ')})`)
for (const fn of fns) {
  // Внутренние хелперы с «_» в начале вызываются только из других
  // security definer функций — им grant не нужен.
  if (fn.startsWith('_')) continue
  check(grants.includes(fn), `grant execute для ${fn}`)
}

// 5. begin/end внутри plpgsql-блоков
for (const b of blocks) {
  const body = lines.slice(b.start, b.end - 1).join('\n').toLowerCase()
  if (!/language\s+plpgsql/i.test(lines.slice(Math.max(0, b.start - 12), b.start - 1).join('\n'))) continue
  const begins = (body.match(/\bbegin\b/g) || []).length
  const ends = (body.match(/\bend\b/g) || []).length
  // end не может быть меньше begin: у if/loop тоже есть end, поэтому только нижняя граница
  check(ends >= begins, `блок ${b.start}–${b.end}: begin=${begins} end=${ends}`)
}

// 6. Висячие «from» без select — признак обрезанного текста.
//    Обычный перенос строки внутри select — норма, поэтому смотрим контекст.
const orphan = []
lines.forEach((line, i) => {
  if (!/^(from|where|and|or|into)\b/i.test(line.trim())) return
  // Смотрим назад до предыдущей точки с запятой — это и есть граница оператора.
  // Так длинный select с перечислением полей не считается «обрезанным»,
  // а реально потерянный select всё ещё ловится.
  let start = i - 1
  while (start >= 0 && !/;\s*$/.test(lines[start])) start--
  const stmt = lines.slice(start + 1, i).join(' ')
  if (!/\b(select|update|delete|insert|values|set)\b/i.test(stmt)) {
    orphan.push(`${i + 1}: ${line.trim().slice(0, 40)}`)
  }
})
check(
  orphan.length === 0,
  orphan.length ? 'висячие строки без select рядом: ' + orphan.join(' | ') : 'нет осиротевших from/where',
)

console.log(failed ? `\n❌ ПРОВАЛЕНО: ${failed}` : '\n✅ SQL ВЫГЛЯДИТ ЦЕЛЫМ')
process.exit(failed ? 1 : 0)
