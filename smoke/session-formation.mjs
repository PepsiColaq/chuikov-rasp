// Тест: построение в дни сессий.
//
// Что проверяем:
//   • в день с очной сессионной парой над ней появляется карточка «Построение»
//     за 15 минут до пары и разделитель «15 мин до пары»;
//   • плашка «Дальше · Построение · через …» работает и в сессию;
//   • дистанционная сессионная пара построение не включает;
//   • отменённая через замену сессионная пара построение не включает;
//   • в списке сессии видны только сами экзамены, а построение доступно по дате.
import { JSDOM } from 'jsdom'
import fs from 'node:fs'

const ROOT = './'
const bundle = fs.readFileSync(ROOT + 'dist-test/app.js', 'utf8')
const html = fs
  .readFileSync(ROOT + 'index.html', 'utf8')
  .replace(/<script src="\/chuikov-rasp\/boot-gate\.js[^>]*><\/script>/, '')
  .replace(/<script type="module" src="\/src\/main\.js"><\/script>/, '')
  .replace(/<script>[\s\S]*?<\/script>/g, '')

const SNAP_RAW = fs.readFileSync(ROOT + 'smoke/session-snap.json', 'utf8')
const GROUP_ID = 'g_0903_пд3'

const windows = []
let failed = 0
const ok = (m) => console.log('✅ ' + m)
const bad = (m) => {
  console.log('❌ ' + m)
  failed++
}
const check = (cond, m) => (cond ? ok(m) : bad(m))
const tick = (ms) => new Promise((r) => setTimeout(r, ms))

// Патчим снапшот под конкретный сценарий теста.
function snapWith(patch = null) {
  if (!patch) return SNAP_RAW
  const data = JSON.parse(SNAP_RAW)
  patch(data)
  return JSON.stringify(data)
}

function boot({ freezeAt, view = 'simple', picked = true, snap = SNAP_RAW } = {}) {
  const errors = []
  const dom = new JSDOM(html, {
    url: 'https://example.test/chuikov-rasp/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  const w = dom.window
  windows.push(w)
  w.scrollTo = () => {}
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

  w.localStorage.setItem('rasp_selected_group_v3', GROUP_ID)
  w.localStorage.setItem('rasp_schedule_view_v1', view)
  if (picked) w.localStorage.setItem('rasp_schedule_view_picked_v1', '1')
  w.localStorage.setItem('rasp_offline_snap_v1', snap)
  w.localStorage.setItem('rasp_db_v4', JSON.stringify({ ...JSON.parse(snap), remote: false }))
  w.eval(bundle)
  return { w, errors }
}

const findBtn = (doc, re) => [...doc.querySelectorAll('#app nav.nav button')].find((b) => re.test(b.textContent || ''))
const goSchedule = async (w) => {
  await findBtn(w.document, /расписание/i)?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick(500)
}

// ═══════════════════════════════════════════════════════════════════
console.log('\n── 1. Очная сессионная пара: построение за 15 минут ──')
{
  // 15 декабря, вторник: у 0903-ПД3 сессионная пара 11:50–13:00.
  const { w, errors } = boot({ freezeAt: new Date('2026-12-15T12:00:00+03:00').getTime() })
  await tick(1800)
  const doc = w.document
  await goSchedule(w)

  const card = doc.querySelector('#app .lesson-formation')
  check(!!card, 'карточка «Построение» появилась в день сессии')
  if (card) {
    const text = card.textContent || ''
    check(/Построение/.test(text), 'в карточке написано «Построение»')
    check(/11:35/.test(text), 'время построения 11:35 (за 15 мин до 11:50)')
    check(/за 15 мин до первой очной пары \(11:50\)/.test(text), 'подпись про 15 мин до пары в 11:50')
    check(card.nextElementSibling?.classList.contains('break-line') && /15 мин до пары/.test(card.nextElementSibling.textContent || ''), 'под карточкой разделитель «15 мин до пары»')
  }
  const uniq = [...new Set(errors)]
  check(uniq.length === 0, uniq.length ? 'ошибок: ' + uniq.length : 'ошибок в консоли нет')
}

// ═══════════════════════════════════════════════════════════════════
console.log('\n── 2. Плашка «Дальше · Построение» в день сессии ──')
{
  // 24 декабря, четверг, 08:00 — до построения (08:45) ещё 45 минут.
  const { w } = boot({ freezeAt: new Date('2026-12-24T08:00:00+03:00').getTime() })
  await tick(1800)
  const doc = w.document
  await goSchedule(w)

  const strip = doc.querySelector('#app .now-strip')
  const text = strip?.textContent || ''
  check(/Дальше · Построение · через/.test(text), 'есть строка «Дальше · Построение · через …» (' + text + ')')
  check(/08:45/.test(text), 'указано время построения 08:45')
  const card = doc.querySelector('#app .lesson-formation')
  check(/08:45/.test(card?.textContent || ''), 'карточка построения на 08:45')
}

// ═══════════════════════════════════════════════════════════════════
console.log('\n── 3. Дистанционная сессионная пара — построения нет ──')
{
  const snap = snapWith((data) => {
    for (const r of data.sessionLessons) {
      if (r.groupId === GROUP_ID && r.date === '2026-12-15') r.remote = true
    }
  })
  const { w } = boot({ freezeAt: new Date('2026-12-15T12:00:00+03:00').getTime(), snap })
  await tick(1800)
  const doc = w.document
  await goSchedule(w)
  check(!!doc.querySelector('#app .lesson'), 'сессионная пара на месте')
  check(!doc.querySelector('#app .lesson-formation'), 'построения над дистанционной парой нет')
}

// ═══════════════════════════════════════════════════════════════════
console.log('\n── 4. Отменённая сессионная пара — построения нет ──')
{
  const snap = snapWith((data) => {
    data.overrides = data.overrides || []
    data.overrides.push({
      id: 'ov_test_sess', groupId: GROUP_ID, date: '2026-12-15',
      lessonId: 'sl_7e197975e8aaae22', type: 'cancelled', note: '',
    })
  })
  const { w } = boot({ freezeAt: new Date('2026-12-15T12:00:00+03:00').getTime(), snap })
  await tick(1800)
  const doc = w.document
  await goSchedule(w)
  check(!doc.querySelector('#app .lesson-formation'), 'построения над отменённой парой нет')
}

// ═══════════════════════════════════════════════════════════════════
console.log('\n── 5. Список «Сессия» без построений, в расписании по дням они остаются ──')
{
  const { w } = boot({ freezeAt: new Date('2026-12-23T12:00:00+03:00').getTime(), view: 'session' })
  await tick(1800)
  const doc = w.document
  await goSchedule(w)
  const schedule = doc.querySelector('.tab-pane[data-tab="schedule"]')
  check(!schedule.querySelector('.sess-formation, .lesson-formation'), 'в «Сессии» нет карточек построения')
  const rows = [...schedule.querySelectorAll('.sess-row')]
  const expected = JSON.parse(SNAP_RAW).sessionLessons.filter(l => l.groupId === GROUP_ID)
  check(rows.length === expected.length && rows.length > 0, 'все сессионные пары на месте')
  for (const [date, time] of [['25.12.2026', '10:20'], ['11.01.2027', '13:20']]) {
    const row = rows.find(b => b.title.includes(date))
    check(row?.textContent.includes(time), date + ' — время пары сохранено')
  }
  rows.find(b => b.title.includes('25.12.2026'))?.click()
  check(doc.querySelector('[data-view-mode="simple"].active') &&
    doc.querySelector('.lesson-formation')?.textContent.includes('10:05'), 'из списка открывается неделя с построением')
  doc.querySelector('[data-view-mode="grid"]')?.click()
  check(doc.querySelector('.cal-card') &&
    doc.querySelector('.lesson-formation')?.textContent.includes('10:05'), 'в сетке есть построение')
}

for (const w of windows) w.close()
if (failed) {
  console.log(`\n❌ Провалено проверок: ${failed}`)
  process.exit(1)
}
console.log('\n✅ Построение в дни сессий работает')
