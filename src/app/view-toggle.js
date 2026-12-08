// Переключатель «Сетка / Неделя / Сессия» в шапке экрана «Расписание».
//
// Живёт отдельным модулем, потому что нужен сразу двум местам:
//   • navigation.js — рисует шапку;
//   • pager.js      — обновляет шапку без полной перерисовки.
// Если бы pager импортировал navigation, получился бы цикл
// (navigation → pager → navigation), и часть импортов стала бы undefined.

import { setScheduleView, state } from '../lib/app-state.js'
import { hapticTap } from '../lib/ui-feedback.js'
import { el } from '../lib/security.js'
import { sessionLessonsForGroup } from '../lib/store.js'
import { hub } from './hub.js'

/** Есть ли у текущей группы сессионные пары — только тогда показываем третий сегмент. */
export function hasSessionView() {
  return !!state.groupId && sessionLessonsForGroup(state.groupId).length > 0
}

function applyView(mode) {
  hapticTap()
  // Выбор человека запоминаем: автопереключение больше не будет его перебивать.
  setScheduleView(mode, { picked: true })
  // Панель расписания пересобирается целиком: сетка, неделя и сессия — разные
  // наборы узлов, точечно их не подменить.
  if (!hub.refreshTabPanes(['schedule'])) hub.render({ force: true })
  else hub.softUpdateNav()
}

export function scheduleViewToggle() {
  // Группа могла потерять сессию (сменили группу) — «Сессия» больше не вид.
  if (!hasSessionView() && state.scheduleView === 'session') state.scheduleView = 'grid'

  const seg = (mode, label) => {
    const active = state.scheduleView === mode
    return el('button', {
      type: 'button',
      role: 'tab',
      className: `sched-view-seg${active ? ' active' : ''}`,
      'aria-selected': active ? 'true' : 'false',
      text: label,
      dataset: { viewMode: mode },
      onClick: () => {
        if (state.scheduleView === mode) return
        applyView(mode)
      },
    })
  }

  const kids = [seg('grid', 'Сетка'), seg('simple', 'Неделя')]
  if (hasSessionView()) kids.push(seg('session', 'Сессия'))

  return el(
    'div',
    { className: 'sched-view-bar' },
    [
      el(
        'div',
        {
          className: 'sched-view-toggle',
          role: 'tablist',
          'aria-label': 'Вид расписания',
          dataset: { viewToggle: '1' },
        },
        kids,
      ),
    ],
  )
}

/**
 * Подсветить активный сегмент, если переключатель уже нарисован.
 *
 * Раньше здесь же прятался переключатель вне вкладки «Расписание», но теперь
 * он рисуется только внутри панели расписания (см. renderDays), поэтому
 * скрывать нечего — осталась синхронизация активного класса для тех путей,
 * где панель не пересобирается целиком.
 */
export function syncScheduleViewToggle() {
  const box = document.querySelector('#app .sched-view-toggle')
  if (!box) return false
  if (!hasSessionView() && state.scheduleView === 'session') state.scheduleView = 'grid'

  const wantSession = hasSessionView()
  const sessionSeg = box.querySelector('.sched-view-seg[data-view-mode="session"]')
  if (wantSession && !sessionSeg) {
    box.append(
      el('button', {
        type: 'button',
        role: 'tab',
        className: 'sched-view-seg',
        'aria-selected': 'false',
        text: 'Сессия',
        dataset: { viewMode: 'session' },
        onClick: () => applyView('session'),
      }),
    )
  } else if (!wantSession && sessionSeg) {
    sessionSeg.remove()
  }

  for (const btn of box.querySelectorAll('.sched-view-seg')) {
    const isActive = btn.dataset.viewMode === state.scheduleView
    btn.classList.toggle('active', isActive)
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false')
  }
  return true
}
