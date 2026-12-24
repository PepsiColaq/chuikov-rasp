import { el } from './security.js'
import { motionOk } from './ui-feedback.js'

// Содержимое монтируем только при открытии. CSS может развернуть переход
// с текущей высоты, даже если следующий тап был ещё до конца анимации.
export function disclosure(button, opened, build, onChange) {
  const body = el('div', { className: 'disclosure' })
  const inner = el('div', { className: 'disclosure-content' })
  body.append(inner)
  let open = opened
  const measure = () => {
    if (open) body.style.setProperty('--content-height', inner.offsetHeight + 'px')
  }
  // В «Посещениях» и списках людей данные поступают уже после открытия.
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
  function sync() {
    button.setAttribute('aria-expanded', String(open))
    body.inert = !open
    if (open) {
      if (!inner.hasChildNodes()) inner.append(build())
      observer?.observe(inner)
      if (body.isConnected && observer) measure()
    } else {
      observer?.disconnect()
    }
    body.classList.toggle('is-open', open)
  }
  function setOpen(next) {
    if (open === next) return
    open = next
    sync()
    onChange(open)
    const pane = body.closest('.tab-pane')
    const before = pane?.scrollTop
    const finish = () => {
      if (!open) {
        inner.replaceChildren()
        return
      }
      // Если кнопка у нижней кромки, показать начало текста, не утягивая
      // заголовок наверх. Ручную прокрутку и другие вкладки не трогаем.
      if (!pane || pane.inert || !pane.isConnected || pane.scrollTop !== before) return
      const rect = body.getBoundingClientRect()
      const delta = rect.top + Math.min(rect.height, 130) + 12 - pane.getBoundingClientRect().bottom
      if (delta > 0) pane.scrollBy?.({ top: delta, behavior: motionOk() ? 'smooth' : 'instant' })
    }
    const transition = motionOk() && body.getAnimations?.().find(a => a.transitionProperty === 'height')
    if (transition) transition.finished.then(finish, () => {})
    else finish()
  }
  sync()
  button.addEventListener('click', () => setOpen(!open))
  return { body, setOpen }
}
