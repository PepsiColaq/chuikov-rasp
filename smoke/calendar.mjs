// Календарь на месяц: сетка, точки, переключение вида.
//
// Проверяем то, что легко сломать незаметно:
//   • первое число попадает в правильный столбец Пн–Вс;
//   • число клеток равно числу дней месяца;
//   • точки «пары» стоят только на днях с парами;
//   • красные точки явки приходят из дневника, а не из расписания;
//   • переключатель «Сетка / Неделя» меняет вид и запоминается.

import { JSDOM } from 'jsdom'
import fs from 'node:fs'

const bundle = fs.readFileSync('dist-test/app.js', 'utf8')
const html = fs
  .readFileSync('index.html', 'utf8')
  .replace(/<script src="\/chuikov-rasp\/boot-gate\.js[^>]*><\/script>/, '')
  .replace(/<script type="module" src="\/src\/main\.js"><\/script>/, '')
  .replace(/<script>[\s\S]*?<\/script>/g, '')

let failed = 0
const ok = (m) => console.log('✅ ' + m)
const bad = (m) => {
  console.log('❌ ' + m)
  failed++
}
const check = (cond, m) => (cond ? ok(m) : bad(m))

const tick = (ms) => new Promise((r) => setTimeout(r, ms))

function boot({ session = null, freezeAt = null, view = 'grid', marks = null } = {}) {
  const errors = []
  const dom = new JSDOM(html, {
    url: 'https://example.test/chuikov-rasp/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  const w = dom.window
  w.matchMedia = (q) => ({
    matches: false, media: q, addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {},
  })
  w.navigator.vibrate = () => true
  w.HTMLCanvasElement.prototype.getContext = () => null
  w.Element.prototype.animate = () => ({ finished: Promise.resolve(), cancel() {}, onfinish: null })
  w.Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(w, 'innerWidth', { value: 390, writable: true })
  Object.defineProperty(w, 'innerHeight', { value: 844, writable: true })
  w.addEventListener('error', (e) => errors.push(String(e.error?.stack || e.message)))
  w.console.error = (...a) => errors.push(a.map(String).join(' '))
  w.console.warn = () => {}
  w.console.log = () => {}

  if (freezeAt != null) {
    const RealDate = w.Date
    class FrozenDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) super(freezeAt)
        else super(...args)
      }
      static now() {
        return freezeAt
      }
    }
    w.Date = FrozenDate
  }

  w.localStorage.setItem('rasp_selected_group_v3', 'g_0903_пд3')
  w.localStorage.setItem('rasp_schedule_view_v1', view)
  if (session) w.localStorage.setItem('rasp_session_v3', JSON.stringify(session))

  w.eval(bundle)

  // Дневник подменяем: настоящий RPC в jsdom недоступен. Возвращаем ровно
  // тот набор отметок, который хотим увидеть точками.
  if (marks) {
    w.__RASP_TEST_MARKS__ = marks
  }

  return { w, errors }
}

const findBtn = (doc, re) => [...doc.querySelectorAll('#app nav.nav button')].find((b) => re.test(b.textContent || ''))

// ═══════════════════════════════════════════════════════════════════
// 1. Сетка строится
// ═══════════════════════════════════════════════════════════════════
console.log('── 1. Сетка месяца ──')
{
  // Декабрь 2026: 1-е — вторник.
  const { w, errors } = boot({ freezeAt: new Date('2026-12-08T12:00:00+03:00').getTime() })
  await tick(1800)
  const doc = w.document

  await findBtn(doc, /расписание/i)?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick(500)

  const cal = doc.querySelector('#app .cal-card')
  check(!!cal, 'календарь нарисован')
  if (!cal) {
    console.log('\n❌ ПРОВАЛЕНО: ' + failed)
    process.exit(1)
  }

  check(/декабрь/i.test(cal.textContent), `в заголовке декабрь (${cal.querySelector('.cal-title')?.textContent})`)

  const cellDays = [...cal.querySelectorAll('.cal-cell .cal-day')].map((n) => Number(n.textContent))
  check(cellDays.length === 31, `в декабре 31 число (найдено ${cellDays.length})`)

  // 1 декабря 2026 — вторник, значит перед ним ровно одна пустая клетка (Пн).
  const firstRow = cal.querySelector('.cal-week')
  const firstCells = [...firstRow.children]
  const idxOfOne = firstCells.findIndex((c) => c.querySelector?.('.cal-day')?.textContent === '1')
  check(idxOfOne === 1, `1 декабря стоит во второй колонке — вторник (индекс ${idxOfOne})`)

  const weeks = cal.querySelectorAll('.cal-week')
  check(weeks.length === 5, `пять строк недель (${weeks.length})`)

  const current = cal.querySelector('.cal-week.is-current')
  check(!!current, 'текущая неделя подсвечена')
  check(!!cal.querySelector('.cal-cell.is-today .cal-day'), 'сегодняшний день помечен')

  const uniq = [...new Set(errors)]
  check(uniq.length === 0, uniq.length ? `ошибок: ${uniq.length}` : 'ошибок в консоли нет')
}

// ═══════════════════════════════════════════════════════════════════
// 2. Точки: пары и явка
// ═══════════════════════════════════════════════════════════════════
console.log('\n── 2. Точки под числами ──')
{
  const { w, errors } = boot({ freezeAt: new Date('2026-12-08T12:00:00+03:00').getTime() })
  await tick(1800)
  const doc = w.document

  await findBtn(doc, /расписание/i)?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick(500)

  const cal = doc.querySelector('#app .cal-card')
  const withLessons = cal.querySelectorAll('.cal-cell.has-lessons')
  check(withLessons.length > 0, `дни с парами отмечены (${withLessons.length})`)

  // Точка «пары» есть ровно у дней с парами и ни у кого больше.
  const cellsWithDot = [...cal.querySelectorAll('.cal-cell')].filter((c) =>
    c.querySelector('.cal-dot:not(.is-attended):not(.is-skipped)'),
  )
  check(
    cellsWithDot.length === withLessons.length,
    `акцентная точка только там, где есть пары (${cellsWithDot.length} = ${withLessons.length})`,
  )

  // У админа нет своего дневника — красных точек быть не должно.
  const red = cal.querySelectorAll('.cal-cell .cal-dot.is-attended, .cal-cell .cal-dot.is-skipped')
  check(red.length === 0, `без дневника красных точек нет (${red.length})`)

  const uniq = [...new Set(errors)]
  check(uniq.length === 0, uniq.length ? `ошибок: ${uniq.length}` : 'ошибок в консоли нет')
}

// ═══════════════════════════════════════════════════════════════════
// 3. Клик по числу открывает этот день
// ═══════════════════════════════════════════════════════════════════
console.log('\n── 3. Клик по числу ──')
{
  const { w, errors } = boot({ freezeAt: new Date('2026-12-08T12:00:00+03:00').getTime() })
  await tick(1800)
  const doc = w.document

  await findBtn(doc, /расписание/i)?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick(500)

  const cal = doc.querySelector('#app .cal-card')
  // Берём 15 декабря — вторник, будний день.
  const cell = [...cal.querySelectorAll('.cal-cell')].find(
    (c) => c.querySelector('.cal-day')?.textContent === '15',
  )
  check(!!cell, 'клетка 15 декабря найдена')

  cell?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick(600)

  const sub = doc.querySelector('#app .muted')?.textContent || ''
  check(/15\.12\.2026/.test(doc.querySelector('#app')?.textContent || ''), 'после клика видна дата 15.12.2026')

  // Сетка остаётся на месте: человек выбрал день внутри календаря,
  // а не попросил убрать календарь.
  check(!!doc.querySelector('#app .cal-card'), 'календарь остался на месте')
  check(
    doc.querySelector('#app .cal-cell.is-selected .cal-day')?.textContent === '15',
    'выделено именно 15 число',
  )
  check(
    w.localStorage.getItem('rasp_schedule_view_v1') !== 'simple',
    'вид не переключился на «Неделю»',
  )
  void sub

  const uniq = [...new Set(errors)]
  check(uniq.length === 0, uniq.length ? `ошибок: ${uniq.length}` : 'ошибок в консоли нет')
}

// ═══════════════════════════════════════════════════════════════════
// 4. Переключатель вида
// ═══════════════════════════════════════════════════════════════════
console.log('\n── 4. Переключатель «Сетка / Неделя» ──')
{
  const { w, errors } = boot({ freezeAt: new Date('2026-12-08T12:00:00+03:00').getTime() })
  await tick(1800)
  const doc = w.document

  await findBtn(doc, /расписание/i)?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick(500)

  const toggle = doc.querySelector('#app .tab-pane[data-tab="schedule"] .sched-view-toggle')
  check(!!toggle, 'переключатель стоит внутри расписания')
  check(!doc.querySelector('.topbar .sched-view-toggle'), 'из шапки переключатель убран')
  const segs = [...(toggle?.querySelectorAll('.sched-view-seg') || [])]
  check(segs.length === 2, `два сегмента (${segs.length})`)
  check(segs[0]?.textContent === 'Сетка' && segs[1]?.textContent === 'Неделя', 'подписи «Сетка» и «Неделя»')
  check(segs[0]?.classList.contains('active'), 'по умолчанию активна «Сетка»')

  // Порядок в разметке: сначала переключатель, потом содержимое вида.
  const bar = doc.querySelector('#app .sched-view-bar')
  check(!!bar, 'переключатель в своей полосе .sched-view-bar')
  check(
    bar.compareDocumentPosition(doc.querySelector('#app .cal-card')) & w.Node.DOCUMENT_POSITION_FOLLOWING,
    'полоса стоит выше календаря',
  )

  // Переключаемся на неделю.
  segs[1]?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick(500)

  check(!doc.querySelector('#app .cal-card'), 'календарь исчез')
  check(!!doc.querySelector('#app .days'), 'появилась полоса дней недели')
  check(w.localStorage.getItem('rasp_schedule_view_v1') === 'simple', 'выбор запомнился')
  check(
    doc.querySelector('#app .sched-view-seg.active')?.textContent === 'Неделя',
    'активным стал сегмент «Неделя»',
  )
  const barWeek = doc.querySelector('#app .sched-view-bar')
  check(
    barWeek.compareDocumentPosition(doc.querySelector('#app .week-nav')) & w.Node.DOCUMENT_POSITION_FOLLOWING,
    'в «Неделе» полоса стоит ровно над «Эта неделя …»',
  )

  // И обратно.
  const back = [...doc.querySelectorAll('#app .sched-view-seg')][0]
  back?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick(500)
  check(!!doc.querySelector('#app .cal-card'), 'вернулись к сетке')
  check(w.localStorage.getItem('rasp_schedule_view_v1') === 'grid', 'снова запомнилось')

  const uniq = [...new Set(errors)]
  check(uniq.length === 0, uniq.length ? `ошибок: ${uniq.length}` : 'ошибок в консоли нет')
}

// ═══════════════════════════════════════════════════════════════════
// 5. Переключатель живёт только на расписании
// ═══════════════════════════════════════════════════════════════════
console.log('\n── 5. Переключатель только на расписании ──')
{
  const { w, errors } = boot({ freezeAt: new Date('2026-12-08T12:00:00+03:00').getTime() })
  await tick(1800)
  const doc = w.document

  // На главной его нет ни в шапке, ни в самой главной.
  check(!doc.querySelector('.topbar .sched-view-toggle'), 'в шапке переключателя нет')

  await findBtn(doc, /расписание/i)?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick(500)
  check(
    !!doc.querySelector('#app .tab-pane[data-tab="schedule"] .sched-view-toggle'),
    'на расписании переключатель на месте',
  )
  check(
    !doc.querySelector('#app .tab-pane[data-tab="home"] .sched-view-toggle'),
    'на главной своей копии нет',
  )

  const uniq = [...new Set(errors)]
  check(uniq.length === 0, uniq.length ? `ошибок: ${uniq.length}` : 'ошибок в консоли нет')
}

console.log(failed ? `\n❌ ПРОВАЛЕНО: ${failed}` : '\n✅ КАЛЕНДАРЬ РАБОТАЕТ ПРАВИЛЬНО')
process.exit(failed ? 1 : 0)
