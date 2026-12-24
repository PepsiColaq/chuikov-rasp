// Состояние приложения и тема.
//
// state — один большой объект: экраны меняют его поля (state.tab = 'home'),
// но сам объект не пересоздаётся. Поэтому его безопасно импортировать:
// все модули видят одни и те же поля.
//
// Ключи localStorage вынесены сюда же: их читают и состояние, и выбор группы.

import { clockNow } from './clock.js'

export const SELECTED_GROUP_KEY = 'rasp_selected_group_v3'

/** Вторая группа для сравнения расписаний — запоминается между заходами. */
export const COMPARE_GROUP_KEY = 'rasp_compare_group_v1'

/** Вторая группа для сравнения СЕССИЙ — отдельный ключ, чтобы экраны не спорили. */
export const COMPARE_SESSION_GROUP_KEY = 'rasp_compare_session_group_v1'

export const THEME_KEY = 'rasp_theme_v1'

export const SCHEDULE_VIEW_KEY = 'rasp_schedule_view_v1'
/** Человек сам жал «Сетка / Неделя / Сессия» — автовыбор больше не вмешивается. */
export const SCHEDULE_VIEW_PICKED_KEY = 'rasp_schedule_view_picked_v1'

export const WEEK_MAX = 26

const VIEWS = ['grid', 'simple', 'session']

function readScheduleView() {
  try {
    const v = localStorage.getItem(SCHEDULE_VIEW_KEY)
    return VIEWS.includes(v) ? v : 'grid'
  } catch {
    return 'grid'
  }
}

function readViewPicked() {
  try {
    return localStorage.getItem(SCHEDULE_VIEW_PICKED_KEY) === '1'
  } catch {
    return false
  }
}

export function setScheduleView(mode, { picked = true } = {}) {
  const next = VIEWS.includes(mode) ? mode : 'grid'
  state.scheduleView = next
  if (!picked) return
  state.scheduleViewPicked = true
  try {
    localStorage.setItem(SCHEDULE_VIEW_KEY, next)
    localStorage.setItem(SCHEDULE_VIEW_PICKED_KEY, '1')
  } catch {
    /* ignore */
  }
}

export const state = {
  tab: 'home',
  /** Подрежим вкладки «Учёба»: 'grades' — журнал и оценки, 'hw' — домашка */
  studyMode: 'grades',
  /** Подэкран профиля: '' — сам профиль, 'overrides' — замены, 'group' — моя группа */
  moreScreen: '',
  /**
   * Сдвиг месяца в календаре относительно текущего: null — ещё не листали,
   * сетка показывает месяц выбранной даты; 0 — вернулись к текущему месяцу.
   */
  calendarMonthOffset: null,
  /** Вид расписания: 'grid' (сетка месяца) | 'simple' (неделя) | 'session' (список сессии) */
  scheduleView: readScheduleView(),
  /** true — человек сам выбрал вид, автопереключение не трогаем */
  scheduleViewPicked: readViewPicked(),
  /** Уже применяли автовыбор в этот заход (чтобы не дёргать перерисовку) */
  autoViewApplied: false,
  showPastExams: false,
  /** Показывать персональные точки явки в сетке (если вошёл студент) */
  calShowAttendance: true,
  groupId: localStorage.getItem(SELECTED_GROUP_KEY) || '',
  /** Вторая группа для сравнения — тоже переживает перезапуск. */
  compareGroupId: (() => {
    try {
      return localStorage.getItem(COMPARE_GROUP_KEY) || ''
    } catch {
      return ''
    }
  })(),
  /** День недели в сравнении групп: 0 — ещё не выбран, берём как в расписании. */
  compareDay: 0,
  /** Вторая группа для сравнения сессий — отдельно от недельного сравнения. */
  compareSessionGroupId: (() => {
    try {
      return localStorage.getItem(COMPARE_SESSION_GROUP_KEY) || ''
    } catch {
      return ''
    }
  })(),
  day: clockNow().getDay() || 7,
  weekOffset: 0,
  prevGroupId: '',
  expandedHw: new Set(),
  /** На вкладке ДЗ: после рендера проскроллить к дню `{ notify: bool }` */
  hwDaySeek: null,
  /** На телефоне фильтруем ДЗ только после явного выбора даты. */
  hwFilterDate: '',
  /** Одноразовый флаг: следующий рендер вкладки показать каскадом */
  cascade: true,
  /** Направление анимации смены дня: 'left' | 'right' | null */
  daySwap: null,
  adminCodeGroupId: '',
  /** id кода с раскрытой формой имени/роли (без prompt) */
  adminCodeEditId: '',
  /** id кода с подтверждением отзыва в карточке */
  adminCodeRevokeId: '',
  /** id доп. админа с подтверждением отзыва в карточке */
  adminRemoveId: '',
  /** Последний выданный админ-код — переживает перерисовку панели */
  adminIssuedNote: '',
  /** Раскрытые секции админки (как ДЗ): codes | admins | support | site | audit | groups | stats */
  adminOpen: new Set(),
  overrideDraft: null,
  showInstallHelp: false,
  highlightLogin: false,
  loginNeedWho: false,
  loginCodeDraft: '',
  loginWhoDraft: '',
  legalDoc: null,
  teacherQuery: '',
  teacherDate: '',
  /** 'teacher' | 'room' — что ищем во вкладке «Преп.» */
  teacherMode: 'teacher',
  roomQuery: '',
  roomDate: '',
  /** Админ: дата для свободных аудиторий */
  freeRoomsDate: '',
  /** Слот пары «HH:MM|HH:MM» */
  freeRoomsSlot: '',
  /** Подсвечивать чип «Сейчас» */
  freeRoomsNow: true,
  /** Поиск в выдаче доступа к аудиториям / банах */
  roomsAccessQuery: '',
  /** Поиск в выдаче доступа к сравнению групп */
  compareAccessQuery: '',
  sessionAccessQuery: '',
  bansQuery: '',
  /** id кода с формой «забанить + причина» */
  adminBanId: '',
  /** Журнал пары: { groupId, date, lessonId, start, end, subject } */
  journal: null,
  /** current | final */
  gradesMode: 'current',
  /** Раскрытый предмет в «Текущих оценках» */
  openSubject: '',
  gradeTip: '',
  /** Сторона «+оценка»: какой вид работы выбран */
  gradeKind: 'answer',
  /** id студента, у которого открыт выбор оценки */
  gradeAddFor: '',
  /** Статус построения на текущий день: { cancelled, note, canEdit, marks } */
  formationDay: null,
  /** Открытый экран расхода построения: { groupId, date, formStart, anchorStart } */
  formationMarks: null,
  /** Новости на главной: индекс открытой карточки, открыт ли компоузер */
  newsIndex: 0,
  /** true — пользователь сам трогал/листал карусель: автолистание выключено */
  newsAutoStop: false,
  newsCompose: false,
  /** Черновик новости между перерисовками: { title, body, pinned, attachments } */
  newsDraft: null,
  /** Событие, которое сейчас правим (или null — создаём новое). */
  newsEdit: null,
  /** Черновик программы в редакторе или null, если редактор закрыт */
  programDraft: null,
  message: null,
  error: null,
}

export function toggleTheme() {
  const update = () => {
    const dark = document.documentElement.dataset.theme !== 'dark'
    applyTheme(dark ? 'dark' : 'light')
    document.querySelector('.theme-toggle-ico')?.classList.toggle('is-dark', dark)
    const label = document.querySelector('.more-settings .more-row .more-row-sub')
    if (label) label.textContent = dark ? 'Тёмная · сменить' : 'Светлая · сменить'
  }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update()
    return
  }
  if (!document.startViewTransition) {
    update()
    const glyph = document.querySelector(document.documentElement.dataset.theme === 'dark'
      ? '.mobile-theme > svg:first-child' : '.mobile-theme > svg:last-child')
    glyph?.animate?.([
      { opacity: 0, transform: 'rotate(-48deg) scale(.55)' },
      { opacity: 1, transform: 'none' },
    ], { duration: 250, easing: 'cubic-bezier(.18,.7,.25,1)' })
    return
  }
  document.startViewTransition(update)
}

export function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light'
  document.documentElement.setAttribute('data-theme', t)
  const bar = document.querySelector('meta[name="theme-color"]')
  if (bar) bar.content = t === 'dark' ? '#0c111d' : '#f3f6fb'
  try {
    localStorage.setItem(THEME_KEY, t)
  } catch {
    /* ignore */
  }
}
