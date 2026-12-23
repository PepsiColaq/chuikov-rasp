import { icon } from './lib/mobile-ui.js'
import { el } from './lib/security.js'
import {
  addGrade as addGradeRpc,
  addStudent,
  attendanceShort,
  buildJournalReport,
  canGradeGroup,
  deleteGrade as deleteGradeRpc,
  deleteStudent,
  GRADE_KINDS,
  listArchivedStudents,
  listJournalMarks,
  listLessonGrades,
  listMyMarks,
  listStudents,
  newStudentCode,
  restoreStudent,
  setOwnStudentCode,
  setStudentCode,
  setStudentRole,
  upsertMark,
} from './lib/journal.js'
import { DAY_SHORT } from './data/seed.js'
import {
  addStarostaCode,
  getSession,
  listStarostaCodes,
  revokeStarostaCode,
} from './lib/store.js'
import {
  ensureGrades,
  groupGradesByStudent,
  gradesKey,
  isSameTapPending,
  markTapFinished,
  markTapStarted,
} from './lib/grade-cache.js'

let journalError = ''

// Оценки: отдельный текст ошибки загрузки (раньше сбой молча превращался
// в пустой список, и уже выставленные оценки «исчезали» с экрана)
// плюс кеш — чтобы при сбое показать то, что уже было видно.
let gradesLoadError = ''
const gradesCache = new Map()

// Защита от двойного тапа: пока оценка не подтверждена сервером,
// повторный такой же тап игнорируется. Раньше человек жал «5» несколько раз,
// потому что на экране ничего не менялось — и в базу летели дубли.
const gradeTapGuard = new Map()

const ATTS = [
  ['present', '+'],
  ['absent', 'н'],
  ['sick', 'б'],
  ['duty', 'нар'],
  ['event', 'мп'],
  ['excused', 'отп'],
]

function markKey(studentId, start, end) {
  return `${studentId}|${start}|${end}`
}

function gradeClass(value, attendance) {
  if (attendance === 'absent' || attendance === 'sick') return 'grade-bad'
  if (value == null) return ''
  if (value === 5) return 'grade-5'
  if (value === 4) return 'grade-4'
  if (value === 3) return 'grade-3'
  return 'grade-bad'
}

/** «Сидорова Анна» → «Сидорова А.» — в подписи расхода места мало. */
export function shortAuthor(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return ''
  if (parts.length === 1) return parts[0]
  return `${parts[0]} ${parts[1].charAt(0)}.`
}

/** Время отметки «08:41» (локальное). Пусто, если дата битая. */
function clockOf(iso) {
  const t = Date.parse(String(iso || ''))
  if (!Number.isFinite(t)) return ''
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * Подпись под заголовком расхода: полный он или частичный, кто отмечал и когда.
 *
 * @param {Array<{attendance?:string, author?:string, updatedAt?:string}>} marks
 * @param {number} total — сколько человек в списке
 * @returns {string} '' — ещё ничего не отмечено
 */
export function reportStampLine(marks, total) {
  const list = (marks || []).filter(Boolean)
  const marked = list.filter((m) => m.attendance).length
  if (!marked) return ''
  const last = list
    .filter((m) => m.attendance && m.updatedAt)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0]
  const who = shortAuthor(last?.author)
  const at = clockOf(last?.updatedAt)
  const head =
    marked >= Number(total || list.length)
      ? 'Расход составлен'
      : `Расход составлен частично · ${marked} из ${total || list.length}`
  return [head, who, at].filter(Boolean).join(' · ')
}

export function renderGradesTab(ctx) {
  const session = getSession()
  const wrap = el('div', { className: 'panel grades-panel' })
  if (!session) {
    wrap.append(
      el('div', { className: 'card grades-signin' }, [
        icon('book', 36),
        el('h3', { text: 'Оценки' }),
        el('p', {
          className: 'muted',
          text: 'Войди по личному коду, чтобы увидеть оценки и посещаемость. Старостам и преподавателям доступен журнал группы.',
        }),
        el('button', {
          className: 'btn mobile-only', type: 'button', text: 'Войти по коду',
          onClick: () => {
            ctx.state.tab = 'more'
            ctx.state.moreScreen = ''
            ctx.state.highlightLogin = true
            ctx.render({ force: true })
          },
        }),
      ]),
    )
    return wrap
  }
  if (session.role === 'student') {
    wrap.append(renderStudentDiary(ctx, session))
    return wrap
  }
  if (canGradeGroup(session, ctx.state.groupId)) {
    wrap.append(renderEditorGradesHome(ctx))
    return wrap
  }
  wrap.append(
    el('div', { className: 'card' }, [
      el('h3', { text: 'Оценки' }),
      el('p', { className: 'muted', text: 'Этот код не ставит оценки в выбранной группе.' }),
    ]),
  )
  return wrap
}

function renderEditorGradesHome(ctx) {
  const group = ctx.getGroup(ctx.state.groupId)
  if (!group) {
    return el('div', { className: 'card' }, [
      el('h3', { text: 'Журнал' }),
      el('p', { className: 'muted', text: 'Сначала выбери группу.' }),
    ])
  }
  const date = ctx.dateForWeekday(ctx.state.day)
  // В день сессии lessonsOn вернёт экзамены/зачёты, иначе — семестровый шаблон.
  const lessons = ctx.lessonsOn
    ? ctx.lessonsOn(group.id, date)
    : ctx.getLessons(group.id).filter((l) => Number(l.day) === Number(ctx.state.day))

  // Свой переключатель дней: раньше день менялся только на вкладке «Пары».
  const hasSat = ctx.getLessons(group.id, 6).length > 0
  const dayChips = el(
    'div',
    { className: 'due-quick journal-days' },
    (hasSat ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5]).map((d) =>
      el('button', {
        type: 'button',
        className: `chip${Number(ctx.state.day) === d ? ' chip-active' : ''}`,
        text: DAY_SHORT[d],
        onClick: () => {
          if (Number(ctx.state.day) === d) return
          ctx.setDay(d)
        },
      }),
    ),
  )

  const box = el('div', { className: 'card journal-day' }, [
    el('div', { className: 'journal-day-top' }, [
      el('h3', { text: group.name }),
      el('span', { className: 'muted', text: ctx.formatDateRu(date) }),
    ]),
    dayChips,
  ])
  if (!lessons.length) {
    box.append(
      el('p', {
        className: 'muted',
        text: 'В этот день пар нет — выбери другой день выше.',
      }),
    )
    return box
  }
  lessons.forEach((lesson, idx) => {
    box.append(
      el(
        'button',
        {
          type: 'button',
          className: 'journal-pick',
          onClick: () => {
            ctx.state.journal = {
              groupId: group.id,
              date,
              lessonId: lesson.id,
              start: lesson.start,
              end: lesson.end,
              subject: lesson.subject,
            }
            ctx.render()
          },
        },
        [
          el('span', { className: 'journal-pick-n', text: String(idx + 1) }),
          el('span', { className: 'journal-pick-main' }, [
            el('strong', { text: lesson.subject }),
            el('span', { className: 'muted', text: `${lesson.start}–${lesson.end}` }),
          ]),
          el('span', { className: 'journal-pick-go', text: '›' }),
        ],
      ),
    )
  })
  return box
}

function renderOwnCodeForm(ctx) {
  const input = el('input', {
    maxlength: '64',
    placeholder: 'Новый код, от 8 символов',
    autocomplete: 'off',
  })
  const form = el('form', { className: 'journal-add' })
  form.append(input, el('button', { className: 'journal-link', type: 'submit', text: 'Сменить свой код' }))
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    try {
      await setOwnStudentCode(input.value)
      ctx.flash('Код обновлён. В следующий раз входи им.')
      input.value = ''
    } catch (err) {
      ctx.flash(err.message, true)
    }
  })
  return el('div', { className: 'card' }, [
    el('h3', { text: 'Сменить код' }),
    form,
  ])
}

function renderStudentDiary(ctx, session) {
  const mode = ctx.state.gradesMode === 'final' ? 'final' : 'current'
  const wrap = el('div', { className: 'diary' })
  const switcher = el('div', { className: 'diary-switch' }, [
    el('button', {
      type: 'button',
      className: `chip${mode === 'current' ? ' chip-active' : ''}`,
      text: 'Текущие оценки',
      onClick: () => {
        ctx.state.gradesMode = 'current'
        ctx.render()
      },
    }),
    el('button', {
      type: 'button',
      className: `chip${mode === 'final' ? ' chip-active' : ''}`,
      text: 'Итоговые',
      onClick: () => {
        ctx.state.gradesMode = 'final'
        ctx.render()
      },
    }),
  ])
  wrap.append(switcher)

  const body = el('div', { text: 'Загружаем…' })
  wrap.append(body)
  // Один запрос на оба режима: «Итоговые» считаются из тех же строк.
  listMyMarks()
    .then((rows) => {
      if (mode === 'final') paintFinal(body, rows)
      else paintDiary(ctx, body, rows)
    })
    .catch((err) => {
      body.replaceChildren(
        el('p', { className: 'muted', text: err.message || 'Не удалось загрузить оценки' }),
      )
    })
  return wrap
}

/** Средний балл → предполагаемая итоговая. 4.5 и выше — 5, 3.5 — 4 и т.д. */
function projectedGrade(avg) {
  if (!Number.isFinite(avg)) return null
  if (avg >= 4.5) return 5
  if (avg >= 3.5) return 4
  if (avg >= 2.5) return 3
  return 2
}

/**
 * «Итоговые»: сводка по предметам — средний балл, сколько оценок, прогноз и пропуски.
 * Никаких новых запросов и таблиц: всё считается из тех же строк, что и текущие.
 */
function paintFinal(body, rows) {
  const list = Array.isArray(rows) ? rows : []
  if (!list.length) {
    body.replaceChildren(
      el('div', { className: 'empty', text: 'Пока нет оценок — итоговым неоткуда взяться.' }),
    )
    return
  }

  const bySubject = new Map()
  for (const row of list) {
    const key = String(row.subject || 'Предмет').trim() || 'Предмет'
    if (!bySubject.has(key)) {
      bySubject.set(key, { grades: [], absent: 0, total: 0 })
    }
    const acc = bySubject.get(key)
    acc.total += 1
    const att = String(row.attendance || '')
    if (att === 'absent' || att === 'sick') acc.absent += 1
    const n = Number(row.grade)
    if (Number.isFinite(n) && n >= 2 && n <= 5) acc.grades.push(n)
  }

  const subjects = [...bySubject.entries()].map(([subject, acc]) => {
    const avg = acc.grades.length
      ? acc.grades.reduce((a, b) => a + b, 0) / acc.grades.length
      : NaN
    return { subject, avg, count: acc.grades.length, absent: acc.absent, total: acc.total }
  })
  // Сначала предметы с оценками (по убыванию среднего не сортируем — алфавит понятнее)
  subjects.sort((a, b) => {
    if (a.count && !b.count) return -1
    if (!a.count && b.count) return 1
    return a.subject.localeCompare(b.subject, 'ru')
  })

  const graded = subjects.filter((s) => Number.isFinite(s.avg))
  const overall = graded.length
    ? graded.reduce((sum, s) => sum + s.avg, 0) / graded.length
    : NaN
  const absentTotal = subjects.reduce((sum, s) => sum + s.absent, 0)

  const card = (s) => {
    const projected = projectedGrade(s.avg)
    // Шкала 2..5 → 0..100%: видно, сколько не хватает до следующей оценки.
    const pct = Number.isFinite(s.avg) ? Math.max(0, Math.min(100, ((s.avg - 2) / 3) * 100)) : 0
    const tone = projected ? ` is-${projected}` : ''
    return el('div', { className: `card final-row${tone}` }, [
      el('div', { className: 'final-head' }, [
        el('span', { className: 'final-subject', text: s.subject }),
        Number.isFinite(s.avg)
          ? el('span', { className: `final-badge is-${projected}`, text: `итог ${projected}` })
          : el('span', { className: 'final-badge is-empty', text: 'нет данных' }),
      ]),
      el('div', { className: 'final-bar' }, [
        el('span', { className: `final-bar-fill${tone}`, style: `width:${pct.toFixed(1)}%` }),
      ]),
      el('div', { className: 'final-foot' }, [
        el('span', { className: 'final-avg-wrap' }, [
          el('strong', { className: 'final-avg', text: Number.isFinite(s.avg) ? s.avg.toFixed(2) : '—' }),
          el('span', { className: 'final-avg-label muted', text: 'средний' }),
        ]),
        el('span', { className: 'final-chips' }, [
          el('span', {
            className: 'final-chip',
            text: s.count ? `${s.count} ${plural(s.count)}` : 'оценок нет',
          }),
          s.absent ? el('span', { className: 'final-chip is-bad', text: `пропусков ${s.absent}` }) : null,
        ]),
      ]),
    ])
  }

  body.replaceChildren(
    el('div', { className: 'card final-summary' }, [
      el('div', { className: 'final-summary-top' }, [
        el('div', {}, [
          el('span', { className: 'final-summary-label', text: 'Средний балл' }),
          el('strong', {
            className: 'final-summary-value',
            text: Number.isFinite(overall) ? overall.toFixed(2) : '—',
          }),
        ]),
        el('div', {}, [
          el('span', { className: 'final-summary-label', text: 'Предметов' }),
          el('strong', { className: 'final-summary-value', text: String(graded.length) }),
        ]),
        el('div', {}, [
          el('span', { className: 'final-summary-label', text: 'Пропусков' }),
          el('strong', {
            className: `final-summary-value${absentTotal ? ' is-bad' : ''}`,
            text: String(absentTotal),
          }),
        ]),
      ]),
      el('p', {
        className: 'final-note muted',
        text: 'Итог — это прогноз по среднему баллу, а не решение преподавателя. Округление: 4,5 и выше → 5.',
      }),
    ]),
    ...subjects.map(card),
  )
}

const SUBJECT_WORDS = ['оценка', 'оценки', 'оценок']

function plural(n, forms = SUBJECT_WORDS) {
  const abs = Math.abs(n) % 100
  const last = abs % 10
  if (abs > 10 && abs < 20) return forms[2]
  if (last === 1) return forms[0]
  if (last >= 2 && last <= 4) return forms[1]
  return forms[2]
}

/** Какая оценка по среднему — «5» зелёная, «3» жёлтая, ниже — красная. */
function avgTone(avg) {
  if (!Number.isFinite(avg)) return ''
  if (avg >= 4.5) return 'is-5'
  if (avg >= 3.5) return 'is-4'
  if (avg >= 2.5) return 'is-3'
  return 'is-2'
}

/**
 * «Текущие оценки»: список предметов, каждый раскрывается в свои оценки.
 * Раскрытый предмет показывает дату, тип работы и отметку — как в обычном журнале.
 */
function paintDiary(ctx, body, rows) {
  body.replaceChildren()
  if (!rows.length) {
    body.append(
      el('div', { className: 'card diary-empty' }, [
        el('h3', { text: 'Оценок пока нет' }),
        el('p', {
          className: 'muted',
          text: 'Как только преподаватель поставит первую отметку, она появится здесь по предметам.',
        }),
      ]),
    )
    return
  }

  const bySubject = new Map()
  for (const row of rows) {
    const key = String(row.subject || 'Предмет').trim() || 'Предмет'
    if (!bySubject.has(key)) bySubject.set(key, [])
    bySubject.get(key).push(row)
  }

  const nums = rows.map((r) => Number(r.grade)).filter((n) => n >= 2 && n <= 5)
  const avg = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : NaN
  const absences = rows.filter((r) => ['absent', 'sick'].includes(String(r.attendance || ''))).length

  body.append(
    el('div', { className: 'card diary-summary' }, [
      el('div', { className: 'diary-summary-cell' }, [
        el('span', { className: 'diary-summary-label', text: 'Средний балл' }),
        el('strong', {
          className: `diary-summary-value ${avgTone(avg)}`,
          text: Number.isFinite(avg) ? avg.toFixed(2) : '—',
        }),
      ]),
      el('div', { className: 'diary-summary-cell' }, [
        el('span', { className: 'diary-summary-label', text: 'Предметов' }),
        el('strong', { className: 'diary-summary-value', text: String(bySubject.size) }),
      ]),
      absences
        ? el('div', { className: 'diary-summary-cell' }, [
            el('span', { className: 'diary-summary-label', text: 'Пропусков' }),
            el('strong', { className: 'diary-summary-value is-2', text: String(absences) }),
          ])
        : null,
    ]),
  )

  const subjects = [...bySubject.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ru'))
  const opened = String(ctx.state.openSubject || '')

  for (const [subject, list] of subjects) {
    const ordered = [...list].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    const sNums = ordered.map((r) => Number(r.grade)).filter((n) => n >= 2 && n <= 5)
    const sAvg = sNums.length ? sNums.reduce((a, b) => a + b, 0) / sNums.length : NaN
    const isOpen = opened === subject

    const head = el('button', {
      type: 'button',
      className: isOpen ? 'subject-head is-open' : 'subject-head',
      onClick: () => {
        haptic()
        ctx.state.openSubject = isOpen ? '' : subject
        ctx.render()
      },
    }, [
      el('span', { className: 'subject-head-main' }, [
        el('span', { className: 'subject-name', text: subject }),
        el('span', { className: 'subject-meta' }, [
          el('span', { text: `${sNums.length} ${plural(sNums.length)}` }),
          ordered.length ? el('span', { className: 'subject-meta-sep', text: '·' }) : null,
          ordered.length
            ? el('span', { text: `${ordered.length} ${plural(ordered.length, ['запись', 'записи', 'записей'])}` })
            : null,
        ]),
      ]),
      el('span', { className: 'subject-head-side' }, [
        sNums.length
          ? el('span', { className: `subject-avg ${avgTone(sAvg)}`, text: sAvg.toFixed(2) })
          : el('span', { className: 'subject-avg is-empty', text: '—' }),
        el('span', { className: 'subject-chevron', text: isOpen ? '▴' : '▾' }),
      ]),
    ])

    const card = el('div', { className: isOpen ? 'card subject-card is-open' : 'card subject-card' }, [head])

    if (isOpen) {
      const grid = el('div', { className: 'subject-marks' })
      for (const row of ordered) {
        const att = String(row.attendance || '')
        const hasGrade = row.grade != null && att === 'present'
        // Без явки и без оценки — только комментарий, «плюс» не выдумываем.
        const label = hasGrade ? String(row.grade) : attendanceShort(att) || '·'
        const dateLabel = row.date ? ctx.formatDateRu(String(row.date).slice(0, 10)) : ''
        const kind = hasGrade
          ? String(row.kind || '').trim()
          : att === 'absent'
            ? 'пропуск'
            : att === 'sick'
              ? 'по болезни'
              : att === 'duty'
                ? 'наряд'
                : att === 'event'
                  ? 'мероприятие'
                  : att === 'excused'
                    ? 'освобождение'
                    : att === 'present'
                      ? 'был(а)'
                      : 'комментарий'
        grid.append(
          el('div', { className: 'subject-mark-row' }, [
            el('span', {
              className: `mark-badge ${gradeChipClass(hasGrade ? Number(row.grade) : null, att)}`,
              text: label,
            }),
            el('span', { className: 'subject-mark-main' }, [
              el('span', { className: 'subject-mark-kind', text: kind || (hasGrade ? 'работа' : '') }),
              el('span', { className: 'subject-mark-meta' }, [
                el('span', { text: dateLabel }),
                row.start ? el('span', { className: 'subject-meta-sep', text: '·' }) : null,
                row.start ? el('span', { text: row.start }) : null,
              ]),
            ]),
            row.comment
              ? el('span', { className: 'subject-mark-comment', text: row.comment, title: row.comment })
              : null,
          ]),
        )
      }
      card.append(grid)
      if (sNums.length) {
        card.append(
          el('p', {
            className: 'subject-foot muted',
            text: `Средний по предмету: ${sAvg.toFixed(2)} · итог ≈ ${projectedGrade(sAvg)}`,
          }),
        )
      }
    }
    body.append(card)
  }
}


function haptic() {
  try {
    navigator.vibrate?.(8)
  } catch {
    /* ignore */
  }
}

function gradeChipClass(value, attendance) {
  if (attendance === 'absent' || attendance === 'sick') return 'grade-bad'
  if (value == null) return 'mark-neutral'
  if (value === 5) return 'grade-5'
  if (value === 4) return 'grade-4'
  if (value === 3) return 'grade-3'
  return 'grade-bad'
}
export function renderJournalOverlay(ctx) {
  const spec = ctx.state.journal
  if (!spec) return null
  const session = getSession()
  if (!canGradeGroup(session, spec.groupId)) {
    ctx.state.journal = null
    return null
  }
  const group = ctx.getGroup(spec.groupId)
  const dayLessons = group
    ? (ctx.lessonsOn ? ctx.lessonsOn(group.id, spec.date) : ctx.getLessons(group.id).filter((l) => lessonMatchesDate(ctx, l, spec.date)))
    : []
  const close = () => {
    ctx.state.journal = null
    ctx.render()
  }
  const root = el('div', { className: 'journal-overlay' })
  root.append(
    el('button', {
      type: 'button',
      className: 'journal-backdrop',
      'aria-label': 'Закрыть',
      onClick: close,
    }),
  )
  const sheet = el('div', { className: 'journal-sheet' })
  const head = el('div', { className: 'journal-head' }, [
    el('button', {
      type: 'button',
      className: 'journal-back',
      text: '← Назад',
      onClick: close,
    }),
    el('div', { className: 'journal-head-text' }, [
      el('p', { className: 'muted journal-kicker', text: `${group?.name || 'Группа'} · ${ctx.formatDateRu(spec.date)}` }),
      el('h2', { text: spec.subject }),
      el('p', { className: 'muted', text: `${spec.start}–${spec.end}` }),
    ]),
  ])
  const slots = el('div', { className: 'due-quick journal-slots' })
  dayLessons.forEach((lesson, idx) => {
    const active = lesson.start === spec.start && lesson.end === spec.end
    slots.append(
      el('button', {
        type: 'button',
        className: `chip${active ? ' chip-active' : ''}`,
        text: `${idx + 1} · ${lesson.start}`,
        onClick: () => {
          ctx.state.journal = {
            ...spec,
            lessonId: lesson.id,
            start: lesson.start,
            end: lesson.end,
            subject: lesson.subject,
          }
          ctx.render()
        },
      }),
    )
  })
  const tools = el('div', { className: 'journal-tools' })
  const list = el('div', { className: 'journal-list', text: 'Загружаем…' })
  sheet.append(head, slots, tools, list)
  root.append(sheet)
  loadJournal(ctx, spec, group, dayLessons, tools, list)
  return root
}

function lessonMatchesDate(ctx, lesson, dateStr) {
  const day = ctx.weekdayFromISO(dateStr)
  return Number(lesson.day) === Number(day)
}

async function loadJournal(ctx, spec, group, dayLessons, tools, list) {
  try {
    const [students, marks] = await Promise.all([
      listStudents(spec.groupId),
      listJournalMarks(spec.groupId, spec.date),
    ])

    // Оценки грузим отдельно: их сбой не должен ломать явку.
    // Но и молча превращаться в пустоту он тоже не должен — иначе
    // выставленная оценка «исчезает» с экрана, хотя лежит в базе.
    const cacheKey = gradesKey(spec.groupId, spec.date, spec.start, spec.end)
    let grades = gradesCache.get(cacheKey) || []
    try {
      grades = await listLessonGrades(spec.groupId, spec.date, spec.start, spec.end)
      gradesCache.set(cacheKey, grades)
      gradesLoadError = ''
    } catch (err) {
      gradesLoadError = `Оценки этой пары не загрузились (${err.message || 'нет связи'}). Показано то, что было.`
    }

    const mine = marks.filter((m) => m.start === spec.start && m.end === spec.end)
    const byStudent = new Map(mine.map((m) => [m.studentId, m]))
    const gradesByStudent = groupGradesByStudent(grades)
    const prev = previousLesson(dayLessons, spec.start)
    const ui = { noteId: ctx.state.journalNoteId || '' }
    const reload = () =>
      loadJournal(ctx, ctx.state.journal || spec, group, dayLessons, tools, list)
    paintTools(ctx, spec, group, students, byStudent, prev, marks, tools, list)
    paintRows(ctx, spec, students, byStudent, gradesByStudent, list, ui, reload, cacheKey)
  } catch (err) {
    list.replaceChildren(
      el('p', {
        className: 'muted',
        text:
          err.message ||
          'Не удалось открыть журнал. Если это первый запуск — выполни supabase/journal.sql, затем supabase/journal_v2.sql.',
      }),
    )
  }
}

function previousLesson(lessons, start) {
  const prev = lessons.filter((l) => l.start < start).sort((a, b) => b.start.localeCompare(a.start))
  return prev[0] || null
}

function paintTools(ctx, spec, group, students, byStudent, prev, allMarks, tools, list) {
  tools.replaceChildren()
  const links = el('div', { className: 'journal-links' })
  if (prev) {
    links.append(
      el('button', {
        type: 'button',
        className: 'journal-link',
        text: 'Неявки с прошлой пары',
        onClick: async () => {
          const prevMarks = allMarks.filter(
            (m) => m.start === prev.start && m.end === prev.end && m.attendance === 'absent',
          )
          if (!prevMarks.length) {
            ctx.flash('На прошлой паре неявок нет')
            return
          }
          try {
            for (const mark of prevMarks) {
              const current = byStudent.get(mark.studentId)
              await upsertMark({
                studentId: mark.studentId,
                date: spec.date,
                lessonId: spec.lessonId,
                start: spec.start,
                end: spec.end,
                subject: spec.subject,
                attendance: 'absent',
                grade: current?.grade ?? null,
                comment: current?.comment || '',
              })
            }
            ctx.flash(`Неявки скопированы: ${prevMarks.length}`)
            loadJournal(
              ctx,
              spec,
              group,
              ctx.lessonsOn
                ? ctx.lessonsOn(spec.groupId, spec.date)
                : ctx.getLessons(spec.groupId).filter((l) => lessonMatchesDate(ctx, l, spec.date)),
              tools,
              list,
            )
          } catch (err) {
            ctx.flash(err.message, true)
          }
        },
      }),
    )
  }
  links.append(
    el('button', {
      type: 'button',
      className: 'journal-link',
      text: 'Текст расхода',
      onClick: async () => {
        const people = students.map((st) => {
          const mark = byStudent.get(st.id)
          return {
            surname: st.surname || st.fullName,
            attendance: mark?.attendance || '',
            comment: mark?.comment || '',
          }
        })
        const stamp = reportStampLine([...byStudent.values()], students.length)
        const body = buildJournalReport(group?.name || '', people)
        const text = stamp ? `${stamp}\n\n${body}` : body
        try {
          await navigator.clipboard.writeText(text)
          ctx.flash('Текст расхода скопирован')
        } catch {
          ctx.flash(text)
        }
      },
    }),
  )
  const stamp = reportStampLine([...byStudent.values()], students.length)
  tools.append(
    links,
    stamp
      ? el('p', { className: 'journal-report-stamp', text: stamp })
      : null,
    el('p', {
      className: 'muted journal-hint',
      text: 'Сначала пусто. «+» — был, «н» — нет. Пока не отмечен, в «на лицо» не попадает.',
    }),
  )
}

function paintRows(ctx, spec, students, byStudent, gradesByStudent, list, ui, reload, cacheKey = '') {
  const sheet = list.closest('.journal-sheet')
  const scroll = sheet ? sheet.scrollTop : 0
  list.replaceChildren()
  if (ctx.state.journalCodes) {
    list.append(renderCodesScreen(ctx, spec, students, reload))
    if (sheet) sheet.scrollTop = scroll
    return
  }
  if (journalError) {
    list.append(el('p', { className: 'journal-error', text: journalError }))
  }
  if (gradesLoadError) {
    list.append(el('p', { className: 'journal-error', text: gradesLoadError }))
  }
  if (!students.length) {
    list.append(el('p', { className: 'muted', text: 'В этой группе пока нет студентов.' }))
  }
  students.forEach((student, index) => {
    const mark = byStudent.get(student.id) || {
      attendance: '',
      grade: null,
      comment: '',
      author: '',
    }
    // ВАЖНО: массив оценок регистрируем в карте до того, как его отдадут в строку.
    //
    // Раньше здесь было `gradesByStudent.get(student.id) || []`. Для студента
    // без оценок это создавало временный массив: addGrade пушил новую оценку
    // в него, а сама карта о нём не знала. Перерисовка брала из карты снова
    // undefined — и первая оценка на пару не появлялась никогда, хотя
    // в базе она уже лежала. Внешне выглядело как «оценки не ставятся».
    const grades = ensureGrades(gradesByStudent, student.id)
    list.append(
      renderStudentRow(
        ctx,
        spec,
        student,
        mark,
        grades,
        byStudent,
        index,
        () => paintRows(ctx, spec, students, byStudent, gradesByStudent, list, ui, reload, cacheKey),
        cacheKey,
      ),
    )
  })
  list.append(renderRosterTools(ctx, spec, students, reload))
  if (sheet) sheet.scrollTop = scroll
}

function renderRosterTools(ctx, spec, students, reload) {
  return el('button', {
    type: 'button',
    className: 'journal-link journal-codes-open',
    text: 'Коды студентов',
    onClick: () => {
      ctx.state.journalCodes = true
      ctx.render()
    },
  })
}

function renderCodesScreen(ctx, spec, students, reload) {
  const box = el('div', { className: 'journal-codes-screen' })
  box.append(
    el('button', {
      type: 'button',
      className: 'journal-back',
      text: '← К отметкам',
      onClick: () => {
        ctx.state.journalCodes = false
        ctx.state.journalCodeId = ''
        ctx.render()
      },
    }),
    el('h2', { text: 'Коды' }),
    el('p', { className: 'muted', text: 'Код открывает только свои оценки.' }),
  )
  students.forEach((student, index) => {
    const open = ctx.state.journalCodeId === student.id
    const hasCode = student.hasCode === true || student.hascode === true
    const row = el('div', { className: 'journal-code-row' })
    row.append(
      el('button', {
        type: 'button',
        className: 'journal-code-person',
        onClick: () => {
          ctx.state.journalCodeId = open ? '' : student.id
          ctx.render()
        },
      }, [
        el('span', { className: 'journal-num', text: String(index + 1) }),
        el('span', { text: personSurname(student) }),
        student.role && student.role !== 'student'
          ? el('span', {
              className: 'journal-tag',
              text: student.role === 'teacher' ? 'препод' : 'староста',
            })
          : null,
        el('span', {
          className: 'muted',
          text: hasCode ? (student.shared ? 'общий' : 'есть') : 'нет',
        }),
      ]),
    )
    if (open) {
      const input = el('input', {
        maxlength: '64',
        placeholder: 'Код, от 8 символов',
        autocomplete: 'off',
      })
      const form = el('form', { className: 'journal-add' })
      form.append(
        input,
        el('button', {
          type: 'button',
          className: 'journal-link',
          text: 'Случайный',
          onClick: () => {
            input.value = newStudentCode()
          },
        }),
        el('button', { type: 'submit', className: 'journal-link', text: 'Сохранить' }),
      )
      form.addEventListener('submit', async (e) => {
        e.preventDefault()
        const code = input.value.trim()
        if (code.length < 8) {
          ctx.flash('Минимум 8 символов', true)
          return
        }
        try {
          const saved = await setStudentCode(student.id, code)
          ctx.flash(saved?.shared ? 'Сохранено. Код общий, при входе нужна фамилия.' : 'Код сохранён.')
          ctx.state.journalCodeId = ''
          reload()
        } catch (err) {
          ctx.flash(err.message, true)
        }
      })

      // Роль: повышение даёт права журнала на его же код, раздавать ничего не нужно.
      const current = String(student.role || 'student')
      const roleRow = el('div', { className: 'due-quick role-picker' })
      for (const [id, label] of [
        ['student', 'Студент'],
        ['starosta', 'Староста'],
        ['teacher', 'Препод'],
      ]) {
        roleRow.append(
          el('button', {
            type: 'button',
            className: `chip${current === id ? ' chip-active' : ''}`,
            text: label,
            onClick: async () => {
              if (current === id) return
              try {
                await setStudentRole(student.id, id)
                ctx.flash(
                  id === 'student'
                    ? `${personSurname(student)} снова студент`
                    : `${personSurname(student)} — ${label.toLowerCase()}, код уже работает`,
                )
                reload()
              } catch (err) {
                ctx.flash(err.message, true)
              }
            },
          }),
        )
      }
      row.append(form, roleRow)
    }
    box.append(row)
  })
  const name = el('input', { maxlength: '120', placeholder: 'Фамилия Имя' })
  const add = el('form', { className: 'journal-add' })
  add.append(name, el('button', { className: 'journal-link', type: 'submit', text: 'Добавить' }))
  add.addEventListener('submit', async (e) => {
    e.preventDefault()
    try {
      await addStudent(spec.groupId, name.value)
      ctx.flash('Студент добавлен')
      reload()
    } catch (err) {
      ctx.flash(err.message, true)
    }
  })
  box.append(add)
  return box
}

/**
 * Отдельный экран «Коды студентов» — из профиля, без входа в журнал пары.
 *
 * Раньше коды выдавались только через журнал конкретной пары: чтобы добавить
 * новому студенту код, старосте приходилось искать любую пару. Здесь — выбор
 * группы, поиск по фамилии и всё то же самое.
 *
 * @param {{
 *   groupId: string,
 *   groups?: Array<{id:string,name:string}>,
 *   onPickGroup?: (id:string)=>void,
 *   onBack?: ()=>void,
 *   flash?: (text:string, isError?:boolean)=>void,
 * }} opts
 */
export function renderStudentsScreen(opts = {}) {
  const flash = typeof opts.flash === 'function' ? opts.flash : () => {}
  let groupId = String(opts.groupId || '')
  const groups = Array.isArray(opts.groups) ? opts.groups : []
  let students = []
  let query = ''
  let openId = ''
  let busy = false
  let loading = true
  let error = ''

  const box = el('div', { className: 'journal-codes-screen students-screen' })
  const list = el('div', { className: 'students-list' })

  const head = el('div', { className: 'students-head' })
  const search = el('input', {
    type: 'search',
    placeholder: 'Фамилия',
    autocomplete: 'off',
    enterKeyHint: 'search',
    className: 'students-search',
  })
  search.addEventListener('input', () => {
    query = search.value
    paint()
  })

  const paintHead = () => {
    head.replaceChildren()
    if (typeof opts.onBack === 'function') {
      head.append(
        el('button', {
          type: 'button',
          className: 'btn secondary',
          text: '← Профиль',
          onClick: () => opts.onBack(),
        }),
      )
    }
    head.append(el('h2', { text: 'Коды студентов' }))
    if (groups.length > 1) {
      const select = el('select', { className: 'students-group-select' })
      for (const g of groups) {
        const opt = el('option', { value: g.id, text: g.name })
        if (g.id === groupId) opt.selected = true
        select.append(opt)
      }
      select.addEventListener('change', () => {
        groupId = select.value
        openId = ''
        query = ''
        search.value = ''
        if (typeof opts.onPickGroup === 'function') opts.onPickGroup(groupId)
        void load()
      })
      head.append(select)
    } else {
      const g = groups.find((x) => x.id === groupId)
      if (g) head.append(el('p', { className: 'muted', text: g.name }))
    }
    head.append(search)
  }

  const load = async () => {
    loading = true
    error = ''
    paint()
    try {
      students = await listStudents(groupId)
    } catch (err) {
      students = []
      error = err?.message || 'Не удалось загрузить список'
    } finally {
      loading = false
      paint()
    }
  }

  const matches = () => {
    const q = query.trim().toLowerCase()
    if (!q) return students
    return students.filter((s) =>
      String(s.surname || s.fullName || s.fullname || '')
        .toLowerCase()
        .includes(q),
    )
  }

  const paint = () => {
    list.replaceChildren()
    if (loading) {
      list.append(el('p', { className: 'muted', text: 'Загружаем…' }))
      return
    }
    if (error) {
      list.append(
        el('p', {
          className: 'journal-error',
          text:
            /stude/i.test(error)
              ? 'Нет таблицы студентов — выполни supabase/journal.sql в Supabase.'
              : error,
        }),
      )
    }
    const rows = matches()
    if (!rows.length) {
      list.append(
        el('p', {
          className: 'muted',
          text: query ? 'Никого не нашли по фамилии.' : 'В группе пока нет студентов — добавь ниже.',
        }),
      )
    }
    rows.forEach((student, index) => {
      const open = openId === student.id
      const hasCode = student.hasCode === true || student.hascode === true
      const role = String(student.role || 'student')
      const row = el('article', { className: 'journal-code-row' })
      row.append(
        el(
          'button',
          {
            type: 'button',
            className: 'journal-code-person',
            onClick: (e) => {
              e.currentTarget.blur()
              openId = open ? '' : student.id
              paint()
            },
          },
          [
            el('span', { className: 'journal-num', text: String(index + 1) }),
            el('span', { text: personSurname(student) }),
            role !== 'student'
              ? el('span', {
                  className: 'journal-tag',
                  text: role === 'teacher' ? 'препод' : 'староста',
                })
              : null,
            el('span', {
              className: `students-code-state${hasCode ? ' has-code' : ''}`,
              text: hasCode ? (student.shared ? 'общий' : 'код есть') : 'без кода',
            }),
          ],
        ),
      )

      if (open) {
        const input = el('input', {
          maxlength: '64',
          placeholder: 'Код, от 8 символов',
          autocomplete: 'off',
          value: '',
        })
        const form = el('form', { className: 'journal-add' })
        form.append(
          input,
          el('button', {
            type: 'button',
            className: 'journal-link',
            text: 'Случайный',
            onClick: () => {
              input.value = newStudentCode()
            },
          }),
          el('button', { type: 'submit', className: 'journal-link', text: 'Сохранить' }),
        )
        form.addEventListener('submit', async (e) => {
          e.preventDefault()
          const code = input.value.trim()
          if (code.length < 8) {
            flash('Минимум 8 символов', true)
            return
          }
          if (busy) return
          busy = true
          try {
            const saved = await setStudentCode(student.id, code)
            flash(saved?.shared ? 'Сохранено. Код общий — при входе нужна фамилия.' : 'Код сохранён.')
            openId = ''
            await load()
          } catch (err) {
            flash(err.message, true)
          } finally {
            busy = false
          }
        })

        const roleRow = el('div', { className: 'due-quick role-picker' })
        for (const [id, label] of [
          ['student', 'Студент'],
          ['starosta', 'Староста'],
          ['teacher', 'Препод'],
        ]) {
          roleRow.append(
            el('button', {
              type: 'button',
              className: `chip${role === id ? ' chip-active' : ''}`,
              text: label,
              onClick: async (e) => {
                e.currentTarget.blur()
                if (role === id) return
                try {
                  await setStudentRole(student.id, id)
                  flash(`${personSurname(student)} — ${label.toLowerCase()}`)
                  await load()
                } catch (err) {
                  flash(err.message, true)
                }
              },
            }),
          )
        }

        // Убрать из группы. Мягкое удаление: оценки и отметки остаются,
        // вернуть можно отсюда же — из «Убранных».
        let confirmDelete = false
        const delBtn = el('button', {
          type: 'button',
          className: 'students-remove',
          text: 'Убрать из группы',
          onClick: async () => {
            if (!confirmDelete) {
              confirmDelete = true
              delBtn.textContent = 'Точно убрать? Оценки сохранятся'
              delBtn.classList.add('is-confirm')
              return
            }
            if (busy) return
            busy = true
            delBtn.disabled = true
            try {
              await deleteStudent(student.id)
              flash(`${personSurname(student)} убран из группы. Вернуть — внизу, «Убранные».`)
              openId = ''
              await load()
            } catch (err) {
              flash(err.message, true)
              delBtn.disabled = false
              delBtn.textContent = 'Убрать из группы'
              delBtn.classList.remove('is-confirm')
              confirmDelete = false
            } finally {
              busy = false
            }
          },
        })

        row.append(form, roleRow, delBtn)
      }
      list.append(row)
    })

    const name = el('input', { maxlength: '120', placeholder: 'Фамилия Имя' })
    const add = el('form', { className: 'journal-add students-add' })
    add.append(name, el('button', { className: 'journal-link', type: 'submit', text: 'Добавить студента' }))
    add.addEventListener('submit', async (e) => {
      e.preventDefault()
      if (!name.value.trim()) {
        flash('Напиши фамилию и имя', true)
        return
      }
      try {
        await addStudent(groupId, name.value)
        name.value = ''
        flash('Студент добавлен')
        await load()
      } catch (err) {
        flash(err.message, true)
      }
    })
    list.append(add)

    // Архив: кого убрали и можно вернуть. Показываем всегда — иначе человек
    // не поймёт, куда делся студент, и будет добавлять его заново дублем.
    const archiveBox = el('div', { className: 'students-archive' })
    list.append(archiveBox)
    void paintArchive(archiveBox)
  }

  /** «Убранные»: список тех, кого можно вернуть одним нажатием. */
  const paintArchive = async (host) => {
    host.replaceChildren()
    let rows = []
    try {
      rows = await listArchivedStudents(groupId)
    } catch {
      // Старый сервер без архива — просто не показываем блок.
      return
    }
    if (!rows.length) return

    host.append(
      el('h3', { className: 'students-archive-title', text: `Убранные · ${rows.length}` }),
    )
    for (const st of rows) {
      const name = personSurname(st)
      host.append(
        el('div', { className: 'students-archive-row' }, [
          el('span', { className: 'students-archive-name', text: name }),
          el('button', {
            type: 'button',
            className: 'journal-link',
            text: 'Вернуть',
            onClick: async (e) => {
              e.currentTarget.disabled = true
              try {
                await restoreStudent(st.id)
                flash(`${name} снова в группе`)
                await load()
              } catch (err) {
                flash(err.message, true)
                e.currentTarget.disabled = false
              }
            },
          }),
        ]),
      )
    }
  }

  /*
   * «Коды группы» — те самые коды с синей подписью («Командир», «Зам»),
   * которые раньше выдавались только из админ-панели. Без этого староста
   * не мог выдать доступ, не имея главного админа под рукой.
   */
  const codesBox = el('div', { className: 'students-group-codes' })
  list.append(codesBox)

  const paintGroupCodes = async () => {
    codesBox.replaceChildren()
    let rows = []
    try {
      rows = (await listStarostaCodes()).filter((r) => r.groupId === groupId && !r.allGroups)
    } catch (err) {
      // Нет прав/старый сервер — блок просто не показываем.
      return
    }

    codesBox.append(
      el('h3', { className: 'students-archive-title', text: 'Коды группы' }),
      el('p', {
        className: 'muted',
        style: 'margin:0 0 8px;font-size:12.5px',
        text: 'Отдельный код-вход без студента: человек входит и сразу становится старостой с этой подписью.',
      }),
    )

    if (!rows.length) {
      codesBox.append(el('p', { className: 'muted', text: 'Пока нет отдельных кодов.' }))
    }

    for (const row of rows) {
      const badge = (row.roleTitle || '').trim() || 'Староста'
      codesBox.append(
        el('div', { className: 'students-code-row' }, [
          el('span', { className: 'students-code-main' }, [
            el('span', { className: 'students-code-label', text: row.label || 'без имени' }),
            el('span', { className: 'students-code-badge', text: badge }),
          ]),
          el('span', {
            className: row.code ? 'students-code-value' : 'students-code-value is-empty',
            text: row.code || 'код не сохранён',
          }),
          el('button', {
            type: 'button',
            className: 'journal-link',
            text: 'Отозвать',
            onClick: async (e) => {
              e.currentTarget.disabled = true
              try {
                await revokeStarostaCode(row.id)
                flash('Код отозван')
                await paintGroupCodes()
              } catch (err) {
                flash(err.message, true)
                e.currentTarget.disabled = false
              }
            },
          }),
        ]),
      )
    }

    const gName = el('input', { maxlength: '64', placeholder: 'Сидорова' })
    const gRole = el('input', { maxlength: '32', placeholder: 'Командир (пусто = Староста)' })
    const gCode = el('input', { maxlength: '64', placeholder: 'Код, от 8 символов', autocomplete: 'off' })
    const gForm = el('form', { className: 'journal-add students-add' })
    gForm.append(
      gName,
      gRole,
      gCode,
      el('button', {
        type: 'button',
        className: 'journal-link',
        text: 'Случайный',
        onClick: () => {
          gCode.value = newStudentCode()
        },
      }),
      el('button', { type: 'submit', className: 'journal-link', text: 'Выдать код' }),
    )
    gForm.addEventListener('submit', async (e) => {
      e.preventDefault()
      const name = gName.value.trim()
      const code = gCode.value.trim()
      if (!name) {
        flash('Напиши имя (Сидорова…)', true)
        return
      }
      if (code.length < 8) {
        flash('Код: минимум 8 символов', true)
        return
      }
      try {
        await addStarostaCode(groupId, code, name, gRole.value.trim())
        flash(`Код выдан · ${name}. Скинь: ${code}`)
        gName.value = ''
        gRole.value = ''
        gCode.value = ''
        await paintGroupCodes()
      } catch (err) {
        flash(err.message, true)
      }
    })
    codesBox.append(gForm)
  }
  void paintGroupCodes()

  paintHead()
  box.append(head, list)
  void load()
  return box
}

function cleanText(value) {
  const text = String(value ?? '').trim()
  if (!text || text === 'null' || text === 'undefined') return ''
  return text
}


export function personSurname(student) {
  const surname = cleanText(student?.surname)
  if (surname) return surname
  const full = cleanText(student?.fullName || student?.fullname)
  return full.split(/\s+/)[0] || 'Без фамилии'
}

/**
 * Точное время отметки: «сегодня 10:28:41», «вчера 18:02:07»,
 * иначе «12.11.2026 10:28:41». Секунды нужны, когда спорят «кто когда поставил».
 */
export function formatStamp(iso) {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const d = new Date(t)
  const pad = (n) => String(n).padStart(2, '0')
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  const now = new Date()
  const sameDay =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear()
  if (sameDay) return `сегодня ${time}`
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (
    d.getDate() === yest.getDate() &&
    d.getMonth() === yest.getMonth() &&
    d.getFullYear() === yest.getFullYear()
  ) {
    return `вчера ${time}`
  }
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${time}`
}

/** «Сидорова А. · сегодня 10:28:41» — кто и когда поставил отметку. */
export function markStampLine(source) {
  const who = cleanText(source?.author)
  const when = formatStamp(source?.updatedAt || source?.createdAt || source?.at)
  if (!who && !when) return ''
  if (!who) return when
  if (!when) return who
  return `${who} · ${when}`
}

export function personRest(student) {
  const full = cleanText(student?.fullName || student?.fullname)
  const surname = personSurname(student)
  if (!full || full === surname || full === 'Без фамилии') return ''
  return full.replace(surname, '').replace(/\bnull\b/gi, '').trim()
}

const MAIN_ATTS = [
  ['present', '+'],
  ['absent', 'н'],
  ['sick', 'б'],
]
const EXTRA_ATTS = [
  ['duty', 'нар'],
  ['event', 'мп'],
  ['excused', 'отп'],
]

function renderStudentRow(ctx, spec, student, mark, grades, byStudent, index, repaint, cacheKey = '') {
  const save = async (patch) => {
    const next = {
      attendance: patch.attendance !== undefined ? patch.attendance || '' : mark.attendance || '',
      comment: patch.comment === undefined ? mark.comment || '' : patch.comment,
      author: mark.author || '',
    }
    byStudent.set(student.id, { ...mark, ...next })
    journalError = ''
    repaint()
    try {
      const saved = await upsertMark({
        studentId: student.id,
        date: spec.date,
        lessonId: spec.lessonId,
        start: spec.start,
        end: spec.end,
        subject: spec.subject,
        attendance: next.attendance,
        comment: next.comment,
      })
      if (saved?.author) byStudent.get(student.id).author = saved.author
      if (saved?.updatedAt) byStudent.get(student.id).updatedAt = saved.updatedAt
    } catch (err) {
      journalError = err.message || 'Не сохранилось'
      ctx.flash(journalError, true)
      repaint()
    }
  }

  const syncCache = () => {
    if (cacheKey) gradesCache.set(cacheKey, grades)
  }

  /**
   * Ставим оценку.
   *
   * Было: ждём сервер, и только потом показываем чип. Если сервер молчал или
   * отвечал ошибкой — на экране не менялось ничего, и человек жал «5» ещё раз.
   * Отсюда четыре одинаковые пятёрки за 11 секунд.
   *
   * Стало: чип появляется сразу (оптимистично), а при отказе сервера —
   * исчезает с понятным сообщением. Повторный такой же тап, пока идёт
   * сохранение, игнорируется.
   */
  const addGrade = async (value, kind) => {
    journalError = ''
    if (isSameTapPending(gradeTapGuard, student.id, value, kind)) return
    markTapStarted(gradeTapGuard, student.id, value, kind)

    const tempId = `tmp_${student.id}_${Date.now()}_${value}`
    const optimistic = {
      id: tempId,
      studentId: student.id,
      value,
      kind,
      author: '',
      createdAt: new Date().toISOString(),
      pending: true,
    }
    grades.push(optimistic)
    syncCache()
    ctx.state.gradeKind = kind
    repaint()

    try {
      const saved = await addGradeRpc({
        studentId: student.id,
        date: spec.date,
        lessonId: spec.lessonId,
        start: spec.start,
        end: spec.end,
        subject: spec.subject,
        value,
        kind,
      })
      const at = grades.findIndex((g) => g.id === tempId)
      if (at >= 0) {
        if (saved?.id) {
          grades[at] = {
            id: saved.id,
            studentId: student.id,
            value,
            kind,
            author: saved.author || '',
            createdAt: saved.createdAt || '',
          }
        } else {
          grades.splice(at, 1)
        }
      }
      syncCache()
      repaint()
    } catch (err) {
      // Откат: не показываем оценку, которую сервер не принял.
      const at = grades.findIndex((g) => g.id === tempId)
      if (at >= 0) grades.splice(at, 1)
      syncCache()
      journalError = err.message || 'Оценка не сохранилась'
      ctx.flash(journalError, true)
      repaint()
    } finally {
      markTapFinished(gradeTapGuard, student.id, value, kind)
    }
  }

  const removeGrade = async (grade) => {
    journalError = ''
    const wasPending = grade.pending === true
    const at = grades.findIndex((g) => g.id === grade.id)
    if (at >= 0) grades.splice(at, 1)
    syncCache()
    repaint()
    // Несохранённую оценку удалять на сервере нечего — убираем только с экрана.
    if (wasPending) return
    try {
      await deleteGradeRpc(grade.id)
    } catch (err) {
      // Вернуть на место: оценка осталась в базе, значит и на экране должна быть.
      if (at >= 0) grades.splice(at, 0, grade)
      syncCache()
      journalError = err.message || 'Не удалилось'
      ctx.flash(journalError, true)
      repaint()
    }
  }

  const att = mark.attendance || ''
  const extraOn = EXTRA_ATTS.some(([id]) => id === att)
  const open = ctx.state.journalNoteId === student.id
  const seg = (items) => {
    const row = el('div', { className: 'seg' })
    for (const [id, label] of items) {
      row.append(
        el('button', {
          type: 'button',
          className: att === id ? 'on' : '',
          text: label,
          onClick: (e) => {
            // На телефоне фокус остаётся на кнопке и рамка «залипает».
            e.currentTarget.blur()
            save({ attendance: att === id ? '' : id })
          },
        }),
      )
    }
    return row
  }

  // Чипы оценок: каждая оценка — отдельный чип, тап удаляет (с подтверждением через долгий тап не нужно).
  const gradeStrip = el('div', { className: 'grade-strip' })
  for (const g of grades) {
    const gStamp = markStampLine({ author: g.author, createdAt: g.createdAt })
    gradeStrip.append(
      el('button', {
        type: 'button',
        className: `grade-pill ${gradeClass(Number(g.value), 'present')}${g.pending ? ' is-pending' : ''}`,
        text: String(g.value),
        title: g.pending
          ? 'Сохраняем…'
          : [
              GRADE_KINDS.find(([k]) => k === g.kind)?.[1] || 'оценка',
              g.comment,
              gStamp,
            ]
              .filter(Boolean)
              .join(' · ') + ' — нажми, чтобы удалить',
        onClick: () => {
          void removeGrade(g)
        },
      }),
    )
  }
  const kind = ctx.state.gradeKind || 'answer'
  const addBtn = el('button', {
    type: 'button',
    className: 'grade-add',
    text: '+',
    title: 'Добавить оценку',
    'aria-label': 'Добавить оценку',
    onClick: () => {
      ctx.state.gradeAddFor = ctx.state.gradeAddFor === student.id ? '' : student.id
      repaint()
    },
  })
  gradeStrip.append(addBtn)

  const stampText = markStampLine({ author: mark.author, updatedAt: mark.updatedAt })
  const kids = [
    el('span', { className: 'journal-num', text: String(index + 1) }),
    el('div', { className: 'journal-person' }, [
      el('strong', { text: personSurname(student) }),
      extraOn ? el('span', { className: 'journal-tag', text: EXTRA_ATTS.find(([id]) => id === att)?.[1] || '' }) : null,
      personRest(student) ? el('span', { className: 'muted', text: personRest(student) }) : null,
      stampText ? el('span', { className: 'journal-stamp', text: stampText }) : null,
    ]),
    el('button', {
      type: 'button',
      className: `journal-more-btn${open || extraOn || (mark.comment || '').trim() ? ' on' : ''}`,
      text: '⋯',
      title: 'Комментарий и другие отметки',
      'aria-label': open ? 'Свернуть' : 'Комментарий и другие отметки',
      'aria-expanded': open ? 'true' : 'false',
      onClick: (e) => {
        e.currentTarget.blur()
        ctx.state.journalNoteId = open ? '' : student.id
        repaint()
      },
    }),
    el('div', { className: 'journal-controls' }, [seg(MAIN_ATTS), gradeStrip]),
  ]

  if (ctx.state.gradeAddFor === student.id) {
    const picker = el('div', { className: 'grade-picker' })
    for (const n of [2, 3, 4, 5]) {
      picker.append(
        el('button', {
          type: 'button',
          className: `grade-pick ${gradeClass(n, 'present')}`,
          text: String(n),
          onClick: () => {
            ctx.state.gradeAddFor = ''
            void addGrade(n, kind)
          },
        }),
      )
    }
    const kinds = el('div', { className: 'grade-kinds' })
    for (const [id, label] of GRADE_KINDS) {
      kinds.append(
        el('button', {
          type: 'button',
          className: `chip${kind === id ? ' chip-active' : ''}`,
          text: label,
          onClick: () => {
            ctx.state.gradeKind = id
            repaint()
          },
        }),
      )
    }
    kids.push(el('div', { className: 'journal-extra grade-extra' }, [picker, kinds]))
  }

  if (open) {
    const comment = el('input', {
      maxlength: '200',
      placeholder: 'Комментарий',
      value: mark.comment || '',
    })
    comment.addEventListener('change', () => save({ comment: comment.value }))
    kids.push(el('div', { className: 'journal-extra' }, [seg(EXTRA_ATTS), comment]))
  }
  return el('article', { className: 'journal-row' }, kids)
}

export { markKey }
