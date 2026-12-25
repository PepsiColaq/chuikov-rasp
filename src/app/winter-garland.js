// A single decoration lives outside the application tree, so changing tabs and
// background redraws never restart the lights. It never receives pointer input.
// v2 makes «Звездопад» the initial mode once per device; subsequent choices persist.
const KEY = 'rasp_winter_garland_mode_v2'
export const GARLAND_MODES = Object.freeze([
  ['twinkle', 'Мерцание'], ['wave', 'Перелив'], ['warm', 'Тёплый свет'],
  ['ice', 'Сияние'], ['stars', 'Звездопад'],
  ['steady', 'Ровный свет'], ['off', 'Выключена'],
])
const validMode = value => GARLAND_MODES.some(([id]) => id === value)
let mode = 'stars'
let enabled = false
let layer = null
let watched = false
let width = 0
let frame = 0
let header = null
let observer = null
const ns = 'http://www.w3.org/2000/svg'
const svgNode = (tag, attrs = {}) => {
  const node = document.createElementNS(ns, tag)
  for (const [k,v] of Object.entries(attrs)) node.setAttribute(k, String(v))
  return node
}

export function getGarlandMode() {
  try { const saved = localStorage.getItem(KEY); if (validMode(saved)) mode = saved } catch {}
  return mode
}
export function setGarlandMode(next) {
  if (!validMode(next)) return
  mode = next
  try { localStorage.setItem(KEY, mode) } catch {}
  syncWinterGarland(enabled)
}

const round = value => Math.round(value * 100) / 100
const point = (x, y) => `${round(x)} ${round(y)}`
const path = (d, attrs) => svgNode('path', { d, ...attrs })
const use = (id, attrs) => svgNode('use', { href: '#fir-' + id, ...attrs })

// Small shared paint servers keep the strip sharp on retina screens without
// a blur filter on every bulb. The light pools also tint the needles behind them.
function gradient(id, stops, options = {}) {
  const node = svgNode('radialGradient', { id: 'fir-' + id, ...options })
  for (const [offset, color, opacity = 1] of stops) {
    node.append(svgNode('stop', { offset, 'stop-color': color, 'stop-opacity': opacity }))
  }
  return node
}

function ornaments(defs) {
  defs.append(
    gradient('ruby', [[0, '#ffecce'], [.21, '#ff7663'], [.51, '#d82a43'], [.84, '#841330'], [1, '#f06046']],
      { cx: '.32', cy: '.23', r: '.81' }),
    gradient('gold', [[0, '#fffce1'], [.34, '#ffdb78'], [.7, '#c47c26'], [.9, '#95501a'], [1, '#ffe697']],
      { cx: '.32', cy: '.26', r: '.8' }),
    gradient('glass', [[0, '#fff'], [.24, '#fff', .89], [.67, '#fff', .08], [.89, '#251339', .15], [1, '#ffeacf', .44]],
      { cx: '.45', cy: '.6', r: '.63' }),
    gradient('filament', [[0, '#fff'], [.3, '#fffce5', .98], [.72, '#fffdf0', .32], [1, '#fff', 0]]),
    gradient('pin', [[0, '#fff'], [.14, '#fffbdc'], [.25, '#ffd272', .85], [.55, '#ffba44', .28], [1, '#ffba44', 0]]),
    path('M0 -6 Q.55 -.7 4.7 0 Q.55 .68 0 6 Q-.55 .68 -4.7 0 Q-.55 -.7 0 -6Z',
      { id: 'fir-spark', fill: '#fffbe3' }),
  )
  // One colour definition per palette slot for both the glass and the halo.
  for (let i = 0; i < 8; i++) {
    defs.append(gradient('pool-' + i, [
      [0, 'currentColor', .96], [.26, 'currentColor', .76], [.57, 'currentColor', .28], [1, 'currentColor', 0],
    ], { class: 'fir-tone-' + i }))
  }
  const cap = svgNode('g', { id: 'fir-cap' })
  cap.append(
    path('M-2.2 0 Q0 -1.2 2.2 0 L3 3.8 Q0 5.2 -3 3.8Z', { fill: '#6f4721', stroke: '#e8b465', 'stroke-width': .45 }),
    path('M-2.4 .8 Q0 1.8 2.4 .8 M-2.6 2.7 Q0 3.8 2.6 2.7', { stroke: '#ffda80', 'stroke-width': .8, fill: 'none' }),
  )
  const star = svgNode('g', { id: 'fir-star' })
  for (let i = 0; i < 5; i++) {
    const face = svgNode('g', { transform: 'rotate(' + i * 72 + ')' })
    face.append(
      path('M0 0 L-2.2 -3.03 L0 -8.7Z', { fill: ['#fff8c4', '#ffe58c', '#febe55', '#ed952e', '#fff1aa'][i] }),
      path('M0 0 L0 -8.7 L2.2 -3.03Z', { fill: ['#e68c21', '#be6019', '#ffc64a', '#fff2aa', '#fac147'][i] }),
    )
    star.append(face)
  }
  const berries = svgNode('g', { id: 'fir-berries' })
  for (const [cx, cy, r] of [[-2.8, 0, 2.65], [2, -1.4, 2.55], [1, 2.9, 2.8]]) {
    berries.append(svgNode('circle', { cx, cy, r, fill: 'url(#fir-ruby)' }))
  }
  defs.append(cap, star, berries)
}

// A tapered spray with a curved midrib and alternating, pointed needles.
// Only three master drawings are needed, even on an ultrawide display.
function pineSpray(id, random) {
  const spray = svgNode('g', { id: 'fir-spray-' + id })
  const shades = [[], [], [], []]
  const curve = t => t * t * (id + 1)
  for (let i = 0; i < 14; i++) {
    for (const side of [-1, 1]) {
      const t = (i + (side === 1 ? .55 : 0)) / 14
      const x = t * 21
      const y = curve(t)
      const reach = 4.5 + (1 - t) * 3.9 + random() * 1.6
      const spread = (4 + random() * 2.9) * (1 - .66 * t) * side
      const tip = point(x + reach, y + spread + t)
      const bend = point(x + reach * .56, y + spread * .8)
      const base = point(x, y)
      const shade = Math.min(2, (side > 0 ? 0 : 1) + (random() > .53 ? 1 : 0))
      shades[shade].push(`M${base} Q${bend} ${tip} Q${point(x + reach * .45, y + spread * .27)} ${base}Z`)
      if (random() > .77) {
        shades[3].push(`M${point(x + reach * .5, y + spread * .61)} L${tip} l-2 ${-side * .46}Z`)
      }
    }
  }
  spray.append(path(`M0 0 Q14 -.5 27 ${id + 2} Q12 1 0 1Z`, { fill: '#795838' }))
  shades.forEach((lines, i) => spray.append(path(lines.join(''), { class: 'fir-needle-' + i })))
  return spray
}

function evergreen(svg, defs, w, heightAt, random) {
  for (let i = 0; i < 3; i++) defs.append(pineSpray(i, random))
  const edge = []
  for (let x = 0; x < w; x += 6) edge.push(point(x, heightAt(x) + 2 + random() * 3))
  svg.append(path('M0 0 L' + edge.join(' ') + ' ' + point(w, heightAt(w) + 4) + ' V0Z', { fill: '#082d29' }))
  for (let depth = 0; depth < 3; depth++) {
    const row = svgNode('g', { class: 'fir-layer-' + depth })
    const spacing = [11, 14, 20][depth]
    for (let x = -24, i = 0; x < w + 27; x += spacing, i++) {
      const direction = (i + depth) % 2 ? 1 : -1
      const y = heightAt(x) - [2, 1, 4][depth] - random() * 3
      const length = [.98, .93, .78][depth] + random() * .23
      const angle = [12, 14, 9][depth] + random() * [11, 21, 19][depth]
      const stem = svgNode('g', { transform: `translate(${point(x, y)}) scale(${direction} 1)` })
      stem.append(use('spray-' + i % 3, { transform: `rotate(${round(angle)}) scale(${round(length)})` }))
      if (depth !== 2) {
        stem.append(use('spray-' + (i + 1) % 3, { transform: 'rotate(-18) scale(.93)' }))
      }
      if (depth === 2) {
        stem.setAttribute('class', 'fir-tip')
        // The parent sets the position, the child pivots at the stem.
        stem.style.setProperty('--sway-offset', round(-x / 39) + 's')
      }
      row.append(stem)
    }
    svg.append(row)
  }
}

function pendant(svg, x, top, drop, kind, phase) {
  const anchor = svgNode('g', { transform: 'translate(' + point(x, top) + ')' })
  const swing = svgNode('g', { class: 'fir-pendant' })
  swing.style.setProperty('--sway-offset', round(-phase) + 's')
  swing.style.setProperty('--period', round(5.5 + phase % 2.8) + 's')
  swing.append(path('M0 0 V' + drop, { stroke: '#d8b15d', 'stroke-width': .85 }))
  const ornament = svgNode('g', { transform: 'translate(0 ' + drop + ')' })
  if (kind === 'star') {
    ornament.append(use('star'), use('spark', { transform: 'translate(-3 -2) scale(.67)', class: 'fir-glint' }))
  } else {
    const r = kind === 'ruby' ? 7.5 : 4.6
    ornament.append(
      use('cap', { transform: `translate(0 ${-r - 2.4}) scale(.78)` }),
      svgNode('circle', { r, fill: 'url(#fir-' + kind + ')' }),
      svgNode('ellipse', { rx: r * .26, ry: r * .13, transform: `translate(${point(-r * .35, -r * .48)}) rotate(-39)`, fill: '#fffce7', opacity: .94 }),
    )
    if (kind === 'ruby') {
      ornament.append(
        path('M-7.3 1 Q0 5 7.3 1 M-6.7 3.2 Q0 7 6.7 3.2', { fill: 'none', stroke: '#ffd587', 'stroke-width': .72 }),
        use('spark', { transform: 'translate(2.5 -2) scale(.56)', class: 'fir-glint' }),
      )
    }
  }
  swing.append(ornament)
  anchor.append(swing)
  svg.append(anchor)
}

function bulb(svg, index, x, y, angle, random) {
  const tint = index % 8
  const anchor = svgNode('g', { class: 'garland-lamp fir-tone-' + tint, transform: `translate(${point(x, y)}) rotate(${angle})` })
  const swing = svgNode('g', { class: 'fir-pendant' })
  const light = svgNode('g', { class: 'garland-light' })
  // Coloured glass stays visible even at minimum brightness. Light is additive.
  const contour = 'M-2.7 3 C-3.1 5 -5.3 6 -5.3 10 A5.3 5.3 0 0 0 5.3 10 C5.3 6 3.1 5 2.7 3Z'
  swing.append(
    path('M0 -5 V1', { stroke: '#d7b05f', 'stroke-width': .9 }),
    path(contour, { fill: 'currentColor', stroke: '#29190f', 'stroke-opacity': .32, 'stroke-width': .9 }),
    path(contour, { fill: 'url(#fir-glass)' }),
  )
  light.append(
    svgNode('ellipse', { cx: 0, cy: 8, rx: 17.5, ry: 16, fill: 'url(#fir-pool-' + tint + ')', class: 'garland-halo' }),
    svgNode('ellipse', { cx: 0, cy: 10, rx: 4.9, ry: 5.6, fill: 'url(#fir-filament)' }),
  )
  swing.append(light, use('cap'),
    path('M-2.4 6.4 Q-4.1 8.3 -3.7 10.1', { stroke: '#fff', 'stroke-width': 1.15, fill: 'none', 'stroke-linecap': 'round', opacity: .94 }),
    svgNode('circle', { cx: 1.6, cy: 12.6, r: .78, fill: '#fff', opacity: .75 }),
  )
  anchor.style.setProperty('--twinkle', round(3.2 + random() * 2.9) + 's')
  anchor.style.setProperty('--offset', round(-random() * 6) + 's')
  anchor.style.setProperty('--chase', round((index % 12 - 12) * .38) + 's')
  anchor.style.setProperty('--sway-offset', round(-x / 44) + 's')
  anchor.style.setProperty('--period', round(5.8 + random() * 1.8) + 's')
  anchor.append(swing)
  svg.append(anchor)
}

function drawGarland(w) {
  const height = 42
  const spans = Math.max(1, Math.round(w / 177))
  const step = w / spans
  const heightAt = x => 3 + 9 * Math.sin(Math.PI * x / step) ** 2
  // Fixed seed keeps the silhouette consistent across tab changes and resizes.
  let seed = 428721
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296
  }
  const svg = svgNode('svg', { viewBox: `0 0 ${w} ${height}`, width: '100%', height, focusable: 'false' })
  const defs = svgNode('defs')
  ornaments(defs)
  svg.append(defs)
  evergreen(svg, defs, w, heightAt, random)

  // Each span has reserved attachment points. The ornaments cannot collide
  // with the lights when the number of spans changes at a different width.
  for (let b = 0; b < spans; b++) {
    const at = part => step * (b + part)
    const wire = []
    const wireY = t => heightAt(at(t)) + 4 + 3.5 * Math.sin(t * Math.PI * 4)
    for (let i = 0; i <= 36; i++) wire.push(point(at(i / 36), wireY(i / 36)))
    svg.append(path('M' + wire.join(' '), {
      stroke: '#ffee9e', 'stroke-width': 1.35, 'stroke-linecap': 'round',
      'stroke-dasharray': '.55 4.1', fill: 'none', opacity: .84,
    }))
    if (b) pendant(svg, at(0), 6, 18, 'star', b * 3.1)
    pendant(svg, at(.5), 14, 16, 'ruby', b * 3.3 + .8)
    for (const t of [.22, .78]) {
      const x = at(t)
      pendant(svg, x, heightAt(x) + 1, 10.5, 'gold', x / 43)
      svg.append(use('berries', { transform: `translate(${point(at(t < .5 ? .155 : .845), 6)}) rotate(${t * 99})` }))
    }
    for (const [j, t] of [.095, .347, .653, .905].entries()) {
      bulb(svg, b * 4 + j, at(t), heightAt(at(t)) + [6, 8, 6, 7][j], [-14, 7, -9, 13][j], random)
    }
    for (const [j, t] of [.017, .26, .423, .56, .71, .936].entries()) {
      const x = at(t)
      const y = j % 2 ? wireY(t) : heightAt(x) + 3
      const pin = svgNode('g', { transform: 'translate(' + point(x, y) + ')' })
      const spark = svgNode('g', { class: 'fir-firefly' })
      spark.style.setProperty('--offset', round(-random() * 6) + 's')
      spark.style.setProperty('--trace', round(((b * 6 + j) % 18 - 18) * .32) + 's')
      spark.append(svgNode('circle', { r: 6.8, fill: 'url(#fir-pin)' }))
      if (j % 3 !== 2) spark.append(use('spark', { transform: 'scale(.9)' }))
      pin.append(spark)
      svg.append(pin)
    }
  }
  layer.replaceChildren(svg)
}

function positionGarland() {
  frame = 0
  if (!layer) return
  const next = document.querySelector('#app > .topbar')
  if (next !== header) {
    observer?.disconnect(); header=next
    if (header && typeof ResizeObserver !== 'undefined') {
      observer ||= new ResizeObserver(queuePosition)
      observer.observe(header)
    }
  }
  if (!header) { layer.hidden=true; return }
  const box=header.getBoundingClientRect()
  const w=Math.round(box.width)
  if (!w) { layer.hidden=true; return }
  layer.hidden=false
  layer.style.left=`${box.left}px`
  layer.style.top=`calc(${Math.max(0,box.top)}px + env(safe-area-inset-top, 0px))`
  layer.style.width=`${w}px`
  // Rebuild only on an actual width change, not every tab transition.
  if (w !== width) { width=w; drawGarland(w) }
}
function queuePosition() {
  if (layer && !frame) frame=requestAnimationFrame(positionGarland)
}

export function syncWinterGarland(globalEnabled) {
  enabled = globalEnabled === true
  const pref = getGarlandMode()
  const active = enabled && pref !== 'off'
  if (!watched) {
    document.addEventListener('visibilitychange', () => layer?.classList.toggle('is-garland-paused', document.hidden))
    window.addEventListener('resize', queuePosition, { passive:true })
    window.addEventListener('storage', event => {
      if (event.key !== KEY && event.key !== null) return
      if (!validMode(event.newValue)) mode = 'stars'
      syncWinterGarland(enabled)
    })
    watched=true
  }
  document.querySelectorAll('.garland-preference').forEach(row => {
    row.hidden=!enabled
    const select=row.querySelector('select')
    if (select && select.value !== pref) select.value=pref
  })
  document.querySelectorAll('.garland-global-setting').forEach(button => {
    button.setAttribute('aria-checked', String(enabled))
    const status = button.querySelector('.garland-global-status')
    if (status) status.textContent = enabled ? 'Включена для всех' : 'Выключена для всех'
  })
  document.documentElement.classList.toggle('has-winter-garland', active)
  if (!active) {
    if (frame) cancelAnimationFrame(frame)
    frame=0; observer?.disconnect(); header=null; width=0
    layer?.remove(); layer=null
    return
  }
  if (!layer) {
    layer=document.createElement('div')
    layer.className='winter-garland'; layer.setAttribute('aria-hidden','true'); layer.hidden=true
    document.body.append(layer)
  }
  if (layer.dataset.mode !== pref) layer.dataset.mode=pref
  layer.classList.toggle('is-garland-paused',document.hidden)
  queuePosition()
}
