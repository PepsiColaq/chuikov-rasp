// Пять вкладок в одном «пейджере»: все панели всегда в DOM,
// свайп только двигает transform. Здесь же сохранение прокрутки.
//
// pendingRedraw и sync* остаются в main.js — это общая машинерия
// синхронизации, её дёргают отовсюду.

import { state, WEEK_MAX } from '../lib/app-state.js'
import { icon } from '../lib/mobile-ui.js'
import { HW_TAB_BY_DAY, TAB_ORDER } from '../lib/constants.js'
import { flash, hapticTap, motionOk } from '../lib/ui-feedback.js'
import { dateForWeekday, formatDateRu, weekdayFromISO, todayISO } from '../lib/time.js'
import { renderHome } from '../features/news.js'
import { renderDays, renderHwTab, renderSchedule } from '../screens/schedule.js'
import { renderTeachersTab } from '../screens/directory.js'
import { renderOverridesTab } from '../screens/admin.js'
import { renderMore } from '../screens/more.js'
import { el } from '../lib/security.js'
import { getGroup, getLessons, getSession, lessonsForDate } from '../lib/store.js'
import { canWriteHomeworkGroup, resolveHomeworkEditor, studyGroupTarget } from '../lib/journal.js'
import { renderGradesTab } from '../journal-ui.js'
import { renderTeacherStudy } from '../screens/teachers.js'
import { hub } from './hub.js'
import { syncScheduleViewToggle } from './view-toggle.js'

// Эти функции живут в main.js — зовём их через мост, а не импортом (иначе цикл).
const refreshTabPanes = (...args) => hub.refreshTabPanes(...args)
const render = (...args) => hub.render(...args)
const tabLeadText = (...args) => hub.tabLeadText(...args)

export function pagerWidth() {
  const stage = document.getElementById('tab-stage')
  const sw = stage?.clientWidth || 0
  if (sw > 0) return sw
  // stage ещё не в DOM / без layout — оценка по ширине #app или окна (не жёсткие 480)
  const app = document.getElementById('app')
  const aw = app?.clientWidth || 0
  if (aw > 0) return aw
  try {
    if (window.matchMedia('(min-width: 1280px)').matches) return Math.min(window.innerWidth, 1180)
    if (window.matchMedia('(min-width: 1024px)').matches) return Math.min(window.innerWidth, 1080)
    if (window.matchMedia('(min-width: 768px)').matches) return Math.min(window.innerWidth, 680)
  } catch {
    /* ignore */
  }
  return Math.min(window.innerWidth, 480) || 360
}

export function pagerIndex(tabId = state.tab) {
  const i = TAB_ORDER.indexOf(tabId)
  return i < 0 ? 0 : i
}

export function getPagerTrack() {
  return document.querySelector('#tab-stage > .tab-track.tab-pager')
}

export function sizePagerPanes(track, w) {
  if (!track) return
  track.querySelectorAll(':scope > .tab-pane').forEach((pane) => {
    pane.style.flex = `0 0 ${w}px`
    pane.style.width = `${w}px`
    pane.style.minWidth = `${w}px`
  })
}

export function pagerSetX(x, { animate = false } = {}) {
  const track = getPagerTrack()
  if (!track) return
  track.style.transition = animate && motionOk()
    ? 'transform .29s cubic-bezier(.2,.8,.25,1)'
    : 'none'
  track.style.transform = `translate3d(${x}px,0,0)`
}

export function pagerSnapToIndex(index, { animate = false } = {}) {
  const w = pagerWidth()
  const track = getPagerTrack()
  sizePagerPanes(track, w)
  const i = Math.max(0, Math.min(TAB_ORDER.length - 1, index))
  pagerSetX(-i * w, { animate })
  return i
}

export function buildPersistentPager(group, { cascadeTab = null } = {}) {
  const w = pagerWidth()
  const track = el('div', { className: 'tab-track tab-pager' })
  const active = pagerIndex()
  for (let idx = 0; idx < TAB_ORDER.length; idx++) {
    const tabId = TAB_ORDER[idx]
    const pane = el('div', { className: 'tab-pane', dataset: { tab: tabId } })
    pane.inert = idx !== active
    pane.style.flex = `0 0 ${w}px`
    pane.style.width = `${w}px`
    pane.style.minWidth = `${w}px`
    pane.append(
      renderTabBody(tabId, group, {
        cascade: cascadeTab === tabId,
      }),
    )
    track.append(pane)
  }
  track.style.transition = 'none'
  track.style.transform = `translate3d(${-active * w}px,0,0)`
  return track
}

/** Старые id вкладок → актуальные панели пейджера (переходники остались в коде). */
export function paneTabId(tabId) {
  if (tabId === 'hw') return 'grades'
  if (tabId === 'overrides') return 'more'
  return tabId
}

/** Сохранить скролл вкладки через render/refresh (иначе прыжок вверх при раскрытии ДЗ) */
export function withTabScrollPreserved(tabId, fn) {
  const pane = document.querySelector(`#tab-stage .tab-pane[data-tab="${tabId}"]`)
  const top = pane ? pane.scrollTop : 0
  const left = pane ? pane.scrollLeft : 0
  const result = fn()
  const restore = () => {
    const p = document.querySelector(`#tab-stage .tab-pane[data-tab="${tabId}"]`)
    if (!p) return
    p.scrollTop = top
    p.scrollLeft = left
  }
  restore()
  requestAnimationFrame(() => {
    restore()
    requestAnimationFrame(restore)
  })
  return result
}

/** Сброс скролла окна — иначе после ДЗ «Пары/Преп» выглядят пустыми */
export function resetWindowScroll() {
  try {
    window.scrollTo(0, 0)
    document.documentElement.scrollTop = 0
    document.body.scrollTop = 0
  } catch {
    /* ignore */
  }
}

/** Позиция прокрутки панели вкладки: `{ top, left }` или null. */
export function readPaneScroll(tabId = state.tab) {
  const pane = document.querySelector(`#tab-stage .tab-pane[data-tab="${paneTabId(tabId)}"]`)
  if (!pane) return null
  return { top: pane.scrollTop || 0, left: pane.scrollLeft || 0 }
}

/**
 * Вернуть прокрутку после пересборки DOM.
 * Повторяем в двух кадрах: высота панели может измениться уже после вставки
 * (подгрузка шрифтов, картинок), и тогда браузер обнулит scrollTop.
 */
export function restorePaneScroll(tabId = state.tab, pos) {
  if (!pos) return
  const apply = () => {
    const pane = document.querySelector(`#tab-stage .tab-pane[data-tab="${paneTabId(tabId)}"]`)
    if (!pane) return
    pane.scrollTop = pos.top
    if (pos.left) pane.scrollLeft = pos.left
  }
  apply()
  requestAnimationFrame(() => {
    apply()
    requestAnimationFrame(apply)
  })
}

export function journalCtx() {
  return {
    el,
    state,
    flash,
    render,
    getGroup,
    getLessons,
    /** Пары группы на дату: в сессию это экзамены, иначе недельный шаблон. */
    lessonsOn: (groupId, dateStr) => lessonsForDate(groupId, dateStr),
    formatDateRu,
    dateForWeekday,
    weekdayFromISO,
    todayISO,
    weekMax: WEEK_MAX,
    selectJournalDate(day, weekOffset) {
      const week = Math.max(-WEEK_MAX, Math.min(WEEK_MAX, weekOffset))
      if (week === state.weekOffset && day === Number(state.day)) return
      hapticTap()
      state.weekOffset = week
      state.day = day
      state.calendarMonthOffset = null
      refreshTabPanes(['schedule'])
      softUpdateNav()
    },
  }
}

function refreshHomeworkRights(wrap, groupId, tabs) {
  const session = getSession()
  if (session?.role !== 'student' || !session.token || session.groupId !== groupId || canWriteHomeworkGroup(session, groupId)) return
  resolveHomeworkEditor(session, groupId).then(allowed => {
    if (allowed && wrap.isConnected && state.groupId === groupId && getSession()?.token === session.token) refreshTabPanes(tabs)
  }).catch(() => {})
}

export function renderTabBody(tabId, group, opts = {}) {
  const consumeCascade = opts.cascade === undefined
  const wantCascade = consumeCascade ? state.cascade : !!opts.cascade
  if (consumeCascade) state.cascade = false
  const cascade = tabId !== 'schedule' && wantCascade && motionOk()
  const wrap = el('div', { className: cascade ? 'tab-pane-inner do-cascade' : 'tab-pane-inner' })
  const heading = { grades: 'Учёба', teachers: 'Поиск', more: 'Профиль' }[tabId]
  if (heading && (tabId !== 'more' || !state.moreScreen)) {
    wrap.append(el('div', { className: 'screen-head mobile-only' }, [el('h2', { text: heading })]))
  }
  if (tabId === 'home') wrap.append(renderHome())
  else if (tabId === 'schedule') {
    wrap.append(renderDays({ allowGrid: true, showViewToggle: true }))
    if (state.scheduleView !== 'session') wrap.append(renderSchedule())
    refreshHomeworkRights(wrap, group?.id || state.groupId, ['schedule'])
  } else if (tabId === 'grades') wrap.append(renderStudyTab())
  else if (tabId === 'teachers') wrap.append(renderTeachersTab())
  // Старые id: панелей для них больше нет, но внутренние вызовы остались рабочими
  else if (tabId === 'hw') wrap.append(renderDays(), renderHwTab())
  else if (tabId === 'overrides') wrap.append(renderOverridesTab(group || getGroup(state.groupId)))
  else wrap.append(renderMore())
  if (cascade) {
    const done = () => wrap.classList.remove('do-cascade')
    wrap.addEventListener('animationend', done, { once: true })
    window.setTimeout(done, 520)
  }
  return wrap
}

/** Вкладка «Учёба»: журнал с оценками и домашка — переключатель в шапке вкладки. */
export function renderStudyTab() {
  if (getSession()?.role === 'teacher') return renderTeacherStudy()
  const wrap = el('div', { className: 'panel study-panel' })
  const target = studyGroupTarget(getSession(), state.groupId)
  const ownGroup = target !== state.groupId ? getGroup(target) : null
  if (ownGroup) {
    const selected = getGroup(state.groupId)
    wrap.append(el('div', { className: 'card study-group-gate' }, [
      el('div', { className: 'study-group-gate-icon' }, [icon('grades', 28)]),
      el('h3', { text: 'Учёба в своей группе' }),
      el('p', { className: 'muted', text: 'Сейчас вы смотрите ' + (selected?.name || 'другую группу') + '. Журнал и домашка привязаны к вашему коду доступа.' }),
      el('div', { className: 'study-group-membership' }, [
        el('span', { className: 'muted', text: 'Ваша группа' }),
        el('strong', { text: ownGroup.name }),
      ]),
      el('button', { type: 'button', className: 'btn study-own-group', text: 'Перейти в ' + ownGroup.name, onClick: () => hub.gotoTab('grades', { ownStudy: true }) }),
      el('button', { type: 'button', className: 'btn secondary study-foreign-schedule', text: 'Вернуться к расписанию', onClick: () => hub.gotoTab('schedule') }),
    ]))
    return wrap
  }
  const mode = state.studyMode === 'hw' ? 'hw' : 'grades'
  const chip = (id, label) =>
    el('button', {
      type: 'button',
      className: `study-tab${mode === id ? ' is-on' : ''}`,
      'aria-pressed': String(mode === id),
      text: label,
      onClick: () => {
        if (mode === id) return
        hapticTap()
        state.studyMode = id
        if (id === 'hw' && HW_TAB_BY_DAY) state.hwDaySeek = null
        if (!refreshTabPanes(['grades'])) render({ force: true })
        else softUpdateNav()
      },
    })
  // Переключатель — часть шапки вкладки, а не отдельная «карточка с отступом».
  wrap.append(
    el('div', { className: 'study-head' }, [
      el('div', { className: 'study-tabs' }, [chip('grades', 'Журнал'), chip('hw', 'Домашка')]),
    ]),
  )
  if (mode === 'hw') {
    wrap.append(renderDays(), renderHwTab())
    refreshHomeworkRights(wrap, state.groupId, ['grades'])
  }
  else wrap.append(renderGradesTab(journalCtx()))
  return wrap
}

export function softUpdateNav() {
  getPagerTrack()?.querySelectorAll(':scope > .tab-pane').forEach((pane) => {
    pane.inert = pane.dataset.tab !== paneTabId(state.tab)
  })
  const nav = document.querySelector('nav.nav')
  if (!nav) return false
  const buttons = [...nav.querySelectorAll(':scope > button')]
  buttons.forEach((btn, i) => {
    const id = TAB_ORDER[i]
    if (!id) return
    btn.classList.toggle('active', state.tab === id)
    if (state.tab === id) btn.setAttribute('aria-current', 'page')
    else btn.removeAttribute('aria-current')
  })
  softUpdateTopLead()
  return buttons.length === TAB_ORDER.length
}

/** Подпись под названием группы («Пары» / «ДЗ» / …) при смене вкладки без полного render */
export function softUpdateTopLead() {
  const sub = document.querySelector('.topbar .topbar-sub')
  const group = state.groupId ? getGroup(state.groupId) : null
  const text = tabLeadText(state.tab, group) || '\u00a0'
  if (sub && sub.textContent !== text) sub.textContent = text
  // Переключатель «Сетка / Неделя» живёт в шапке и виден только на расписании.
  syncScheduleViewToggle()
  return !!sub
}
