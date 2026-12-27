import { recapButton } from './lib/semester-card.js'
import { sessionProgress } from './lib/session-completion.js'
import { nowMinutesOfDay } from './lib/time.js'
import { sessionLessonsForGroup } from './lib/store.js'
import { icon, subjectLabel } from './lib/mobile-ui.js'
import { diarySubjectKey, marksSummary, scoreText, summarizeMarks } from './lib/diary.js'
import { disclosure } from './lib/disclosure.js'
import { el } from './lib/security.js'
import { motionOk, replaceDayPanel } from './lib/ui-feedback.js'
import {
  addGrade as addGradeRpc,
  addStudent,
  attendanceShort,
  buildJournalReport,
  canGradeGroup,
  hasPersonalDiary,
  resolveJournalEditor,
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
  canManageRoles,
  setStudentRole,
  upsertMark,
} from './lib/journal.js'
import { DAY_SHORT } from './data/seed.js'
import { stableWeekDays, visibleWeekDay } from './lib/week-strip.js'
import { getHomework, getSemesterLabel } from './lib/store.js'
import { FORMATION_SKIP_SUBJECT } from './lib/constants.js'
import { academicPeriods, termOf } from './lib/academic-periods.js'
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
          text: 'Войди по своему коду доступа, чтобы открыть личный журнал. После входа сайт определит твою группу. Домашку можно посмотреть и без входа.',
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
  const hasOwn = hasPersonalDiary(session) && (!session.allGroups || (session.homeGroupId||session.groupId)===ctx.state.groupId)
  const allowed = canGradeGroup(session, ctx.state.groupId)
  const ownGroup = ctx.getGroup(session.homeGroupId||session.groupId)
  const selectedGroup = ctx.getGroup(ctx.state.groupId)
  const otherGroup = !!(hasOwn && ownGroup && selectedGroup && ownGroup.id !== selectedGroup.id)
  if (otherGroup) {
    const plan = academicPeriods(selectedGroup, getSemesterLabel(), ctx.todayISO())
    wrap.append(el('div', { className: 'card journal-selected-group' }, [
      el('strong', { text: 'Выбранная группа · ' + selectedGroup.name }),
      el('p', { className: 'muted', text: plan.known
        ? (plan.current ? 'Сейчас ' + plan.current + ' из ' + plan.count + ' семестров' : 'Всего семестров: ' + plan.count)
        : 'Курс и срок обучения требуют уточнения' }),
    ]))
  }
  const ownHeading = () => el('div', { className: 'journal-personal-head' }, [
    el('h3', { text: "Моя успеваемость" }), el('p', { className: 'muted', text: ownGroup ? ownGroup.name + ' · Ваши оценки и посещаемость' : "Ваши оценки и посещаемость" }),
  ])
  if (allowed) wrap.append(renderEditorGradesHome(ctx))
  if (hasOwn) {
    if (allowed || otherGroup) wrap.append(ownHeading())
    wrap.append(renderStudentDiary(ctx))
    // Deputies can be signed in as students; ask the server for this group's actual capability.
    if (!allowed && session.token && ctx.state.groupId) {
      const groupId = ctx.state.groupId
      resolveJournalEditor(session, groupId).then(canEdit => {
        if (!canEdit || !wrap.isConnected || ctx.state.groupId !== groupId || getSession()?.token !== session.token) return
        if (!wrap.querySelector('.journal-editor')) {
          const diary = wrap.querySelector('.diary')
          const heading = wrap.querySelector('.journal-personal-head') || ownHeading()
          if (!heading.isConnected) diary.before(heading)
          heading.before(renderEditorGradesHome(ctx))
        }
      }).catch(() => {})
    }
    return wrap
  }
  if (allowed) return wrap
  wrap.append(el('div', { className: 'card' }, [
    el('h3', { text: "Журнал группы" }),
    el('p', { className: 'muted', text: "У этой учётной записи нет доступа к журналу выбранной группы." }),
  ]))
  return wrap
}

function renderEditorGradesHome(ctx) {
  const group = ctx.getGroup(ctx.state.groupId)
  if (!group) return el('div', { className: 'card' }, [el('h3', { text: "Журнал группы" }), el('p', { className: 'muted', text: "Сначала выберите группу." })])
  const saturday = ctx.dateForWeekday(6), sunday = ctx.dateForWeekday(7)
  const due = new Set(getHomework(group.id).filter(h => h.subject !== FORMATION_SKIP_SUBJECT).map(h => h.dueDate))
  const hasSat = due.has(saturday) || (ctx.lessonsOn ? !!ctx.lessonsOn(group.id, saturday).length : ctx.getLessons(group.id, 6).length > 0)
  const hasSun = due.has(sunday) || !!ctx.lessonsOn?.(group.id, sunday).length
  const days = stableWeekDays({ hasSaturday: hasSat, hasSunday: hasSun })
  const selectedDay = visibleWeekDay(days, ctx.state.day)
  const date = ctx.dateForWeekday(selectedDay)
  const lessons = ctx.lessonsOn ? ctx.lessonsOn(group.id, date) : ctx.getLessons(group.id).filter(l => Number(l.day) === selectedDay)
  const label = ctx.formatDateRu(ctx.dateForWeekday(1)).slice(0,5) + ' – ' + ctx.formatDateRu(ctx.dateForWeekday(days.at(-1))).slice(0,5)
  const today = ctx.todayISO?.()
  function changeDate(day, week = ctx.state.weekOffset) {
    const before = ctx.dateForWeekday(visibleWeekDay(days, ctx.state.day))
    const previousWeek = ctx.state.weekOffset
    ctx.selectJournalDate(day, week)
    const fresh = renderEditorGradesHome(ctx)
    const nextDay = Number(fresh.querySelector('.journal-day-chip.active')?.dataset.day) || ctx.state.day
    const after = ctx.dateForWeekday(nextDay)
    if (before === after && previousWeek === ctx.state.weekOffset) return
    const previous = box.querySelector('.journal-day-content:not(.day-outgoing)')
    const next = fresh.querySelector('.journal-day-content')
    const oldDays = Array.from(dayChips.children).map(chip => chip.dataset.day).join(',')
    const newDays = Array.from(fresh.querySelectorAll('.journal-day-chip')).map(chip => chip.dataset.day).join(',')
    if (previousWeek !== ctx.state.weekOffset || oldDays !== newDays) {
      // Состав может расширяться при появлении занятия или смене недели.
      fresh.replaceChild(previous, next)
      box.replaceWith(fresh)
    } else {
      for (const chip of dayChips.children) {
        const active = Number(chip.dataset.day) === nextDay
        chip.classList.toggle('active', active)
        chip.setAttribute('aria-pressed', String(active))
      }
    }
    if (motionOk()) next.classList.add('day-swap', after > before ? 'day-swap-left' : 'day-swap-right')
    replaceDayPanel(previous, next)
  }

  const dayChips = el('div', { className: 'journal-days journal-date-strip', style: 'grid-template-columns:repeat('+days.length+',minmax(0,1fr))' }, days.map(d => {
    const iso = ctx.dateForWeekday(d), selected = selectedDay === d
    return el('button', { type:'button', className:'journal-day-chip'+(selected?' active':''), 'aria-pressed':String(selected), 'aria-current':iso===today?'date':null, 'aria-label':ctx.formatDateRu(iso), dataset:{day:String(d)}, onClick:()=>changeDate(d) }, [
      el('span',{text:DAY_SHORT[d]}), el('strong',{text:String(Number(iso.slice(-2)))})
    ])
  }))
  const header = el('div',{className:'card journal-editor-header'},[
    el('div',{className:'journal-editor-title'},[
      el('span',{className:'journal-editor-icon'},[icon('book',22)]),
      el('div',{className:'journal-editor-titlecopy'},[el('h3',{text:"Журнал группы"}),el('span',{className:'muted',text:group.name})]),
      el('button',{type:'button',className:'journal-today',onClick:()=>changeDate(ctx.weekdayFromISO(ctx.todayISO()) || 1, 0)},[icon('today',16),"Сегодня"]),
    ]),
    el('div',{className:'journal-week-controls'},[
      el('button',{type:'button',className:'journal-week-arrow', 'aria-label':"Предыдущая неделя",disabled:ctx.state.weekOffset<=-(ctx.weekMax||26),onClick:()=>changeDate(ctx.state.day, ctx.state.weekOffset - 1)},[icon('prev',19)]),
      el('strong',{text:label}),
      el('button',{type:'button',className:'journal-week-arrow', 'aria-label':"Следующая неделя",disabled:ctx.state.weekOffset>=(ctx.weekMax||26),onClick:()=>changeDate(ctx.state.day, ctx.state.weekOffset + 1)},[icon('next',19)]),
    ]), dayChips,
  ])
  const count = lessons.length
  const countLabel = count+' '+(count%100>=11&&count%100<=14?"пар":count%10===1?"пара":count%10>=2&&count%10<=4?"пары":"пар")
  const list = el('div',{className:'journal-lesson-list'})
  const content = el('div', { className: 'journal-day-content' }, [el('div',{className:'journal-editor-list-head'},[el('div',{},[el('h3',{text:"Занятия"}),el('p',{className:'muted',text:ctx.formatDateRu(date)})]),el('span',{className:'journal-count',text:countLabel})])])
  if (!count) {
    list.append(el('div',{className:'card journal-editor-empty'},[icon('book',27),el('strong',{text:"Нет занятий"}),el('p',{className:'muted',text:"Выберите другой день или неделю."})]))
  } else {
    list.append(el('p',{className:'journal-editor-tip muted',text:"Выберите пару, чтобы поставить отметки"}))
    lessons.forEach((lesson,idx)=>{
      const meta = [el('span',{className:'journal-pick-time'},[icon('clock',14),lesson.start+'–'+lesson.end])]
      if(lesson.room) meta.push(el('span',{text:"ауд. "+lesson.room}))
      list.append(el('button',{type:'button',className:'card journal-pick journal-pick-modern',onClick:()=>{
          ctx.state.journal={groupId:group.id,date,lessonId:lesson.id,start:lesson.start,end:lesson.end,subject:lesson.subject}
          ctx.render()
        }},[
          el('span',{className:'journal-pick-n',text:String(idx+1)}),
          el('span',{className:'journal-pick-main'},[el('strong',{text:subjectLabel(lesson.subject)}),el('span',{className:'journal-pick-meta'},meta),lesson.teacher?el('span',{className:'journal-pick-teacher muted',text:lesson.teacher}):null]),
          el('span',{className:'journal-pick-go'},[icon('next',20)]),
        ]))
    })
  }
  content.append(list)
  const box = el('div', { className: 'journal-editor' }, [header, content])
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

function renderStudentDiary(ctx) {
  const wrap = el('div', { className: 'diary' })
  const summary = el('div', { className: 'card diary-summary', text: 'Загружаем оценки…' })
  const body = el('div', { className: 'diary-body' })
  const tabs = [['current', 'Оценки'], ['session', 'Сессия'], ['final', 'Прогноз']]
  let mode = tabs.some(([id]) => id === ctx.state.gradesMode) ? ctx.state.gradesMode : 'current'
  const ownSession = getSession()
  const ownGroupId = ownSession?.homeGroupId || ownSession?.groupId
  const ownToken = getSession()?.token
  let records = []
  let loaded = false
  const filter = el('select', { className: 'diary-period', 'aria-label': 'Период обучения', onChange: () => {
    ctx.state.diaryPeriod = filter.value
    paint()
  } }, [el('option', { value: '', text: 'Все периоды' })])
  const switcher = el('div', { className: 'diary-switch' })
  for (const [id, text] of tabs) {
    switcher.append(el('button', {
      type: 'button', text, 'aria-pressed': String(mode === id),
      onClick: () => {
        if (mode === id) return
        ctx.state.gradesMode = mode = id
        Array.from(switcher.children).forEach((button, i) => button.setAttribute('aria-pressed', String(tabs[i][0] === id)))
        if (loaded) {
          paint()
          if (motionOk() && body.animate && body.getAnimations) {
            body.getAnimations().forEach(animation => animation.cancel())
            body.animate([{ opacity: .65, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }],
              { duration: 190, easing: 'ease-out' })
          }
        }
      },
    }))
  }
  const periodInfo = el('p', { className: 'muted diary-period-info' })
  wrap.append(switcher, periodInfo, filter, summary, body)

  function paint() {
    const period = records.filter(row => !filter.value || termOf(row.date) === filter.value)
    const rows = mode === 'session' ? period.filter(row => row.sessionKind) : period
    const stats = summarizeMarks(rows)
    stats.subjects.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
    const progress = mode === 'session' ? sessionProgress(records,sessionLessonsForGroup(ownGroupId),filter.value,ctx.todayISO(),nowMinutesOfDay()) : null
    const recap = progress && recapButton(progress)
    summary.hidden = !rows.length && !recap
    if (!rows.length) {
      if (recap) summary.replaceChildren(recap)
      body.replaceChildren(el('div', { className: 'card diary-empty' }, [
        el('h3', { text: mode === 'session' ? 'В сессии пока нет записей' : 'В выбранном периоде пока нет записей' }),
        el('p', { className: 'muted', text: mode === 'session' ? 'Здесь появятся отметки сессионных занятий.' : 'Выбери другой период обучения или дождись новых отметок.' }),
      ]))
      return
    }
    summary.replaceChildren(marksSummary(stats, mode === 'final'))
    if (recap) summary.append(recap)
    if (mode === 'session') paintSession(ctx, body, rows, progress)
    else if (mode === 'final') paintFinal(body, stats.subjects)
    else paintDiary(ctx, body, stats.subjects)
  }

  // Повторные переключения работают и без сети. Свежие данные приходят
  // при обновлении панели, как и для остальных разделов «Учёбы».
  listMyMarks().then(rows => {
    if (!wrap.isConnected || (getSession()?.homeGroupId || getSession()?.groupId) !== ownGroupId || getSession()?.token !== ownToken) return
    const group = ownGroupId
    const exams = group ? sessionLessonsForGroup(group) : []
    records = rows.map(row => {
      if ('sessionKind' in row) return row
      const slot = exams.find(l => l.date === row.date && l.start.slice(0, 5) === row.start?.slice(0, 5)
        && l.subject?.trim().toLowerCase() === row.subject?.trim().toLowerCase())
      return { ...row, sessionKind: slot ? slot.kind || 'Сессия' : '' }
    })
    const plan = academicPeriods(ctx.getGroup(group), getSemesterLabel(), ctx.todayISO(), records.map(row => row.date))
    periodInfo.textContent = plan.known
      ? (plan.current ? 'Сейчас ' + plan.current + ' из ' + plan.count + ' семестров' : 'Всего семестров: ' + plan.count)
      : 'Курс и срок обучения группы требуют уточнения'
    for (const term of plan.entries) {
      const option = el('option', { value: term.key, text: term.label })
      option.disabled = term.disabled
      filter.append(option)
    }
    const selected = plan.entries.find(term => term.key === ctx.state.diaryPeriod && !term.disabled)
    filter.value = selected?.key || ''
    ctx.state.diaryPeriod = filter.value
    loaded = true
    paint()
  }).catch(err => {
    wrap.replaceChildren(el('p', { className: 'muted', text: err.message || 'Не удалось загрузить оценки' }))
  })
  return wrap
}

function paintSession(ctx, body, rows, progress) {
  const list = el('div', { className: 'card subject-list' })
  if (progress?.ready && progress.result.subjects >= 2 && !progress.result.absent && progress.result.fives === progress.result.count) {
    body.replaceChildren(el('div', { className: 'diary-honor', text: 'Только пятёрки за сессию · ' + progress.result.count + ' ' + plural(progress.result.count) }), list)
  } else body.replaceChildren(list)
  for (const row of [...rows].sort((a,b) => (b.date + b.start).localeCompare(a.date + a.start))) {
    const grade = Number(row.grade)
    const label = grade >= 2 && grade <= 5 ? row.grade : attendanceShort(row.attendance) || '—'
    list.append(el('div', { className: 'final-row' }, [
      el('div', { className: 'subject-head-main' }, [
        el('span', { className: 'subject-name', text: subjectLabel(row.subject) }),
        el('span', { className: 'subject-meta', text: [row.sessionKind, ctx.formatDateRu(row.date), row.start].filter(Boolean).join(' · ') }),
        row.comment ? el('span', { className: 'subject-mark-comment', text: row.comment }) : null,
      ]),
      el('strong', { className: 'final-badge ' + gradeChipClass(row.grade == null ? null : grade, row.attendance), text: label }),
    ]))
  }
}

function projectedGrade(avg) {
  return Number.isFinite(avg) ? Math.round(avg) : null
}

function plural(n, forms = ['оценка', 'оценки', 'оценок']) {
  const last = n % 10
  if (n % 100 > 10 && n % 100 < 20) return forms[2]
  if (last === 1) return forms[0]
  if (last >= 2 && last <= 4) return forms[1]
  return forms[2]
}

function paintFinal(body, subjects) {
  // Предметы без оценок остаются в конце списка.
  const sorted = [...subjects].sort((a, b) => Number(!a.grades.length) - Number(!b.grades.length))
  const list = el('div', { className: 'card subject-list' })
  for (const { name, average, grades, missed } of sorted) {
    const grade = projectedGrade(average)
    const details = grade ? [`Средний ${scoreText(average)}`, `${grades.length} ${plural(grades.length)}`] : ['Нет оценок']
    if (missed) details.push(`${missed} ${plural(missed, ['пропуск', 'пропуска', 'пропусков'])}`)
    list.append(el('div', { className: 'final-row' }, [
      el('div', { className: 'subject-head-main' }, [
        el('span', { className: 'subject-name', text: subjectLabel(name) }),
        el('span', { className: 'subject-meta', text: details.join(' · ') }),
      ]),
      el('strong', {
        className: 'final-badge ' + gradeChipClass(grade),
        'aria-label': grade ? 'Прогноз ' + grade : 'Нет прогноза',
        text: grade ?? '—',
      }),
    ]))
  }
  body.replaceChildren(
    el('div', { className: 'final-note' }, [
      icon('info', 17),
      el('span', { text: 'Прогноз рассчитан по среднему баллу. Итоговую оценку ставит преподаватель.' }),
    ]),
    list,
  )
}

function subjectHistory(ctx, ordered) {
  const grid = el('div', { className: 'subject-marks' })
  const kinds = {
    absent: 'Пропуск', sick: 'По болезни', duty: 'Наряд', event: 'Мероприятие',
    excused: 'Освобождение', present: 'Присутствие',
  }
  const filter = el('button', { type: 'button', className: 'history-filter', 'aria-pressed': 'false',
    text: 'Только оценки', onClick: () => {
      const only = grid.classList.toggle('grades-only')
      filter.setAttribute('aria-pressed', String(only))
      filter.textContent = only ? 'Показать все записи' : 'Только оценки'
    },
  })
  // Журнал хранит посещаемость отдельно от работ. Предмет уже выбран.
  const lessons = new Map()
  for (const row of [...ordered].reverse()) {
    const key = row.date && row.start ? row.date + 'T' + row.start.slice(0, 5) : row
    if (!lessons.has(key)) lessons.set(key, { slot: row, grades: [], notes: new Set() })
    const lesson = lessons.get(key)
    if (row.grade >= 2 && row.grade <= 5) lesson.grades.push(row)
    else if (row.attendance) lesson.attendance = row.attendance
    if (row.comment) lesson.notes.add(row.comment)
  }
  const slots = [...lessons.values()]
  if (slots.some(l => l.grades.length) && slots.some(l => !l.grades.length)) grid.append(filter)
  for (const { slot, attendance, grades, notes } of slots) {
    const att = attendance || slot.attendance
    const date = slot.date ? ctx.formatDateRu(slot.date.slice(0, 10)) : ''
    const kind = grades.map(g => g.kind).filter(Boolean).join(' · ')
    grid.append(el('div', { className: 'subject-mark-row' + (grades.length ? ' has-grade' : '') }, [
      el('span', { className: 'lesson-badges' }, [
        el('span', {
          className: 'mark-badge ' + gradeChipClass(null, att),
          text: attendanceShort(att) || '·', 'aria-label': kinds[att] || 'Нет отметки',
        }),
        ...grades.map(g => el('span', {
          className: 'mark-badge ' + gradeChipClass(Number(g.grade)), text: String(g.grade),
          title: g.kind || 'Оценка',
        })),
      ]),
      el('span', { className: 'subject-mark-main' }, [
        el('span', { className: 'subject-mark-kind', text: slot.sessionKind || kind || kinds[att] || 'Комментарий' }),
        el('span', { className: 'subject-mark-meta', text: [date, slot.start].filter(Boolean).join(' · ') }),
        ...[...notes].map(text => el('span', { className: 'subject-mark-comment', text })),
      ]),
    ]))
  }
  return grid
}

function paintDiary(ctx, body, subjects) {
  const list = el('div', { className: 'card subject-list' })
  let active
  for (const { name, key, entries, average, grades, missed } of subjects) {
    const ordered = [...entries].sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))
    const recent = ordered.filter(r => Number(r.grade) >= 2 && Number(r.grade) <= 5).slice(-5)
    const meta = el('span', { className: 'subject-meta' })
    if (grades.length) {
      if (grades.length > recent.length) meta.append(el('span', { text: '+' + (grades.length - recent.length) }))
      for (const { grade } of recent) {
        meta.append(el('span', { className: 'mini-grade ' + gradeChipClass(Number(grade)), text: grade }))
      }
    } else {
      meta.append('Нет оценок')
    }
    if (missed) meta.append(el('span', {
      className: 'score-warning',
      text: `${missed} ${plural(missed, ['пропуск', 'пропуска', 'пропусков'])}`,
    }))
    const head = el('button', {
      type: 'button', className: 'subject-head', onClick: haptic,
      'aria-label': [
        subjectLabel(name),
        `${grades.length} ${plural(grades.length)}`,
        `${entries.length} ${plural(entries.length, ['запись', 'записи', 'записей'])}`,
        missed ? `Пропусков ${missed}` : '',
        'Средний балл ' + scoreText(average),
      ].filter(Boolean).join(', '),
    }, [
      el('span', { className: 'subject-head-main' }, [
        el('span', { className: 'subject-name', text: subjectLabel(name) }), meta,
      ]),
      el('span', {
        className: 'subject-avg ' + gradeChipClass(projectedGrade(average)),
        'aria-label': 'Средний балл ' + scoreText(average),
        text: scoreText(average),
      }),
      icon('down', 17),
    ])
    const isOpen = ctx.state.openSubject === key
    const details = disclosure(head, isOpen, () => subjectHistory(ctx, ordered), open => {
      if (open) active?.setOpen(false)
      active = open ? details : null
      ctx.state.openSubject = open ? key : ''
    })
    if (isOpen) active = details
    list.append(el('div', { className: 'subject-card' }, [head, details.body]))
  }
  body.replaceChildren(list)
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
  tools.append(links)
  if (stamp) tools.append(el('p', { className: 'journal-report-stamp', text: stamp }))
  tools.append(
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

function mayManageStudent(student, groupId) {
  const session = getSession()
  if (session?.role === 'admin') return true
  if (student.role === 'teacher') return false
  return canManageRoles(groupId) || (session?.role === 'starosta' && (!student.role || student.role === 'student') &&
    (session.allGroups || session.groupId === groupId))
}

function studentRoles(student, groupId, flash, reload) {
  const session = getSession()
  if (!canManageRoles(groupId) || (student.role === 'teacher' && session.role !== 'admin')) {
    return el('p', { className: 'muted', text: 'Назначить зама можно в разделе «Профиль → Моя группа».' })
  }
  const row = el('div', { className: 'due-quick role-picker' })
  for (const [id, label] of [['student','Студент'], ['starosta','Староста']]) {
    if (id === 'teacher' && session.role !== 'admin') continue
    const active = (student.role || 'student') === id
    row.append(el('button', {
      type: 'button', className: 'chip' + (active ? ' chip-active' : ''), text: label,
      disabled: active,
      onClick: async () => {
        try {
          await setStudentRole(student.id, id, groupId)
          flash(personSurname(student) + ' · ' + label)
          await reload()
        } catch (error) {
          flash(error.message, true)
        }
      },
    }))
  }
  return row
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
    if (open && !mayManageStudent(student, spec.groupId)) {
      row.append(el('p', { className: 'muted', text: 'Код и роль меняет куратор или администратор.' }))
    } else if (open) {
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

      const roleRow = studentRoles(student, spec.groupId, ctx.flash, reload)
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
  let loadEpoch = 0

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
    const epoch = ++loadEpoch
    const requestedGroup = groupId
    loading = true
    error = ''
    paint()
    try {
      const rows = await listStudents(requestedGroup)
      if (epoch !== loadEpoch || groupId !== requestedGroup) return
      students = rows
    } catch (err) {
      if (epoch !== loadEpoch || groupId !== requestedGroup) return
      students = []
      error = err?.message || 'Не удалось загрузить список'
    } finally {
      if (epoch === loadEpoch && groupId === requestedGroup) {
        loading = false
        paint()
        if(canManageRoles(groupId)) void paintGroupCodes();else codesBox.replaceChildren()
      }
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
      list.append(el('div', { className: 'card students-load-error' }, [
        el('strong', { text: 'Не удалось загрузить список студентов' }),
        el('p', { className: 'journal-error', text: error }),
        el('button', { type: 'button', className: 'btn secondary students-retry', text: 'Повторить попытку', onClick: () => { void load() } }),
      ]))
      return
    }
    if (!canManageRoles(groupId) && opts.onOpenStaff) {
      list.append(el('button', {
        type: 'button', className: 'btn secondary manage-deputy', text: 'Назначить зама · Моя группа',
        onClick: () => {
          opts.onOpenStaff()
        },
      }))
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

      if (open && !mayManageStudent(student, groupId)) {
        row.append(el('p', { className: 'muted', text: 'Код и роль меняет куратор или администратор.' }))
      } else if (open) {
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

        const roleRow = studentRoles(student, groupId, flash, load)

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
      el('h3', { className: 'students-archive-title', text: 'Коды командиров группы' }),
      el('p', {
        className: 'muted',
        style: 'margin:0 0 8px;font-size:12.5px',
        text: 'Код командира связан со студентом: один вход, личные оценки и права старосты. При снятии роли код остаётся.',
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

    const gName = el('input', { maxlength: '64', placeholder: 'Фамилия Имя Отчество' })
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
        await load()
      } catch (err) {
        flash(err.message, true)
      }
    })
    codesBox.append(gForm)
  }
  paintHead()
  box.append(head,list,codesBox)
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
