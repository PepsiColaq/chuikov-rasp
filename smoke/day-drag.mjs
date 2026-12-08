// Протяжка пальцем по дням Пн–Пт.
//
// jsdom не считает layout, поэтому ширины кнопок нулевые — сам жест там не
// сработает. Проверяем то, что от layout не зависит:
//   • pickDayIndex выбирает верный день по координате;
//   • кнопки дней несут data-day;
//   • обработчики навешаны и не падают на pointerdown/move/up;
//   • клик по дню по-прежнему работает.

import { JSDOM } from 'jsdom'
import fs from 'node:fs'
import { pickDayIndex } from '../src/app/day-drag.js'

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
const check = (c, m) => (c ? ok(m) : bad(m))
const tick = (ms) => new Promise((r) => setTimeout(r, ms))

function boot({ freezeAt = null } = {}) {
  const errors = []
  const dom = new JSDOM(html, {
    url: 'https://example.test/chuikov-rasp/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  const w = dom.window
  w.matchMedia = (q) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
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
  w.localStorage.setItem('rasp_schedule_view_v1', 'simple')
  w.localStorage.setItem('rasp_schedule_view_picked_v1', '1')
  const script = new w.Function(bundle)
  script.call(w)
  return { w, errors }
}

async function goSchedule(w) {
  const nodes = [...w.document.querySelectorAll('nav.nav > button')]
  const btn = nodes[1]
  btn?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick(500)
}

function dayButtons(doc) {
  return [...doc.querySelectorAll('#app .days button')]
}

// ═══════════════════════════════════════════════════════════════════
console.log('\n── 1. pickDayIndex ──')
{
  const rects = [
    { left: 0, width: 40 }, // 0..40, центр 20
    { left: 46, width: 40 }, // 46..86, центр 66
    { left: 92, width: 40 }, // 92..132, центр 112
  ]
  check(pickDayIndex(rects, 22) === 0, 'левее всех центров — первый')
  check(pickDayIndex(rects, 60) === 1, 'середина — второй')
  check(pickDayIndex(rects, 130) === 2, 'правее — третий')
  check(pickDayIndex([], 10) === -1, 'пустой список — -1')
  check(pickDayIndex(rects, -50) === 0, 'далеко влево не выходит за границы')
  check(pickDayIndex(rects, 999) === 2, 'далеко вправо не выходит за границы')
}

// ═══════════════════════════════════════════════════════════════════
console.log('\n── 2. Кнопки дней ──')
{
  const { w, errors } = boot({ freezeAt: new Date('2026-12-08T12:00:00+03:00').getTime() })
  await tick(1800)
  await goSchedule(w)
  const doc = w.document

  const btns = dayButtons(doc)
  check(btns.length >= 5, `дней в полосе: ${btns.length}`)
  check(
    btns.every((b) => b.dataset.day),
    'у каждой кнопки есть data-day',
  )
  const days = btns.map((b) => b.dataset.day)
  check(days.join(',') === '1,2,3,4,5', 'дни идут Пн–Пт: ' + days.join(','))

  const uniq = [...new Set(errors)]
  check(uniq.length === 0, uniq.length ? `ошибок: ${uniq.length}` : 'ошибок в консоли нет')
}

// ═══════════════════════════════════════════════════════════════════
console.log('\n── 3. Жест не ломает рендер ──')
{
  const { w, errors } = boot({ freezeAt: new Date('2026-12-08T12:00:00+03:00').getTime() })
  await tick(1800)
  await goSchedule(w)
  const doc = w.document
  const strip = doc.querySelector('#app .days')
  check(!!strip, 'полоса дней на месте')

  const before = doc.querySelector('#app .days button.active')?.textContent

  // jsdom: getBoundingClientRect нулевой, поэтому день не определится и
  // переключения не будет. Главное — ничего не падает и вид не ломается.
  const P = (type, x, y) =>
    strip.dispatchEvent(
      new w.PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerId: 1, button: 0 }),
    )
  P('pointerdown', 40, 300)
  P('pointermove', 90, 302)
  P('pointermove', 140, 305)
  P('pointerup', 140, 305)
  await tick(300)

  check(!!doc.querySelector('#app .days'), 'полоса дней осталась')
  check(!!doc.querySelector('#app .panel'), 'панель пар осталась')
  check(
    doc.querySelector('#app .days button.active')?.textContent === before,
    'без layout день не переключился (и не должен)',
  )
  check(!doc.querySelector('#app .days').classList.contains('is-day-dragging'), 'флаг протяжки снят')

  const uniq = [...new Set(errors)]
  check(uniq.length === 0, uniq.length ? `ошибок: ${uniq.length}` : 'ошибок в консоли нет')
}

// ═══════════════════════════════════════════════════════════════════
console.log('\n── 4. Клик по дню по-прежнему работает ──')
{
  const { w } = boot({ freezeAt: new Date('2026-12-08T12:00:00+03:00').getTime() })
  await tick(1800)
  await goSchedule(w)
  const doc = w.document

  const btns = dayButtons(doc)
  const wed = btns.find((b) => b.dataset.day === '3')
  check(!!wed, 'кнопка «Ср» есть')
  wed?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
  await tick(500)
  const active = doc.querySelector('#app .days button.active')
  check(active?.dataset.day === '3', 'активным стал «Ср» (' + (active?.dataset.day || '—') + ')')
}

console.log(failed ? `\n❌ ПРОВАЛЕНО: ${failed}` : '\n✅ ПРОТЯЖКА ПО ДНЯМ РАБОТАЕТ')
process.exit(failed ? 1 : 0)
