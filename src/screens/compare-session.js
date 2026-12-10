// Экран «Сравнить сессию»: две группы, все даты сессии, видно где вы
// пересекаетесь и когда у одной сессия уже кончилась, а у другой ещё нет.
//
// Данные берём из уже загруженного store (sessionLessonsForGroup), поэтому
// экран работает офлайн и сам обновляется после импорта — перерисовывать
// вручную ничего не нужно.
//
// Отличие от «Сравнить с группой»: там недельный шаблон и перемены, здесь —
// только даты сессии и конкретные экзамены. Это разные вопросы, поэтому
// это отдельный экран, а не режим внутри старого.

import { COMPARE_SESSION_GROUP_KEY, state } from '../lib/app-state.js'
import { el } from '../lib/security.js'
import { searchGroups } from '../lib/group-match.js'
import { hapticTap } from '../lib/ui-feedback.js'
import {
  canCompareSession,
  getGroup,
  getSession,
  listGroups,
  sessionLessonsForGroup,
} from '../lib/store.js'
import { hub } from '../app/hub.js'

// Эти функции живут в main.js — зовём их через мост, а не импортом (иначе цикл).
const render = (...args) => hub.render(...args)

/** «16.12» — короткая дата для колонки. */
function shortDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  return m ? `${m[3]}.${m[2]}` : String(iso || '')
}

/** День недели по ISO — «ср», «чт». Считаем без Date, чтобы не зависеть от TZ. */
const DOW_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб']
function dowOf(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  if (!m) return ''
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0)
  return DOW_SHORT[d.getDay()] || ''
}

/** Подпись типа пары: «Экзамен», «Зачёт», «Контрольная». */
function kindLabel(kind) {
  const low = String(kind || '').trim().toLowerCase()
  if (!low) return ''
  if (/экзамен/.test(low)) return 'Экзамен'
  if (/зач[её]т/.test(low)) return 'Зачёт'
  if (/контрольн/.test(low)) return 'Контрольная'
  if (/курсов/.test(low)) return 'Курсовая'
  if (/практик/.test(low)) return 'Практика'
  return String(kind).trim()
}

function kindTone(kind) {
  const low = String(kind || '').trim().toLowerCase()
  if (/экзамен/.test(low)) return 'is-exam'
  if (/зач[её]т/.test(low)) return 'is-credit'
  if (/контрольн|курсов/.test(low)) return 'is-work'
  return ''
}

/**
 * Собирает общую картину по двум группам.
 *
 * Для каждой даты, которая есть хотя бы у одной группы:
 *   mine/other — список пар;
 *   sameTime   — совпало время (общая пара по времени);
 *   sameRoom   — один кабинет в разное время (можно пересечься до/после).
 * И отдельно — «экзамены»: только пары с типом экзамен/зачёт.
 */
export function buildSessionCompare(mineRows, otherRows) {
  const mineByDate = new Map()
  const otherByDate = new Map()
  for (const r of mineRows || []) {
    if (!mineByDate.has(r.date)) mineByDate.set(r.date, [])
    mineByDate.get(r.date).push(r)
  }
  for (const r of otherRows || []) {
    if (!otherByDate.has(r.date)) otherByDate.set(r.date, [])
    otherByDate.get(r.date).push(r)
  }

  const dates = [...new Set([...mineByDate.keys(), ...otherByDate.keys()])].sort()
  const days = dates.map((date) => {
    const mine = (mineByDate.get(date) || []).slice().sort((a, b) => a.start.localeCompare(b.start))
    const other = (otherByDate.get(date) || []).slice().sort((a, b) => a.start.localeCompare(b.start))

    const sameTime = []
    const sameRoom = []
    for (const a of mine) {
      for (const b of other) {
        if (a.start === b.start) {
          sameTime.push({ mine: a, other: b })
          continue
        }
        const ra = String(a.room || '').trim().toLowerCase()
        const rb = String(b.room || '').trim().toLowerCase()
        if (ra && ra === rb) sameRoom.push({ mine: a, other: b })
      }
    }

    return { date, mine, other, sameTime, sameRoom }
  })

  const onlyMine = days.filter((d) => d.mine.length && !d.other.length).map((d) => d.date)
  const onlyOther = days.filter((d) => d.other.length && !d.mine.length).map((d) => d.date)
  const both = days.filter((d) => d.mine.length && d.other.length).map((d) => d.date)

  // Экзамены — то, где реально надо быть. Зачёт тоже считаем «надо быть».
  const isExam = (r) => /экзамен|зач[её]т/i.test(String(r.kind || ''))
  const exams = days
    .map((d) => ({
      date: d.date,
      mine: d.mine.filter(isExam),
      other: d.other.filter(isExam),
    }))
    .filter((d) => d.mine.length || d.other.length)

  return { days, onlyMine, onlyOther, both, exams }
}

/** Пикер второй группы (тот же приём, что в compare.js, но со своим ключом). */
function renderPicker(onPick) {
  const all = listGroups().filter((g) => g.id !== state.groupId)
  const input = el('input', {
    type: 'search',
    placeholder: 'Поиск группы…',
    autocomplete: 'off',
    enterKeyHint: 'search',
    'aria-label': 'Поиск второй группы',
  })
  const list = el('div', { className: 'group-list cmp-group-list' })

  const paint = () => {
    const query = input.value.trim()
    let rows = all
    if (query) {
      const hits = searchGroups(all, query)
      const strong = hits.filter(
        (h) => h.why === 'exact' || h.why === 'prefix' || h.why === 'inside',
      )
      rows = (strong.length ? strong : hits).map((h) => h.group)
    }
    list.replaceChildren(
      ...(rows.length
        ? rows.map((g) =>
            el(
              'button',
              {
                type: 'button',
                className: 'group-pick-btn',
                onClick: (e) => onPick(g, e.currentTarget),
              },
              [
                el('strong', { text: g.name }),
                el('span', { text: `${sessionLessonsForGroup(g.id).length} пар в сессии` }),
              ],
            ),
          )
        : [el('p', { className: 'muted cmp-empty-hint', text: 'Ничего не нашлось.' })]),
    )
  }
  input.addEventListener('input', paint)
  paint()
  return el('div', { className: 'cmp-picker' }, [el('div', { className: 'search' }, [input]), list])
}

function pickGroup(group, btn) {
  hapticTap()
  if (btn) {
    btn.classList.add('is-picked')
    btn.setAttribute('aria-pressed', 'true')
  }
  state.compareSessionGroupId = group.id
  try {
    localStorage.setItem(COMPARE_SESSION_GROUP_KEY, group.id)
  } catch {
    /* ignore */
  }
  window.setTimeout(() => render({ force: true }), 140)
}

/** Строка одной пары: время, предмет, кабинет, тип. */
function lessonLine(row) {
  const kind = kindLabel(row.kind)
  return el('div', { className: 'sescmp-line' }, [
    el('span', { className: 'sescmp-time', text: row.start || '' }),
    el('span', { className: 'sescmp-subject', text: row.subject || 'Без предмета' }),
    kind ? el('span', { className: `sess-kind sescmp-kind ${kindTone(row.kind)}`, text: kind }) : null,
    row.room ? el('span', { className: 'sescmp-room', text: row.room }) : null,
  ])
}

export function renderCompareSession() {
  const panel = el('div', { className: 'panel sescmp-screen' }, [
    el('button', {
      type: 'button',
      className: 'btn secondary',
      text: '← Профиль',
      onClick: () => {
        state.moreScreen = ''
        render({ force: true })
      },
    }),
  ])

  const session = getSession()
  if (!canCompareSession(session)) {
    panel.append(
      el('div', { className: 'card cmp-empty' }, [
        el('h3', { text: 'Сравнение сессий не подключено' }),
        el('p', {
          className: 'muted',
          style: 'margin:0',
          text: session
            ? 'Эта функция выдаётся по коду. Попроси администратора включить её для тебя.'
            : 'Сначала войди по своему коду.',
        }),
      ]),
    )
    return panel
  }

  const mine = getGroup(state.groupId)
  if (!mine) {
    panel.append(
      el('p', { className: 'muted', text: 'Сначала выбери свою группу.' }),
    )
    return panel
  }

  const mineRows = sessionLessonsForGroup(mine.id)
  const other = state.compareSessionGroupId ? getGroup(state.compareSessionGroupId) : null

  panel.append(
    el('div', { className: 'card' }, [
      el('h3', { text: 'Сравнить сессию' }),
      el('p', {
        className: 'muted',
        style: 'margin:0 0 12px',
        text: 'Все даты сессии двух групп: где вы в один день, где совпадают пары и кабинеты, и когда у одной сессия уже кончилась, а у другой ещё нет.',
      }),
      el('div', { className: 'sescmp-pair' }, [
        el('span', { className: 'sescmp-pill', text: mine.name }),
        el('span', { className: 'sescmp-arrow', text: '↔' }),
        el('span', {
          className: other ? 'sescmp-pill' : 'sescmp-pill is-empty',
          text: other ? other.name : 'выбери группу',
        }),
      ]),
    ]),
  )

  if (!mineRows.length) {
    panel.append(
      el('div', { className: 'card' }, [
        el('p', {
          className: 'muted',
          style: 'margin:0',
          text: 'У твоей группы ещё нет расписания сессии — сравнивать нечего.',
        }),
      ]),
    )
    return panel
  }

  if (!other) {
    panel.append(
      el('div', { className: 'card' }, [
        el('p', {
          className: 'muted',
          style: 'margin:0 0 10px',
          text: 'С кем сравниваем? Выбор запомнится.',
        }),
        renderPicker(pickGroup),
      ]),
    )
    return panel
  }

  const otherRows = sessionLessonsForGroup(other.id)
  if (!otherRows.length) {
    panel.append(
      el('div', { className: 'card' }, [
        el('p', {
          className: 'muted',
          style: 'margin:0 0 10px',
          text: `У группы ${other.name} нет расписания сессии — сравнивать не с чем.`,
        }),
        el('button', {
          type: 'button',
          className: 'btn secondary',
          text: 'Выбрать другую группу',
          onClick: () => {
            state.compareSessionGroupId = ''
            try {
              localStorage.removeItem(COMPARE_SESSION_GROUP_KEY)
            } catch {
              /* ignore */
            }
            render({ force: true })
          },
        }),
      ]),
    )
    return panel
  }

  const cmp = buildSessionCompare(mineRows, otherRows)

  // ── Сводка
  panel.append(
    el('div', { className: 'card sescmp-summary' }, [
      el('div', { className: 'sescmp-stat' }, [
        el('strong', { text: String(cmp.both.length) }),
        el('span', { text: 'общих дней' }),
      ]),
      el('div', { className: 'sescmp-stat' }, [
        el('strong', { text: String(cmp.onlyMine.length) }),
        el('span', {
          text: cmp.onlyMine.length === 1 ? 'день только у вас' : 'дней только у вас',
        }),
      ]),
      el('div', { className: 'sescmp-stat' }, [
        el('strong', { text: String(cmp.onlyOther.length) }),
        el('span', {
          text: cmp.onlyOther.length === 1 ? 'день только у них' : 'дней только у них',
        }),
      ]),
      el('div', { className: 'sescmp-stat' }, [
        el('strong', {
          text: String(cmp.days.filter((d) => d.sameTime.length).length),
        }),
        el('span', {
          text:
            cmp.days.filter((d) => d.sameTime.length).length === 1
              ? 'день с общей парой'
              : 'дней с общей парой',
        }),
      ]),
    ]),
  )

  // ── Экзамены: то, где надо быть
  if (cmp.exams.length) {
    const examBox = el('div', { className: 'card sescmp-exams' }, [
      el('h3', { text: 'Экзамены и зачёты' }),
      el('p', {
        className: 'muted',
        style: 'margin:0 0 10px;font-size:12.5px',
        text: 'Только то, где нужно присутствовать. Без контрольных и практик.',
      }),
    ])
    for (const d of cmp.exams) {
      examBox.append(
        el('div', { className: 'sescmp-exam-day' }, [
          el('div', { className: 'sescmp-date' }, [
            el('strong', { text: shortDate(d.date) }),
            el('span', { text: dowOf(d.date) }),
          ]),
          el('div', { className: 'sescmp-exam-cols' }, [
            el('div', { className: 'sescmp-col' }, [
              el('span', { className: 'sescmp-col-head', text: mine.name }),
              ...(d.mine.length
                ? d.mine.map((r) => lessonLine(r))
                : [el('span', { className: 'sescmp-none', text: '—' })]),
            ]),
            el('div', { className: 'sescmp-col' }, [
              el('span', { className: 'sescmp-col-head', text: other.name }),
              ...(d.other.length
                ? d.other.map((r) => lessonLine(r))
                : [el('span', { className: 'sescmp-none', text: '—' })]),
            ]),
          ]),
        ]),
      )
    }
    panel.append(examBox)
  }

  // ── Все дни
  const daysBox = el('div', { className: 'card sescmp-days' }, [
    el('h3', { text: 'Все дни сессии' }),
  ])
  for (const d of cmp.days) {
    const same = d.sameTime.length
    const room = d.sameRoom.length
    const tag =
      same > 0
        ? el('span', { className: 'sescmp-tag is-same', text: 'общая пара' })
        : room > 0
          ? el('span', { className: 'sescmp-tag is-room', text: 'тот же кабинет' })
          : !d.mine.length
            ? el('span', { className: 'sescmp-tag is-none', text: 'у вас пусто' })
            : !d.other.length
              ? el('span', { className: 'sescmp-tag is-none', text: 'у них пусто' })
              : el('span', { className: 'sescmp-tag', text: 'оба дня заняты' })

    const dayEl = el('div', { className: `sescmp-day${same ? ' is-same' : ''}` }, [
      el('div', { className: 'sescmp-date' }, [
        el('strong', { text: shortDate(d.date) }),
        el('span', { text: dowOf(d.date) }),
      ]),
      el('div', { className: 'sescmp-day-body' }, [
        el('div', { className: 'sescmp-day-head' }, [tag]),
        el('div', { className: 'sescmp-exam-cols' }, [
          el('div', { className: 'sescmp-col' }, [
            ...(d.mine.length
              ? d.mine.map((r) => lessonLine(r))
              : [el('span', { className: 'sescmp-none', text: 'нет пар' })]),
          ]),
          el('div', { className: 'sescmp-col' }, [
            ...(d.other.length
              ? d.other.map((r) => lessonLine(r))
              : [el('span', { className: 'sescmp-none', text: 'нет пар' })]),
          ]),
        ]),
      ]),
    ])
    daysBox.append(dayEl)
  }
  panel.append(daysBox)

  panel.append(
    el('button', {
      type: 'button',
      className: 'btn secondary',
      style: 'margin-top:12px;width:100%',
      text: 'Выбрать другую группу',
      onClick: () => {
        state.compareSessionGroupId = ''
        try {
          localStorage.removeItem(COMPARE_SESSION_GROUP_KEY)
        } catch {
          /* ignore */
        }
        render({ force: true })
      },
    }),
  )

  return panel
}
