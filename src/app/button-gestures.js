// Touch-friendly control gestures. Native keyboard clicks and editable text stay untouched.
const touchLike = e => e.pointerType === 'touch' || e.pointerType === 'pen'
const buttonAt = target => target?.closest?.('button, [role="button"]')
const enabled = button => button && !button.disabled && button.getAttribute('aria-disabled') !== 'true'
const inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom

// A long press commits once on release, never on a timer. Ordinary taps keep native clicks.
export function installLongPressButtons(doc, now = () => performance.now()) {
  let press = null
  let suppress = null
  doc.addEventListener('pointerdown', e => {
    suppress = null
    if (!touchLike(e) || e.isPrimary === false || e.button !== 0) return
    const button = buttonAt(e.target)
    if (!enabled(button) || !button.closest('#app') || button.closest('nav.nav')) return
    press = { button, id: e.pointerId, x: e.clientX, y: e.clientY, at: now() }
  }, true)
  doc.addEventListener('pointermove', e => {
    if (press?.id !== e.pointerId) return
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 7) press = null
  }, true)
  doc.addEventListener('pointercancel', e => { if (press?.id === e.pointerId) press = null }, true)
  doc.addEventListener('pointerup', e => {
    if (press?.id !== e.pointerId) return
    const { button, at } = press
    press = null
    if (now() - at < 650 || !button.isConnected || !enabled(button) || !inside(button.getBoundingClientRect(), e.clientX, e.clientY)) return
    suppress = { button, x: e.clientX, y: e.clientY, until: now() + 800 }
    button.click()
  }, true)
  doc.addEventListener('click', e => {
    if (!e.isTrusted || e.detail === 0 || !suppress || now() > suppress.until) return
    // A render can replace the original button before the browser's native click.
    // The following click still belongs to the same finger release, not a new tap.
    const samePoint = Math.hypot(e.clientX - suppress.x, e.clientY - suppress.y) <= 24
    if (buttonAt(e.target) !== suppress.button && !samePoint) return
    e.preventDefault()
    e.stopImmediatePropagation()
    suppress = null
  }, true)
  doc.addEventListener('contextmenu', e => {
    const button = buttonAt(e.target)
    if (button?.closest('#app') && (touchLike(e) || press?.button === button || button.closest('nav.nav.is-nav-pressing'))) e.preventDefault()
  }, true)
}

// Move the existing selection pill under the finger. Only release commits a tab.
export function wireNavDrag(nav, isMobile = () => true) {
  const win = nav.ownerDocument.defaultView
  let press = null
  let suppress = false
  let suppressTimer = 0
  let preview = null
  const buttons = () => [...nav.querySelectorAll(':scope > button')]
  const nearest = (x) => buttons().filter(enabled).reduce((best, button) => {
    const r = button.getBoundingClientRect()
    const distance = Math.abs(x - (r.left + r.right) / 2)
    return !best || distance < best.distance ? { button, distance } : best
  }, null)?.button
  const clear = () => {
    press = null
    preview?.classList.remove('is-nav-preview')
    preview = null
    nav.classList.remove('is-nav-pressing', 'is-nav-dragging')
    nav.style.removeProperty('--nav-center')
  }
  nav.addEventListener('pointerdown', e => {
    if (!isMobile() || e.isPrimary === false || e.button !== 0 || press) return
    const button = buttonAt(e.target)
    if (!enabled(button) || button.parentElement !== nav) return
    suppress = false
    win.clearTimeout(suppressTimer)
    press = { id: e.pointerId, button, x: e.clientX, y: e.clientY, drag: false, cancelled: false }
    nav.classList.add('is-nav-pressing')
    try { button.setPointerCapture?.(e.pointerId) } catch {}
  })
  nav.addEventListener('pointermove', e => {
    if (press?.id !== e.pointerId || press.cancelled) return
    const dx = Math.abs(e.clientX - press.x), dy = Math.abs(e.clientY - press.y)
    if (!press.drag) {
      if (Math.max(dx,dy) < 7) return
      if (dy > dx) { press.cancelled = true; return }
      press.drag = true
      nav.classList.add('is-nav-dragging')
    }
    const rect = nav.getBoundingClientRect()
    const all = buttons()
    const left = all[0]?.getBoundingClientRect(), right = all.at(-1)?.getBoundingClientRect()
    if (!left || !right || !rect.width) return
    const x = Math.max((left.left+left.right)/2, Math.min((right.left+right.right)/2, e.clientX))
    nav.style.setProperty('--nav-center', (x-rect.left)+'px')
    const target = nearest(x)
    if (target !== preview) {
      preview?.classList.remove('is-nav-preview')
      preview = target
      preview?.classList.add('is-nav-preview')
    }
    if (e.cancelable) e.preventDefault()
  })
  const finish = (e, cancelled = false) => {
    if (press?.id !== e.pointerId) return
    const info = press
    const target = !cancelled && !info.cancelled && inside(nav.getBoundingClientRect(), e.clientX, e.clientY)
      ? (info.drag ? nearest(e.clientX) : inside(info.button.getBoundingClientRect(), e.clientX, e.clientY) ? info.button : null)
      : null
    clear()
    // Pointer activation is handled here, so swallow the subsequent trusted click.
    suppress = true
    suppressTimer = win.setTimeout(() => { suppress = false }, 800)
    if (enabled(target) && (!info.drag || !target.classList.contains('active'))) target.click()
  }
  nav.addEventListener('pointerup', e => finish(e))
  nav.addEventListener('pointercancel', e => finish(e, true))
  nav.addEventListener('lostpointercapture', e => { if (press?.id === e.pointerId) finish(e, true) })
  nav.addEventListener('click', e => {
    if (!suppress || !e.isTrusted || e.detail === 0) return
    e.preventDefault()
    e.stopImmediatePropagation()
    suppress = false
    win.clearTimeout(suppressTimer)
  }, true)
}
