// Мелкие отклики интерфейса: тосты, вибрация, анимации, паузы.
// Вынесено из main.js: этим пользуются почти все экраны, и держать их
// в одном файле с версткой было неудобно.
//
// Важно: flash() раньше вызывал render() напрямую — теперь функция
// отрисовки внедряется из main.js через setRenderFn(), иначе получился бы
// циклический импорт main ⇄ ui-feedback.

import { el } from './security.js'

// render() остаётся в main.js — внедряется снаружи, чтобы не было циклического импорта.
let renderImpl = null
export function setRenderFn(fn) {
  renderImpl = fn
}

/**
 * false = без лёгких анимаций (бэкап: ui-backups/ui-motion-before-2026-10-01.md)
 * — резкое раскрытие ДЗ, фото в новой вкладке, прежняя смена вкладок
 */
export const UI_MOTION = true

/** false = без вибро-отклика и pull-to-refresh (бэкап: ui-backups/ui-feel-before-2026-10-02.md) */
export const UI_FEEL = true

export function prefersReducedMotion() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

export function motionOk() {
  return UI_MOTION && !prefersReducedMotion()
}

/** Короткая тактильная отдача на нажатие (телефоны, где поддерживается) */
export function hapticTap(ms = 10) {
  if (!UI_FEEL) return
  try {
    if (navigator.vibrate) navigator.vibrate(ms)
  } catch {
    /* ignore */
  }
}

export function delay(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

export function textNode(s) {
  return document.createTextNode(s == null ? '' : String(s))
}

// Тосты живут поверх layout (на body), поэтому не сдвигают контент и переживают render().
let toastWrap = null

export function ensureToastWrap() {
  if (toastWrap && document.body.contains(toastWrap)) return toastWrap
  toastWrap = el('div', { className: 'toast-wrap', 'aria-live': 'polite', 'aria-atomic': 'true' })
  document.body.append(toastWrap)
  return toastWrap
}

export function showToast(text, isError = false) {
  const msg = (text || '').toString().trim()
  if (!msg) return
  const wrap = ensureToastWrap()
  const toast = el('div', { className: `toast${isError ? ' toast-error' : ''}`, role: 'status' }, [
    textNode(msg),
  ])
  wrap.append(toast)
  if (motionOk()) {
    requestAnimationFrame(() => toast.classList.add('is-in'))
  } else {
    toast.classList.add('is-in')
  }
  const dismiss = () => {
    if (toast.dataset.gone === '1') return
    toast.dataset.gone = '1'
    toast.classList.remove('is-in')
    toast.classList.add('is-out')
    window.setTimeout(() => toast.remove(), 280)
  }
  toast.addEventListener('click', dismiss)
  window.setTimeout(dismiss, 2800)
}

// Оставлено для совместимости: баннер больше не рисуем, сообщения идут тостами.
export function paintFlashSlot() {
  const slot = document.getElementById('flash-slot')
  if (slot) slot.replaceChildren()
}

export function flash(text, isError = false) {
  showToast(text, isError)
  renderImpl({ force: true })
}

// Keep both real panels until the last frame. Account for the inset of the
// content inside the clipping parent, including narrow phones and PC margins.
const activeSlides = new WeakMap()
export function replaceDayPanel(previous, next) {
  const parent = previous.parentElement
  activeSlides.get(parent)?.()
  if (!parent || !next.classList.contains('day-swap') || !motionOk()) {
    previous.replaceWith(next)
    return
  }
  const before = previous.getBoundingClientRect()
  const container = parent.getBoundingClientRect()
  if (!before.width || !before.height) {
    previous.replaceWith(next)
    return
  }
  const sign = next.classList.contains('day-swap-right') ? -1 : 1
  const distance = Math.ceil(Math.max(before.width, container.width))
  const left = before.left - container.left - parent.clientLeft + parent.scrollLeft
  const top = before.top - container.top - parent.clientTop + parent.scrollTop
  next.style.setProperty('--day-slide-start', sign * distance + 'px')
  next.classList.add('day-slide-in')
  const outgoing = previous
  outgoing.classList.remove('day-swap', 'day-swap-left', 'day-swap-right', 'day-slide-in', 'day-drag-preview')
  outgoing.classList.add('day-outgoing')
  outgoing.removeAttribute('id')
  outgoing.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'))
  outgoing.setAttribute('aria-hidden', 'true')
  outgoing.inert = true
  Object.assign(outgoing.style, {left:left+'px', top:top+'px', width:before.width+'px', transition:'none', transform:''})
  outgoing.style.setProperty('--day-slide-end', -sign * distance + 'px')
  const oldHeight = next.style.minHeight
  next.style.minHeight = before.height + 'px'
  parent.insertBefore(next, outgoing)
  let timer
  function finish() {
    if (activeSlides.get(parent) !== finish) return
    activeSlides.delete(parent)
    clearTimeout(timer)
    outgoing.remove()
    next.style.minHeight = oldHeight
    next.style.removeProperty('--day-slide-start')
    next.classList.remove('day-slide-in', 'day-swap', 'day-swap-left', 'day-swap-right')
  }
  activeSlides.set(parent, finish)
  const animations = [next, outgoing].flatMap(node => node.getAnimations?.() || [])
    .filter(a => a.animationName === 'day-slide-in' || a.animationName === 'day-slide-out')
  if (animations.length) Promise.allSettled(animations.map(a => a.finished)).then(finish)
  else {
    outgoing.addEventListener('animationend', e => {
      if (e.target === outgoing && e.animationName === 'day-slide-out') finish()
    })
    timer = setTimeout(finish, 550)
  }
}
