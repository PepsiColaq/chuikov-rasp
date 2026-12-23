// node node_modules/vite/bin/vite.js build --config smoke/vite.smoke.config.mjs
// node smoke/guest-group.mjs — «Моя группа» без входа: без сырой ошибки и вечной загрузки.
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
  const tiles = [...w.document.querySelectorAll('.home-tile')]
  const groupTile = tiles.find((b) => /Моя группа/.test(b.textContent))
  assert.ok(groupTile, 'плитка «Моя группа» на главной')
  groupTile.click()
  await pause()
  const panel = w.document.querySelector('.more-v2, .panel')
  assert.ok(panel, 'экран профиля открылся')
  const text = w.document.body.textContent
  assert.doesNotMatch(text, /Cannot read properties of null/i)
  assert.doesNotMatch(text, /Загружаем роли/)
  assert.match(text, /Войдите по коду доступа/)
  const loginBtn = [...w.document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Войти')
  assert.ok(loginBtn, 'кнопка «Войти»')
  loginBtn.click()
  await pause()
  assert.ok(w.document.querySelector('#more-login-form'), 'форма входа открылась')
  assert.deepEqual(errors, [])
  console.log('✅ «Моя группа» без входа: понятное сообщение и переход ко входу')
} finally {
  w.close()
}
