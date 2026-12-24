import { icon } from '../lib/mobile-ui.js'

// A light, varied ambient layer outside the application tree; rerenders never restart it.
const particles = [
  [3, 12, 23, -8, 24, .60],
  [17, 15, 24, -20, 33, .63],
  [30, 13, 25, -14, 18, .58],
  [36, 3, 31, -10, -20, .32],
  [42, 16, 25, -22, 31, .62],
  [55, 9, 29, -4, 20, .48],
  [60, 4, 26, -16, -24, .37],
  [65, 14, 23, -11, 36, .60],
  [76, 3, 25, -7, 20, .36],
  [82, 16, 29, -23, -30, .65],
  [93, 12, 25, -6, -18, .56],
  [20, 12, 26, -6, -31, .52],
  [26, 3, 31, -23, 28, .32],
  [52, 14, 24, -3, 26, .58],
  [72, 12, 25, -13, 36, .51],
  [98, 13, 24, -17, -34, .60],
]
let layer = null
let watched = false
let globalSnowEnabled = false
let localSnowEnabled = true
const PERSONAL_SNOW_KEY = 'rasp_winter_snow_personal_v1'
export function getPersonalSnowEnabled() {
  try {
    const stored = localStorage.getItem(PERSONAL_SNOW_KEY)
    if (stored === 'off' || stored === 'on') localSnowEnabled = stored === 'on'
  } catch {}
  return localSnowEnabled
}
export function personalSnowStatus(globalEnabled) {
  if (!getPersonalSnowEnabled()) return 'Скрыт только у вас'
  return globalEnabled ? 'Показывать анимацию' : 'Покажем, когда админ включит снег'
}
export function setPersonalSnowEnabled(enabled, globalEnabled = globalSnowEnabled) {
  localSnowEnabled = enabled !== false
  try { localStorage.setItem(PERSONAL_SNOW_KEY, localSnowEnabled ? 'on' : 'off') } catch {}
  syncWinterSnow(globalEnabled)
}
export function syncWinterSnow(enabled) {
  globalSnowEnabled = enabled === true
  const personal = getPersonalSnowEnabled()
  const active = globalSnowEnabled && personal
  if (!watched) {
    document.addEventListener('visibilitychange', () => layer?.classList.toggle('is-snow-paused', document.hidden))
    window.addEventListener('storage', event => { if (event.key === PERSONAL_SNOW_KEY || event.key === null) syncWinterSnow(globalSnowEnabled) })
    watched = true
  }
  document.querySelectorAll('.winter-snow-personal').forEach(button => {
    button.hidden = !globalSnowEnabled
    button.setAttribute('aria-checked', String(personal))
    const status = button.querySelector('.winter-snow-personal-status')
    if (status) status.textContent = personalSnowStatus(globalSnowEnabled)
  })
  document.querySelectorAll('.winter-snow-setting:not(.winter-snow-personal)').forEach(button => {
    button.setAttribute('aria-checked', String(globalSnowEnabled))
    const status = button.querySelector('.winter-snow-status')
    if (status) status.textContent = globalSnowEnabled ? 'Включён для всех' : 'Выключен для всех'
  })
  if (!active) {
    layer?.remove()
    layer = null
    return
  }
  if (!layer) {
    layer = document.createElement('div')
    layer.className = 'winter-snow'
    layer.setAttribute('aria-hidden', 'true')
    for (const [left, size, duration, delay, drift, opacity] of particles) {
      const flake = document.createElement('span')
      flake.className = size >= 7 ? 'winter-flake' : 'winter-flake winter-flake-dot'
      flake.style.setProperty('--flake-x', left + '%')
      flake.style.setProperty('--flake-size', size + 'px')
      flake.style.setProperty('--flake-duration', duration + 's')
      flake.style.setProperty('--flake-delay', delay + 's')
      flake.style.setProperty('--flake-drift', drift + 'px')
      flake.style.setProperty('--flake-opacity', String(opacity))
      if (size >= 7) flake.append(icon('snowflake', size))
      layer.append(flake)
    }
    document.body.append(layer)
  }
  layer.classList.toggle('is-snow-paused', document.hidden)
}
