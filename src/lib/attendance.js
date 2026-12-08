// Явка студента по дням — для точек в календаре.
//
// Данные берутся из того же запроса, что и дневник (rasp_my_marks): он уже
// возвращает все отметки студента с датами. Отдельного «дай мне месяц»
// в базе нет, поэтому грузим один раз и запоминаем.
//
// Важно: точки персональные. У админа и у старосты без своего кода отметок
// нет — функция вернёт пусто, и календарь просто не нарисует точки.

import { listMyMarks } from './journal.js'
import { getSession } from './store.js'

// Кэш живёт до перезагрузки страницы. Отметки меняются редко, а листать
// месяцы туда-сюда можно долго — без кэша каждый клик бил бы в базу.
let cache = null
let pending = null

/** Сбрасывается, когда в журнале что-то поменяли. */
export function resetAttendanceCache() {
  cache = null
  pending = null
}

/** Есть ли у текущей сессии свой дневник (студент или староста-студент). */
function hasOwnJournal(session) {
  if (!session) return false
  return session.role === 'student' || String(session.codeId || '').startsWith('st_')
}

/**
 * { '2026-12-08': { present: 3, absent: 1, total: 4 } }
 *
 * present — был хотя бы на одной паре;
 * absent  — только пропуски (точка будет кольцом, а не заливкой).
 */
export async function loadAttendanceByDate() {
  if (cache) return cache
  if (pending) return pending

  const session = getSession()
  if (!hasOwnJournal(session)) {
    cache = new Map()
    return cache
  }

  pending = listMyMarks()
    .then((rows) => {
      const byDate = new Map()
      for (const row of Array.isArray(rows) ? rows : []) {
        const date = String(row?.date || '').slice(0, 10)
        if (!date) continue
        const bucket = byDate.get(date) || { present: 0, absent: 0, total: 0 }
        const att = String(row.attendance || '')
        // Оценка в журнале всегда означает, что человек был на паре:
        // SQL собирает её как 'present'. Поэтому считаем и по grade.
        const hasGrade = row.grade !== null && row.grade !== undefined && row.grade !== ''
        if (att === 'present' || hasGrade) bucket.present += 1
        else if (att === 'absent' || att === 'sick' || att === 'excused') bucket.absent += 1
        bucket.total += 1
        byDate.set(date, bucket)
      }
      cache = byDate
      return cache
    })
    .catch(() => {
      // Сбой дневника не должен ломать календарь — просто без точек.
      cache = new Map()
      return cache
    })
    .finally(() => {
      pending = null
    })

  return pending
}

/** Синхронный доступ к уже загруженным данным (для перерисовки без ожидания). */
export function attendanceSnapshot() {
  return cache || new Map()
}
