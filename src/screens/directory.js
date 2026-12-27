// Вкладка «Поиск»: поиск преподавателя или свободной аудитории
// по дате и паре.
//
// Два режима в одном экране: по преподавателю и по аудитории. Результаты
// собираются отдельными функциями, чтобы не дублировать разметку.

import { state } from '../lib/app-state.js'
import { subjectLabel } from '../lib/mobile-ui.js'
import { calendarDateForWeekday, weekdayNumFromIso, formatDateRu, hhmmToMinutes, normalizeSuggestKey, nowMinutesOfDay, teacherDateLabel, todayISO } from '../lib/time.js'
import { el } from '../lib/security.js'
import { findRoomSlots, findTeacherSlots, findTeacherUpcoming, listDayPairSlots, listScheduleRooms, suggestRooms, suggestTeachers } from '../lib/store.js'
import { DAY_NAMES } from '../data/seed.js'
import { hub } from '../app/hub.js'

// Эти функции живут в main.js — зовём их через мост, а не импортом (иначе цикл).
const gotoTab = (...args) => hub.gotoTab(...args)
const render = (...args) => hub.render(...args)

// Store only explicitly chosen results, not every partial keystroke.
const RECENT_KEY = 'rasp_directory_recent_v1'
function readRecent(kind) {
  try {
    const data = JSON.parse(localStorage.getItem(RECENT_KEY) || '{}')
    return Array.isArray(data?.[kind])
      ? data[kind].filter(x => typeof x === 'string' && x.trim() && x.length <= 120).slice(0, 5)
      : []
  } catch { return [] }
}
function writeRecent(kind, values) {
  try {
    const data = JSON.parse(localStorage.getItem(RECENT_KEY) || '{}') || {}
    localStorage.setItem(RECENT_KEY, JSON.stringify({ ...data, [kind]: values }))
  } catch { /* History is optional when storage is disabled. */ }
}
function rememberSearch(kind, value) {
  const name = String(value || '').trim()
  if (!name || name.length > 120) return
  const key = normalizeSuggestKey(name)
  writeRecent(kind, [name, ...readRecent(kind).filter(x => normalizeSuggestKey(x) !== key)].slice(0, 5))
}
function commitSearch(kind, input) {
  const options = kind === 'room' ? suggestRooms(input.value, 10) : suggestTeachers(input.value, 10)
  const exact = options.find(x => normalizeSuggestKey(x) === normalizeSuggestKey(input.value))
  const selected = exact || (options.length === 1 ? options[0] : '')
  if (selected) {
    input.value = selected
    rememberSearch(kind, selected)
  }
}
function recentSearchNodes(kind, input, paintResults) {
  const history = readRecent(kind)
  if (!history.length || input.value.trim()) return []
  return [
    el('div', { className: 'teacher-slot-top' }, [
      el('strong', { text: 'Недавние запросы' }),
      el('button', { type: 'button', className: 'chip', text: 'Очистить', onClick: () => {
        writeRecent(kind, [])
        paintResults()
      } }),
    ]),
    el('div', { className: 'teacher-suggest' }, history.map(name => el('button', {
      type: 'button', className: 'chip', text: name, onClick: () => {
        input.value = name
        rememberSearch(kind, name)
        paintResults()
      },
    }))),
  ]
}

// The current / upcoming slot is inferred only from the selected date and
// published timetable; cancelled lessons cannot be shown as happening now.
function chronologicalWithCurrent(slots, dateStr) {
  const rows = slots.map(slot => ({ slot, status: '' }))
  if (dateStr !== todayISO()) return rows
  const now = nowMinutesOfDay()
  let current = false
  let next = null
  let nextStart = Infinity
  for (const row of rows) {
    const a = hhmmToMinutes(row.slot.start), b = hhmmToMinutes(row.slot.end)
    if (row.slot.cancelled || a == null || b == null || b <= a) continue
    if (a <= now && now < b) {
      row.status = 'Сейчас по расписанию'
      current = true
    } else if (a > now && a < nextStart) {
      next = row
      nextStart = a
    }
  }
  if (!current && next) next.status = 'Ближайшая пара'
  return [...rows.filter(row => row.status), ...rows.filter(row => !row.status)]
}

/** Кликабельный номер аудитории: открывает вкладку «Преп.» в режиме аудитории. */
export function roomLink(room, date = todayISO()) {
  const value = String(room || '').trim()
  if (!value) return null
  return el('button', {
    type: 'button',
    className: 'room-link',
    text: `ауд. ${value}`,
    title: 'Показать, кто ещё в этом кабинете',
    onClick: (e) => {
      e.stopPropagation()
      e.preventDefault()
      state.teacherMode = 'room'
      state.roomQuery = value
      rememberSearch('room', value)
      state.roomDate = date
      gotoTab('teachers', { animate: true })
      const pane = document.querySelector('.tab-pane[data-tab="teachers"]')
      if (pane) pane.scrollTop = 0
    },
  })
}

export function renderTeacherSlotCard(s, status = '') {
  const meta = []
  if (status) meta.push(el('span', { className: 'badge', text: status }))
  if (s.cancelled) meta.push(el('span', { className: 'badge warn', text: 'пары не будет' }))
  else if (s.overrideType === 'room_only') meta.push(el('span', { className: 'badge warn', text: 'другой кабинет' }))
  else if (s.subjectChanged) meta.push(el('span', { className: 'badge warn', text: 'замена предмета' }))
  if (s.session) meta.push(el('span', { className: 'badge muted', text: 'сессия' }))
  if (s.kind) meta.push(el('span', { className: 'badge muted', text: s.kind }))
  return el('div', { className: `card teacher-slot${s.cancelled ? ' cancelled' : ''}` }, [
    el('div', { className: 'teacher-slot-top' }, [
      el('strong', { text: `${s.start}–${s.end}` }),
      el('span', { className: 'muted', text: s.teacher || s.shortTeacher || '' }),
    ]),
    el('div', { text: subjectLabel(s.subject) }),
    el('div', {
      className: 'muted',
      text: [
        s.room ? `ауд. ${s.room}` : s.remote ? 'дистанционно' : '',
        s.groupName ? `группа ${s.groupName}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    }),
    meta.length ? el('div', { className: 'lesson-meta', style: 'margin-top:6px' }, meta) : null,
    s.subjectChanged && !s.cancelled
      ? el('p', {
          className: 'muted',
          style: 'margin:6px 0 0;font-size:13px',
          text: 'При замене предмета на паре может быть другой преподаватель.',
        })
      : null,
    s.note ? el('p', { className: 'muted', style: 'margin:6px 0 0;font-size:13px', text: s.note }) : null,
  ])
}

export function renderTeachersTab() {
  const mode = state.teacherMode === 'room' ? 'room' : 'teacher'
  const panel = el('div', { className: 'panel' })

  const switchRow = el('div', { className: 'study-tabs' }, [
    el('button', {
      type: 'button',
      className: `study-tab${mode === 'teacher' ? ' is-on' : ''}`,
      'aria-pressed': String(mode === 'teacher'),
      text: 'Преподаватель',
      onClick: () => {
        if (mode === 'teacher') return
        state.teacherMode = 'teacher'
        render({ force: true })
      },
    }),
    el('button', {
      type: 'button',
      className: `study-tab${mode === 'room' ? ' is-on' : ''}`,
      'aria-pressed': String(mode === 'room'),
      text: 'Аудитория',
      onClick: () => {
        if (mode === 'room') return
        state.teacherMode = 'room'
        render({ force: true })
      },
    }),
  ])
  panel.append(el('div', { className: 'study-head teacher-mode' }, [switchRow]))

  panel.append(mode === 'room' ? renderRoomSearch() : renderTeacherSearch())
  return panel
}

function dateShortcuts(input, paintResults) {
  const quick = (label, offset) => el('button', {
    type: 'button',
    className: 'chip' + (offset ? ' mobile-only' : ''),
    text: label,
    onClick: () => {
      input.value = calendarDateForWeekday(weekdayNumFromIso(todayISO()) + offset)
      paintResults()
    },
  })
  return el('div', { className: 'due-quick' }, [quick('Сегодня', 0), quick('Завтра', 1)])
}

/** Кто в какой аудитории: поиск по номеру кабинета. */
export function renderRoomSearch() {
  if (!state.roomDate) state.roomDate = todayISO()
  const wrap = el('div', {})
  const results = el('div', { className: 'teacher-results' })

  const input = el('input', {
    type: 'search',
    id: 'room-query-input',
    value: state.roomQuery || '',
    placeholder: 'Например, 210',
    autocomplete: 'off',
    enterKeyHint: 'search',
  })
  const dateInput = el('input', {
    type: 'date',
    id: 'room-date-input',
    value: state.roomDate,
  })
  const dateLabel = el('label', { for: dateInput.id, text: teacherDateLabel(state.roomDate) })

  const syncState = () => {
    state.roomQuery = input.value
    state.roomDate = dateInput.value || todayISO()
  }

  const paintResults = () => {
    syncState()
    dateLabel.textContent = teacherDateLabel(state.roomDate)
    results.replaceChildren(...buildRoomResultsNodes(input, dateInput, paintResults))
  }

  input.addEventListener('input', () => paintResults())
  dateInput.addEventListener('change', () => paintResults())
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      commitSearch('room', input)
      paintResults()
    }
  })

  wrap.append(
    el('div', { className: 'card teacher-search' }, [
      el('p', {
        className: 'muted',
        text: 'По номеру кабинета можно узнать, кто там занимается в выбранный день.',
      }),
      el('div', { className: 'field' }, [el('label', { text: 'Аудитория', for: input.id }), input]),
      el('div', { className: 'field' }, [dateLabel, dateInput]),
      dateShortcuts(dateInput, paintResults),
    ]),
    results,
  )
  paintResults()
  return wrap
}

export function buildRoomResultsNodes(input, dateInput, paintResults) {
  const q = (state.roomQuery || '').trim()
  const dateStr = state.roomDate || todayISO()
  const nodes = []

  if (q.length < 1) {
    nodes.push(...recentSearchNodes('room', input, paintResults))
    nodes.push(
      el('p', {
        className: 'muted',
        text: 'Введите номер кабинета — например, 210 или спортзал.',
      }),
    )
    const rooms = listScheduleRooms()
    if (rooms.length) {
      // быстрые чипы популярных кабинетов
      nodes.push(
        el(
          'div',
          { className: 'teacher-suggest' },
          rooms.slice(0, 10).map((room) =>
            el('button', {
              type: 'button',
              className: 'chip',
              text: room,
              onClick: () => {
                state.roomQuery = room
                rememberSearch('room', room)
                input.value = room
                paintResults()
              },
            }),
          ),
        ),
      )
    }
    return nodes
  }

  const suggestions = suggestRooms(q, 10)
  if (suggestions.length) {
    nodes.push(
      el(
        'div',
        { className: 'teacher-suggest' },
        suggestions.map((room) =>
          el('button', {
            type: 'button',
            className: `chip${normalizeSuggestKey(room) === normalizeSuggestKey(q) ? ' chip-active' : ''}`,
            text: room,
            onClick: () => {
              state.roomQuery = room
              rememberSearch('room', room)
              input.value = room
              paintResults()
            },
          }),
        ),
      ),
    )
  }

  const { dayNum, slots } = findRoomSlots(q, dateStr)
  const active = slots.filter((s) => !s.cancelled)

  if (dayNum === 7 && !slots.length) {
    nodes.push(el('div', { className: 'empty', text: 'В воскресенье пар в расписании нет.' }))
    return nodes
  }
  if (!slots.length) {
    nodes.push(
      el('div', {
        className: 'empty',
        text: `Аудитория «${q}» на ${formatDateRu(dateStr)} (${DAY_NAMES[dayNum] || 'день'}) в расписании не занята.`,
      }),
    )
    return nodes
  }

  nodes.push(
    el('p', {
      className: 'muted',
      text: `${DAY_NAMES[dayNum] || ''} · ${formatDateRu(dateStr)} · пар в этом кабинете: ${active.length}`,
    }),
  )

  // группируем по номеру кабинета — при частичном совпадении их может быть несколько
  const byRoom = new Map()
  for (const s of slots) {
    if (!byRoom.has(s.room)) byRoom.set(s.room, [])
    byRoom.get(s.room).push(s)
  }
  for (const [room, list] of byRoom) {
    nodes.push(el('h3', { style: 'margin:14px 0 6px;font-size:15px', text: `Аудитория ${room}` }))
    for (const { slot, status } of chronologicalWithCurrent(list, dateStr)) nodes.push(renderRoomSlotCard(slot, status))
  }
  return nodes
}

export function renderRoomSlotCard(s, status = '') {
  const meta = []
  if (status) meta.push(el('span', { className: 'badge', text: status }))
  if (s.cancelled) meta.push(el('span', { className: 'badge warn', text: 'пары не будет' }))
  else if (s.overrideType === 'room_only') meta.push(el('span', { className: 'badge warn', text: 'кабинет заменён' }))
  else if (s.subjectChanged) meta.push(el('span', { className: 'badge warn', text: 'замена предмета' }))
  if (s.session) meta.push(el('span', { className: 'badge muted', text: 'сессия' }))
  if (s.kind) meta.push(el('span', { className: 'badge muted', text: s.kind }))
  return el('div', { className: `card teacher-slot${s.cancelled ? ' cancelled' : ''}` }, [
    el('div', { className: 'teacher-slot-top' }, [
      el('strong', { text: `${s.start}–${s.end}` }),
      el('span', { className: 'muted', text: s.groupName || 'группа' }),
    ]),
    el('div', { text: subjectLabel(s.subject) }),
    el('div', {
      className: 'muted',
      text: [s.teacher ? s.teacher : '', s.remote ? 'дистанционно' : ''].filter(Boolean).join(' · '),
    }),
    meta.length ? el('div', { className: 'lesson-meta', style: 'margin-top:6px' }, meta) : null,
    s.note ? el('p', { className: 'muted', style: 'margin:6px 0 0;font-size:13px', text: s.note }) : null,
  ])
}

export function renderTeacherSearch() {
  if (!state.teacherDate) state.teacherDate = todayISO()
  const panel = el('div', {})
  const results = el('div', { className: 'teacher-results' })

  const input = el('input', {
    type: 'search',
    id: 'teacher-query-input',
    value: state.teacherQuery || '',
    placeholder: 'Фамилия, имя или отчество…',
    autocomplete: 'off',
    enterKeyHint: 'search',
  })
  const dateInput = el('input', {
    type: 'date',
    id: 'teacher-date-input',
    value: state.teacherDate,
  })
  const dateLabel = el('label', { for: dateInput.id, text: teacherDateLabel(state.teacherDate) })

  const syncState = () => {
    state.teacherQuery = input.value
    state.teacherDate = dateInput.value || todayISO()
  }

  const paintResults = () => {
    syncState()
    dateLabel.textContent = teacherDateLabel(state.teacherDate)
    results.replaceChildren(...buildTeacherResultsNodes(input, dateInput, paintResults))
  }

  // Не вызываем полный render() на ввод — иначе на телефоне клавиатура прячется.
  input.addEventListener('input', () => paintResults())
  dateInput.addEventListener('change', () => paintResults())
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      commitSearch('teacher', input)
      paintResults()
    }
  })

  panel.append(
    el('div', { className: 'card teacher-search' }, [
      el('p', {
        className: 'muted',
        text: 'Поиск по расписанию всех групп с учётом замен. Фактическое присутствие может отличаться.',
      }),
      el('div', { className: 'field' }, [el('label', { text: 'Преподаватель', for: input.id }), input]),
      el('div', { className: 'field' }, [dateLabel, dateInput]),
      dateShortcuts(dateInput, paintResults),
    ]),
    results,
  )
  paintResults()
  return panel
}

export function buildTeacherResultsNodes(input, dateInput, paintResults) {
  const q = (state.teacherQuery || '').trim()
  const dateStr = state.teacherDate || todayISO()
  const nodes = []

  if (q.length < 2) {
    nodes.push(...recentSearchNodes('teacher', input, paintResults))
    nodes.push(
      el('p', {
        className: 'muted',
        text: 'Введите от 2 букв — например, фамилию, имя или отчество.',
      }),
    )
    return nodes
  }

  const suggestions = suggestTeachers(q, 10)
  if (suggestions.length) {
    nodes.push(
      el(
        'div',
        { className: 'teacher-suggest' },
        suggestions.map((name) =>
          el('button', {
            type: 'button',
            className: `chip${normalizeSuggestKey(name) === normalizeSuggestKey(q) ? ' chip-active' : ''}`,
            text: name,
            onClick: () => {
              state.teacherQuery = name
              rememberSearch('teacher', name)
              input.value = name
              paintResults()
            },
          }),
        ),
      ),
    )
  }

  const { dayNum, slots } = findTeacherSlots(q, dateStr)
  const active = slots.filter((s) => !s.cancelled)
  const cancelled = slots.filter((s) => s.cancelled)

  if (dayNum === 7 && !slots.length) {
    nodes.push(el('div', { className: 'empty', text: 'В воскресенье пар в расписании нет.' }))
  } else if (slots.length) {
    nodes.push(
      el('p', {
        className: 'muted',
        text: `${DAY_NAMES[dayNum] || ''} · ${formatDateRu(dateStr)} · пар: ${active.length}${
          cancelled.length ? ` · отменено: ${cancelled.length}` : ''
        }`,
      }),
    )
    for (const { slot, status } of chronologicalWithCurrent(slots, dateStr)) nodes.push(renderTeacherSlotCard(slot, status))
  } else {
    const nextDays = findTeacherUpcoming(q, dateStr, 14)
    nodes.push(
      el('div', {
        className: 'empty',
        text: `На ${formatDateRu(dateStr)} (${DAY_NAMES[dayNum] || 'день'}) пар с таким ФИО нет.`,
      }),
    )
    if (nextDays.length) {
      nodes.push(
        el('p', {
          className: 'muted',
          text: 'Ближайшие пары этого преподавателя:',
        }),
      )
      for (const day of nextDays.slice(0, 4)) {
        nodes.push(
          el('button', {
            type: 'button',
            className: 'chip',
            style: 'margin:0 8px 8px 0',
            text: `${DAY_NAMES[day.dayNum] || ''} ${formatDateRu(day.date)} · ${day.slots.filter((x) => !x.cancelled).length} пар`,
            onClick: () => {
              state.teacherDate = day.date
              dateInput.value = day.date
              paintResults()
            },
          }),
        )
      }
      for (const s of nextDays[0].slots) nodes.push(renderTeacherSlotCard(s))
    } else if (!suggestions.length) {
      nodes.push(
        el('div', {
          className: 'empty',
          text: 'Такого преподавателя в расписании не найдено. Проверьте написание.',
        }),
      )
    }
  }

  return nodes
}

export function resolveFreeRoomsSlotKey(dateStr, preferred) {
  const slots = listDayPairSlots(dateStr)
  if (!slots.length) return ''
  if (preferred && slots.some((s) => s.key === preferred)) return preferred
  if (dateStr === todayISO()) {
    const now = nowMinutesOfDay()
    const current = slots.find((s) => {
      const a = hhmmToMinutes(s.start)
      const b = hhmmToMinutes(s.end)
      return a != null && b != null && now >= a && now < b
    })
    if (current) return current.key
    const next = slots.find((s) => {
      const a = hhmmToMinutes(s.start)
      return a != null && now < a
    })
    if (next) return next.key
  }
  return slots[0].key
}
