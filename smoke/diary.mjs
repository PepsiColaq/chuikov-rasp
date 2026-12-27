// Запуск после сборки с smoke/vite.smoke.config.mjs, без подключения к базе.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const fixture = [
  { subject: 'ГРАЖДАНСКОЕ ПРАВО', date: '2026-12-10', start: '11:50', attendance: 'present' },
  { subject: 'ГРАЖДАНСКОЕ ПРАВО', date: '2026-12-10', start: '11:50', attendance: 'present', grade: 4, comment: 'Зачтено' },
  { subject: 'ГРАЖДАНСКОЕ ПРАВО', date: '2026-12-10', start: '11:50', attendance: 'present', grade: 5 },
  { subject: 'ОБЖ', attendance: 'present', grade: 3 },
  { subject: 'ОБЖ', attendance: 'duty' },
  { subject: 'Литература', attendance: 'sick' },
]
// Подменяем только поставщика оценок в локальной тестовой сборке.
const source = read('dist-test/app.js')
const fn = 'async function listMyMarks() {'
assert.ok(source.includes(fn))
const app = source.replace(fn, fn + 'window.requests++; return ' + JSON.stringify(fixture) + ';')
const groupId = 'g_0903_пд3'
const snap = JSON.parse(read('smoke/session-snap.json'))
const dueDate = '2026-12-23'
const slot = snap.sessionLessons.find(l => l.groupId === groupId && l.date === dueDate)
snap.homework = [{ id: 'one', groupId, dueDate, subject: slot.subject, text: 'Тетрадь' }]

for (const reduced of [false, true]) {
  const { window: w } = new JSDOM(read('index.html'), {
    url: 'https://example.test/chuikov-rasp/?now=2026-12-23T17:08',
    pretendToBeVisual: true, runScripts: 'outside-only',
  })
  const errors = []
  w.addEventListener('error', e => errors.push(e.message))
  w.scrollTo = w.Element.prototype.scrollTo = w.Element.prototype.scrollIntoView = () => {}
  w.matchMedia = q => ({
    matches: /max-width/.test(q) || (reduced && /prefers-reduced-motion/.test(q)),
    addEventListener() {}, removeEventListener() {},
  })
  w.requests = 0
  let transitions = 0
  const doc = w.document
  doc.startViewTransition = update => { transitions++; update() }
  const get = selector => {
    const node = doc.querySelector(selector)
    assert.ok(node, selector)
    return node
  }
  const tab = n => get('nav.nav > button:nth-child(' + n + ')').click()
  const session = { role: 'starosta', groupId, label: 'Демо', codeId: 'st_demo' }
  for (const [k,v] of Object.entries({
    rasp_selected_group_v3: groupId, rasp_schedule_view_v1: 'simple', rasp_schedule_view_picked_v1: '1',
    rasp_db_v4: JSON.stringify(snap), rasp_offline_snap_v1: JSON.stringify(snap), rasp_session_v3: JSON.stringify(session),
  })) w.localStorage.setItem(k,v)
  try {
    w.eval(read('public/boot-gate.js'))
    w.eval(app)
    await new Promise(resolve => setTimeout(resolve, 1800))
    assert.deepEqual(errors, [])
    const theme = get('.mobile-theme')
    tab(2)
    assert.equal(doc.querySelector('[data-tab="schedule"] .do-cascade, [data-tab="schedule"] .day-swap'), null)
    assert.equal(Boolean(doc.querySelector('[data-tab="schedule"] .nav-tab-enter')), !reduced)
    tab(1)
    assert.equal(Boolean(doc.querySelector('[data-tab="home"] .nav-tab-enter')), !reduced)
    if (!reduced) assert.equal(get('[data-tab="home"] .nav-tab-enter').style.getPropertyValue('--nav-enter-x'), '-8px')
    assert.equal(doc.querySelector('[data-tab="schedule"] .nav-tab-enter'), null)
    tab(2)
    assert.equal(Boolean(doc.querySelector('[data-tab="schedule"] .nav-tab-enter')), !reduced)
    assert.equal(doc.querySelector('[data-tab="home"] .nav-tab-enter'), null)
    if (!reduced) assert.equal(get('[data-tab="schedule"] .nav-tab-enter').style.getPropertyValue('--nav-enter-x'), '8px')
    assert.equal(get('.mobile-theme'), theme)
    const hw = get('.hw-toggle')
    for (const open of [true, false, true, false]) {
      hw.click()
      assert.equal(hw.getAttribute('aria-expanded'), String(open))
      assert.equal(Boolean(doc.querySelector('.hw-body')), open)
      assert.equal(get('.mobile-theme'), theme)
    }
    get('[data-tab="schedule"] [data-day="4"]').click()
    assert.equal(!!doc.querySelector('[data-tab="schedule"] .day-swap-right'), !reduced)
    const dayStrip = get('[data-tab="schedule"] .days')
    get('[data-tab="schedule"] [data-day="2"]').click()
    assert.equal(get('[data-tab="schedule"] .days'), dayStrip)
    assert.equal(get('[data-tab="schedule"] .days button.active').dataset.day, '2')
    assert.equal(!!doc.querySelector('[data-tab="schedule"] .day-swap-left'), !reduced)
    const dayPanel = dayStrip.closest('.week-block').nextElementSibling
    get('[data-tab="schedule"] [data-day="2"]').click()
    assert.equal(dayStrip.closest('.week-block').nextElementSibling, dayPanel)
    get('[data-tab="schedule"] [data-day="4"]').click()
    assert.equal(get('[data-tab="schedule"] .days button.active').dataset.day, '4')
    assert.equal(!!doc.querySelector('[data-tab="schedule"] .day-swap-right'), !reduced)
    tab(3)
    const chip = day => get('.journal-day-chip[data-day="' + day + '"]')
    const panel = '.journal-day-content:not(.day-outgoing)'
    assert.equal(doc.querySelector('.journal-editor .day-swap'), null)
    for (const day of [1, 2, 4, 2]) {
      get(panel).getBoundingClientRect = () => ({ width: 360, height: 200, top: 0, left: 0 })
      const before = Number(get('.journal-day-chip.active').dataset.day)
      chip(day).click()
      assert.equal(get('.journal-day-chip.active'), chip(day))
      assert.equal(get(panel).classList.contains(day > before ? 'day-swap-left' : 'day-swap-right'), !reduced)
      assert.equal(doc.querySelectorAll('.journal-editor .day-outgoing').length, reduced ? 0 : 1)
      const current = get(panel)
      chip(day).click()
      assert.equal(get(panel), current)
    }
    get('.journal-week-arrow:last-child').click()
    assert.match(get(panel + ' .journal-editor-list-head').textContent, /29.12/)
    get('.journal-today').click()
    assert.equal(get('.journal-day-chip.active').dataset.day, '3')
    assert.match(get(panel + ' .journal-editor-list-head').textContent, /23.12/)
    await new Promise(resolve => w.setTimeout(resolve, 0))
    assert.deepEqual(errors, [])
    const calls = w.requests
    assert.equal(get('.diary .score-ring').textContent, '4,00')
    assert.equal(get('.cabinet-card .score-ring').textContent, '4,00')
    assert.equal(get('.cabinet-card .score-warning').textContent, '1')
    get('.subject-head').click()
    assert.equal(doc.querySelectorAll('.subject-mark-row').length, 1)
    assert.equal(get('.lesson-badges').textContent, '+54')
    assert.equal(get('.subject-mark-comment').textContent, 'Зачтено')
    get('.diary-switch button:last-child').click()
    assert.equal(get('.diary .score-ring').textContent, '3,75')
    assert.equal(get('.final-badge').textContent, '5')
    get('.diary-switch button:first-child').click()
    assert.equal(get('.subject-head').getAttribute('aria-expanded'), 'true')
    assert.equal(w.requests, calls)
    assert.equal(get('.mobile-theme'), theme)
    assert.equal(transitions, 0)
    const initial = doc.documentElement.dataset.theme
    theme.click()
    assert.notEqual(doc.documentElement.dataset.theme, initial)
    assert.equal(transitions, reduced ? 0 : 1)
    get('.study-tab:last-child').click()
    const homework = '.study-panel > .panel:not(.day-outgoing)'
    const days = get('.study-panel .days')
    for (const [day, direction] of [[1, 'right'], [2, 'left'], [5, 'left'], [2, 'right']]) {
      get(homework).getBoundingClientRect = () => ({ width: 360, height: 190, top: 0, left: 0 })
      get('.study-panel .days [data-day="' + day + '"]').click()
      assert.equal(get('.study-panel .days'), days)
      assert.equal(get('.study-panel .days .active').dataset.day, String(day))
      assert.equal(get(homework).classList.contains('day-swap-' + direction), !reduced)
      assert.equal(doc.querySelectorAll('.study-panel > .day-outgoing').length, reduced ? 0 : 1)
      if (!reduced) {
        const outgoing = get('.study-panel > .day-outgoing')
        assert.equal(outgoing.getAttribute('aria-hidden'), 'true')
        assert.equal(outgoing.inert, true)
      }
    }
    assert.match(get(homework + ' .hw-empty').textContent, /заданий нет/)
    // Repeat the selected day: the strip stays in place and the whole week returns.
    get(homework).getBoundingClientRect = () => ({ width: 360, height: 190, top: 0, left: 0 })
    get('.study-panel .days [data-day="2"]').click()
    assert.equal(get('.study-panel .days'), days)
    assert.equal(doc.querySelector('.study-panel .days .active'), null)
    assert.equal(get(homework).classList.contains('hw-filtered'), false)
    get('.study-panel .days [data-day="3"]').click()
    assert.match(get(homework + ' .hw-day-block.is-selected').textContent, /Тетрадь/)
    get(homework + ' .hw-week-reset').click()
    assert.equal(doc.querySelector('.study-panel .days .active'), null)
    get('.study-panel .week-nav-btn:last-child').click()
    assert.equal(doc.querySelector('.study-panel .days .active'), null)
    assert.match(get(homework).textContent, /На этой неделе заданий пока нет/)
    const emptyWeekStrip = get('.study-panel .days')
    get(homework).getBoundingClientRect = () => ({ width: 360, height: 190, top: 0, left: 0 })
    get('.study-panel .days [data-day="2"]').click()
    assert.equal(get('.study-panel .days'), emptyWeekStrip)
    assert.match(get(homework).textContent, /На 29 декабря заданий нет/)
    get(homework + ' .hw-week-reset').click()
    assert.equal(doc.querySelector('.study-panel .days .active'), null)
    assert.match(get(homework).textContent, /На этой неделе заданий пока нет/)
    get('.study-panel .week-nav-label').click()
    await new Promise(resolve => w.setTimeout(resolve, 500))
    assert.equal(doc.querySelector('.study-panel > .day-outgoing'), null)
    assert.equal(get(homework).classList.contains('day-slide-in'), false)
    assert.equal(get('[data-tab="schedule"] .days button.active').dataset.day, '2')
    assert.deepEqual(errors, [])
    console.log('✅ Дневник, профиль, расписание, раскрытие и тема. Уменьшение движения — ' + reduced)
  } finally {
    w.close()
  }
}
