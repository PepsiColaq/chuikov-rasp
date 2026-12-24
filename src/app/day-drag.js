/**
 * Протяжка пальцем по полосе дней Пн–Пт.
 *
 * Зачем: в сессию и в обычные дни пары смотрят по дням, и нажимать по одной
 * кнопке пять раз подряд неудобно. Тут можно зажать «Пн», провести палец до
 * «Ср» и отпустить — день переключится на тот, где палец.
 *
 * Как устроено:
 *   • пока палец едет, панель пар чуть смещается за пальцем (preview) и
 *     подсвечивается кнопка, над которой палец;
 *   • на отпускании — обычная анимация смены дня (day-swap), поэтому переход
 *     выглядит как продолжение жеста, а не как рывок;
 *   • вертикальный жест отменяет протяжку: страницу надо листать пальцем
 *     по дням тоже, и отбирать скролл нельзя.
 *
 * Вынесено из screens/schedule.js, чтобы экран не разрастался, и чтобы
 * чистую часть (pickDayIndex) можно было проверить тестом без DOM.
 */

/** На сколько пикселей панель уезжает за пальцем (доля от реального сдвига). */
const PREVIEW_RATIO = 0.38
/** С какого сдвига считаем, что это горизонтальный жест. */
const AXIS_LOCK = 7

/**
 * Какая кнопка под координатой x.
 * rects — массив прямоугольников кнопок в порядке дней.
 * Возвращает индекс ближайшей к x кнопки (0..n-1).
 */
export function pickDayIndex(rects, x) {
  if (!rects || !rects.length) return -1
  let best = 0
  let bestDist = Infinity
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]
    const center = r.left + r.width / 2
    const dist = Math.abs(x - center)
    if (dist < bestDist) {
      bestDist = dist
      best = i
    }
  }
  return best
}

/**
 * Навесить протяжку на полосу дней.
 *
 * @param {HTMLElement} strip   контейнер .days
 * @param {number[]} days       номера дней в порядке кнопок (1..7)
 * @param {() => HTMLElement|null} getPanel  панель пар для preview-сдвига
 * @param {(day:number) => void} commit      переключить день
 */
export function wireDayDrag(strip, days, getPanel, commit) {
  if (!strip || !days || days.length < 2) return () => {}

  let pointerId = null
  let startX = 0
  let startY = 0
  let axis = null
  let targetIndex = -1
  let moved = false

  const buttons = () => [...strip.querySelectorAll('[data-day]')]

  let suppressClick = false

  const highlight = (index) => {
    const all = buttons()
    all.forEach((b, i) => b.classList.toggle('is-drag-target', i === index))
  }

  const preview = (dx) => {
    const p = getPanel()
    if (!p) return
    const shift = Math.max(-140, Math.min(140, dx * PREVIEW_RATIO))
    p.parentElement?.querySelector(':scope > .day-outgoing')?.remove()
    p.classList.remove('day-swap', 'day-swap-left', 'day-swap-right', 'day-slide-in')
    p.classList.add('day-drag-preview')
    p.style.transition = 'none'
    p.style.transform = `translate3d(${shift.toFixed(1)}px,0,0)`
  }

  const resetPreview = (animate = true) => {
    const p = getPanel()
    if (!p) return
    p.style.transition = animate ? 'transform .2s cubic-bezier(.2,.85,.25,1)' : 'none'
    p.style.transform = ''
    if (animate) {
      const done = () => {
        p.style.transition = ''
        p.classList.remove('day-drag-preview')
      }
      p.addEventListener('transitionend', done, { once: true })
      window.setTimeout(done, 260)
    } else {
      p.classList.remove('day-drag-preview')
    }
  }

  const clear = () => {
    pointerId = null
    axis = null
    targetIndex = -1
    const hadPreview = moved
    moved = false
    strip.classList.remove('is-day-dragging')
    highlight(-1)
    if (hadPreview) resetPreview(!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  }

  const indexUnder = (clientX) => {
    const all = buttons()
    const rects = all.map((b) => b.getBoundingClientRect())
    // В jsdom все прямоугольники нулевые — тогда честно ничего не выбираем,
    // и жест просто не сработает, но и не сломает рендер.
    if (!rects.some((r) => r.width > 0)) return -1
    return pickDayIndex(rects, clientX)
  }

  const onDown = (e) => {
    if (e.button != null && e.button !== 0) return
    if (pointerId != null) return
    suppressClick = false
    pointerId = e.pointerId ?? 'drag'
    startX = e.clientX
    startY = e.clientY
    axis = null
    targetIndex = -1
    moved = false
    try {
      // Захват на кнопке сохраняет адресата обычного тапа, даже если попали в число.
      const target = e.target.closest('[data-day]') || strip
      target.setPointerCapture?.(e.pointerId)
    } catch {
      /* не критично */
    }
  }

  const onMove = (e) => {
    if (pointerId !== (e.pointerId ?? 'drag')) return
    const dx = e.clientX - startX
    const dy = e.clientY - startY

    if (axis == null) {
      if (Math.abs(dx) < AXIS_LOCK && Math.abs(dy) < AXIS_LOCK) return
      // Вертикальный жест — это скролл страницы, отдаём его браузеру.
      if (Math.abs(dy) > Math.abs(dx)) {
        pointerId = null
        return
      }
      axis = 'x'
      strip.classList.add('is-day-dragging')
    }

    moved = true
    const idx = indexUnder(e.clientX)
    if (idx !== -1 && idx !== targetIndex) {
      targetIndex = idx
      highlight(idx)
    }
    if (!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) preview(dx)
    if (e.cancelable) e.preventDefault()
  }

  const finish = (e) => {
    if (pointerId !== (e.pointerId ?? 'drag')) return
    const idx = targetIndex
    const wasX = axis === 'x'
    const dragged = moved
    clear()
    if (!wasX || !dragged) return
    suppressClick = true
    if (idx < 0) return
    const day = days[idx]
    if (day != null) commit(day)
  }

  const onClick = (e) => {
    if (!suppressClick || !e.detail) return
    suppressClick = false
    e.preventDefault()
    e.stopPropagation()
  }
  strip.addEventListener('click', onClick, true)
  strip.addEventListener('pointerdown', onDown)
  strip.addEventListener('pointermove', onMove)
  strip.addEventListener('pointerup', finish)
  strip.addEventListener('pointercancel', clear)
  strip.addEventListener('lostpointercapture', finish)

  // Отписка на случай, если полосу пересобрали без замены узла.
  return () => {
    strip.removeEventListener('pointerdown', onDown)
    strip.removeEventListener('pointermove', onMove)
    strip.removeEventListener('pointerup', finish)
    strip.removeEventListener('pointercancel', clear)
    strip.removeEventListener('lostpointercapture', finish)
    strip.removeEventListener('click', onClick, true)
  }
}
