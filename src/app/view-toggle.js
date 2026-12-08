// Переключатель «Сетка / Неделя» в шапке экрана «Расписание».
//
// Живёт отдельным модулем, потому что нужен сразу двум местам:
//   • navigation.js — рисует шапку;
//   • pager.js      — обновляет шапку без полной перерисовки.
// Если бы pager импортировал navigation, получился бы цикл
// (navigation → pager → navigation), и часть импортов стала бы undefined.

import { setScheduleView, state } from '../lib/app-state.js'
import { hapticTap } from '../lib/ui-feedback.js'
import { el } from '../lib/security.js'
import { hub } from './hub.js'

function applyView(mode) {
  hapticTap()
  setScheduleView(mode)
  // Панель расписания пересобирается целиком: сетка и неделя — разные наборы
  // узлов, точечно их не подменить.
  if (!hub.refreshTabPanes(['schedule'])) hub.render({ force: true })
  else hub.softUpdateNav()
}

export function scheduleViewToggle() {
  const seg = (mode, label) => {
    const active = state.scheduleView === mode
    return el('button', {
      type: 'button',
      role: 'tab',
      className: `sched-view-seg${active ? ' active' : ''}`,
      'aria-selected': active ? 'true' : 'false',
      text: label,
      onClick: () => {
        if (state.scheduleView === mode) return
        applyView(mode)
      },
    })
  }

  return el(
    'div',
    {
      className: 'sched-view-toggle',
      role: 'tablist',
      'aria-label': 'Вид расписания',
      dataset: { viewToggle: '1' },
    },
    [seg('grid', 'Сетка'), seg('simple', 'Неделя')],
  )
}

/**
 * Показать переключатель только на вкладке «Расписание» и привести
 * выделенный сегмент в соответствие с state.
 * Зовётся из softUpdateTopLead — там шапка обновляется без render.
 */
export function syncScheduleViewToggle() {
  const box = document.querySelector('.topbar [data-view-toggle]')
  if (!box) return false
  const on = state.tab === 'schedule'
  box.classList.toggle('is-hidden', !on)
  for (const btn of box.querySelectorAll('.sched-view-seg')) {
    const isActive = btn.textContent === (state.scheduleView === 'grid' ? 'Сетка' : 'Неделя')
    btn.classList.toggle('active', isActive)
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false')
  }
  return true
}
