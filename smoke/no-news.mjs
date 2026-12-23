// Проверка главной без новостей: фото здания колледжа не должно появляться в ленте новостей.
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
snap.news = []
const groupId = 'g_0903_пд3'
const errors = []
w.addEventListener('error', (event) => errors.push(event.message))
w.matchMedia = (q) => ({
  media: q, matches: /max-width|prefers-reduced-motion/.test(q),
  addEventListener() {}, removeEventListener() {},
})
w.scrollTo = w.Element.prototype.scrollTo = w.Element.prototype.scrollIntoView = () => {}
w.localStorage.setItem('rasp_selected_group_v3', groupId)
w.localStorage.setItem('rasp_db_v4', JSON.stringify(snap))
w.localStorage.setItem('rasp_offline_snap_v1', JSON.stringify(snap))
w.localStorage.removeItem('rasp_session_v3')
const pause = () => new Promise((resolve) => setTimeout(resolve, 360))
try {
  w.eval(read('public/boot-gate.js'))
  w.eval(read('dist-test/app.js'))
  await pause()
  const html = w.document.body.innerHTML
  assert.equal(w.document.querySelector('.home-hero'), null, 'обложка-заглушка не рисуется')
  assert.equal(w.document.querySelector('.home-news-column'), null, 'пустая колонка новостей не рисуется')
  assert.doesNotMatch(html, /hero-1200\.jpg|hero-800\.jpg/, 'фото здания не грузится')
  assert.doesNotMatch(w.document.body.textContent, /Наш колледж/)
  assert.doesNotMatch(w.document.body.textContent, /События колледжа/)
  assert.ok(w.document.querySelector('.home-tile'), 'главная осталась рабочей')
  assert.deepEqual(errors, [])
  console.log('✅ Без новостей: лента пустая, фото здания не появляется')
} finally {
  w.close()
}
