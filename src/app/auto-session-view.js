/**
 * Автовыбор вида расписания под сессию.
 *
 * Правило: если у группы есть сессионные пары и сейчас идёт сессия или
 * каникулы между её волнами — при первом заходе в «Расписание» открываем
 * список сессии. Как только человек сам нажал «Сетка / Неделя / Сессия»,
 * его выбор запоминается навсегда (scheduleViewPicked) и мы больше не лезем.
 *
 * Вынесено отдельным модулем: нужно и app-state (старт), и screens/schedule
 * (отрисовка), а store импортировать в app-state нельзя — будет цикл.
 */
import { setScheduleView, state } from '../lib/app-state.js'
import { sessionStatusForGroup, sessionWavesForGroup } from '../lib/store.js'
import { todayISO } from '../lib/time.js'

/** Нужно ли включить список сессии прямо сейчас. */
export function shouldAutoOpenSession() {
  if (state.scheduleViewPicked) return false
  const groupId = state.groupId
  if (!groupId) return false
  const waves = sessionWavesForGroup(groupId)
  if (!waves.length) return false
  const status = sessionStatusForGroup(groupId, todayISO())
  if (!status) return false
  // 'date' и 'wave' — сессия идёт; 'gap' — каникулы между волнами (список
  // всё равно полезнее: видно, когда следующий экзамен).
  return status.kind === 'date' || status.kind === 'wave' || status.kind === 'gap'
}

/**
 * Применить автовыбор один раз за заход. Возвращает true, если вид изменился —
 * вызывающему тогда нужно перерисовать панель.
 */
export function applyAutoSessionView() {
  if (state.autoViewApplied) return false
  state.autoViewApplied = true
  if (state.scheduleView === 'session' || !shouldAutoOpenSession()) return false
  // picked: false — это наш выбор, а не человека: ручной выбор потом перебьёт его.
  setScheduleView('session', { picked: false })
  return true
}
