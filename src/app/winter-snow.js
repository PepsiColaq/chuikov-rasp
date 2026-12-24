import { icon } from '../lib/mobile-ui.js'

// A light, varied ambient layer outside the application tree; rerenders never restart it.
const particles = [
  [3, 12, 23, -8, 24, .60], [11, 4, 28, -19, -20, .39],
  [17, 15, 24, -20, 33, .63], [23, 10, 26, -4, -25, .48],
  [30, 13, 25, -14, 18, .58], [36, 3, 31, -10, -20, .32],
  [42, 16, 25, -22, 31, .62], [49, 12, 22, -9, -24, .53],
  [55, 9, 29, -4, 20, .48], [60, 4, 26, -16, -24, .37],
  [65, 14, 23, -11, 36, .60], [70, 11, 27, -18, -26, .53],
  [76, 3, 25, -7, 20, .36], [82, 16, 29, -23, -30, .65],
  [87, 10, 22, -12, 21, .53], [93, 12, 25, -6, -18, .56],
  [8, 10, 30, -15, 38, .44], [96, 4, 26, -21, -28, .34],
  [20, 12, 26, -6, -31, .52], [26, 3, 31, -23, 28, .32],
  [39, 10, 30, -20, -35, .50], [52, 14, 24, -3, 26, .58],
  [58, 3, 29, -9, -25, .33], [72, 12, 25, -13, 36, .51],
  [84, 9, 31, -25, -20, .46], [98, 13, 24, -17, -34, .60],
]
let layer = null
let watched = false
export function syncWinterSnow(enabled) {
  const active = enabled === true
  document.querySelectorAll('.winter-snow-setting').forEach(button => {
    button.setAttribute('aria-checked', String(active))
    const status = button.querySelector('.winter-snow-status')
    if (status) status.textContent = active ? 'Включён для всех' : 'Выключен для всех'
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
  if (!watched) {
    document.addEventListener('visibilitychange', () => layer?.classList.toggle('is-snow-paused', document.hidden))
    watched = true
  }
}
