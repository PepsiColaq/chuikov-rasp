// node node_modules/vite/bin/vite.js build --config smoke/vite.smoke.config.mjs
// node smoke/mobile.mjs — изолированный прогон на архиве, без обращения к базе.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const { window: w } = new JSDOM(read('index.html'), {
  url: 'https://example.test/chuikov-rasp/?now=2026-12-23T17:08',
  runScripts: 'outside-only',
  pretendToBeVisual: true,
})
const snap = JSON.parse(read('smoke/session-snap.json'))
const groupId = 'g_0903_пд3'
snap.homework = ['24', '25'].map((day) => ({
  id: 'hw' + day, groupId, dueDate: '2026-12-' + day, subject: 'Тест', text: 'Задание ' + day,
}))
const errors = []
w.addEventListener('error', (event) => errors.push(event.message))
w.matchMedia = (q) => ({
  media: q, matches: /max-width|prefers-reduced-motion/.test(q),
  addEventListener() {}, removeEventListener() {},
})
w.scrollTo = w.Element.prototype.scrollTo = w.Element.prototype.scrollIntoView = () => {}
w.localStorage.setItem('rasp_selected_group_v3', groupId)
w.localStorage.setItem('rasp_theme_v1', 'dark')
w.localStorage.setItem('rasp_schedule_view_v1', 'session')
w.localStorage.setItem('rasp_schedule_view_picked_v1', '1')
w.localStorage.setItem('rasp_db_v4', JSON.stringify(snap))
w.localStorage.setItem('rasp_offline_snap_v1', JSON.stringify(snap))
const get = (selector) => {
  const found = w.document.querySelector(selector)
  assert.ok(found, selector)
  return found
}
const pause = () => new Promise(resolve => setTimeout(resolve, 360))
const tap = async (selector) => {
  get(selector).click()
  await pause()
}
try {
  w.eval(read('public/boot-gate.js'))
  w.eval(read('dist-test/app.js'))
  await pause()
  assert.equal(w.document.querySelector('#boot-splash'), null)
  assert.equal(w.document.documentElement.dataset.theme, 'dark')
  assert.equal(get('.mobile-agenda h2').textContent, 'Ближайшая пара')
  assert.match(get('.mobile-agenda .screen-head span').textContent, /24 декабря/)
  assert.equal(get('.agenda-tag').textContent, '24 декабря · Экзамен')
  assert.equal(get('.sess-past-toggle').getAttribute('aria-expanded'), 'false')
  assert.match(get('.sess-row.is-upcoming').textContent, /24/)
  await tap('.agenda-card')
  assert.equal(get('[data-tab="schedule"] .days .active').dataset.day, '4')
  assert.equal(w.localStorage.getItem('rasp_schedule_view_v1'), 'session')
  assert.equal(get('[data-tab="home"]').inert, true)
  assert.equal(get('[data-tab="schedule"]').inert, false)
  await tap('.lesson .teacher-link')
  assert.equal(get('#teacher-date-input').value, '2026-12-24')
  assert.equal(get('.teacher-mode .study-tab.is-on').getAttribute('aria-pressed'),'true')
  await tap('.teacher-mode .study-tab:last-child')
  assert.ok(get('#room-query-input'))
  assert.equal(get('.teacher-mode .study-tab:last-child').getAttribute('aria-pressed'),'true')
  await tap('.teacher-mode .study-tab:first-child')
  assert.equal(get('#teacher-date-input').value, '2026-12-24')
  await tap('nav.nav > button:first-child')
  await tap('.home-tile:nth-child(3)')
  await tap('[data-tab="grades"] .days [data-day="4"]')
  assert.match(get('.hw-day-block.is-selected').textContent, /Задание 24/)
  await tap('.hw-day-block.is-selected .hw-check')
  await tap('.hw-week-reset')
  assert.equal(get('[data-hw-day="4"] .hw-check').getAttribute('aria-pressed'), 'true')
  assert.equal(get('[data-hw-day="5"] .hw-check').getAttribute('aria-pressed'), 'false')
  await tap('[data-hw-day="4"] .hw-check')
  assert.equal(get('[data-hw-day="4"] .hw-check').getAttribute('aria-pressed'), 'false')
  assert.deepEqual(errors, [])
  console.log('✅ Главная, сессия, день пары, преподаватель, фильтр и личные отметки')
} finally {
  w.close()
}


// During the winter break the next class is dated, not just called "tomorrow".
const january = new JSDOM(read('index.html'), {
  url: 'https://example.test/chuikov-rasp/?now=2026-12-26T20:29',
  runScripts: 'outside-only',
  pretendToBeVisual: true,
}).window
const januaryErrors = []
january.addEventListener('error', event => januaryErrors.push(event.message))
january.matchMedia = q => ({matches: /max-width|prefers-reduced-motion/.test(q), addEventListener() {}, removeEventListener() {}})
january.scrollTo = january.Element.prototype.scrollTo = january.Element.prototype.scrollIntoView = () => {}
for (const [k,v] of Object.entries({
  rasp_selected_group_v3: groupId, rasp_schedule_view_v1: 'session', rasp_schedule_view_picked_v1: '1',
  rasp_db_v4: JSON.stringify(snap), rasp_offline_snap_v1: JSON.stringify(snap),
})) january.localStorage.setItem(k,v)
try {
  january.eval(read('public/boot-gate.js'))
  january.eval(read('dist-test/app.js'))
  await new Promise(resolve => setTimeout(resolve, 750))
  assert.equal(january.document.querySelector('.agenda-tag')?.textContent, '11 января · Контрольная работа')
  assert.deepEqual(januaryErrors, [])
  console.log('✅ Дата ближайшей пары во время зимних каникул')
} finally { january.close() }
