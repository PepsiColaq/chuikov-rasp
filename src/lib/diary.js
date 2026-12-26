import { el } from './security.js'
import { icon } from './mobile-ui.js'

const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : NaN

export function scoreText(value) {
  return Number.isFinite(value) ? value.toFixed(2).replace('.', ',') : '—'
}

// Текущий балл и сводка в профиле учитывают каждую оценку.
// В прогнозе у каждого предмета с оценками одинаковый вес.
export function diarySubjectKey(value) {
  return (String(value || '').normalize('NFC').trim().replace(/\s+/gu, ' ') || 'Предмет').toLocaleLowerCase('ru')
}

export function summarizeMarks(rows) {
  const grouped = new Map()
  for (const row of rows) {
    const name = String(row.subject || '').normalize('NFC').trim().replace(/\s+/gu, ' ') || 'Предмет'
    const key = diarySubjectKey(name)
    if (!grouped.has(key)) grouped.set(key, { name, key, entries: [], grades: [], missed: 0 })
    const subject = grouped.get(key)
    subject.entries.push(row)
    if (row.attendance === 'absent' || row.attendance === 'sick') subject.missed++
    const grade = Number(row.grade)
    if (grade >= 2 && grade <= 5) subject.grades.push(grade)
  }
  const subjects = [...grouped.values()]
  for (const subject of subjects) subject.average = mean(subject.grades)
  const grades = subjects.flatMap(s => s.grades)
  const graded = subjects.filter(s => s.grades.length)
  return {
    subjects,
    count: grades.length,
    average: mean(grades),
    subjectAverage: mean(graded.map(s => s.average)),
    gradedCount: graded.length,
    missed: subjects.reduce((total, s) => total + s.missed, 0),
  }
}

export function marksSummary(stats, final = false) {
  const average = final ? stats.subjectAverage : stats.average
  const progress = Number.isFinite(average) ? average * 20 : 0
  const metric = (name, label, value, warn) => el('div', { className: 'score-metric' }, [
    icon(name, 17), el('span', { text: label }),
    el('strong', { text: value, className: warn ? 'score-warning' : '' }),
  ])
  return el('div', { className: 'score-summary' }, [
    el('div', { className: 'score-average' }, [
      el('strong', { className: 'score-ring', style: '--score:' + progress + '%', text: scoreText(average) }),
      el('span', { text: final ? 'По предметам' : 'Средний балл' }),
    ]),
    el('div', { className: 'score-metrics' }, [
      metric('scores', 'Оценки', stats.count),
      metric('book', 'Предметы', final ? stats.gradedCount : stats.subjects.length),
      metric('missed', 'Пропуски', stats.missed, stats.missed > 0),
    ]),
  ])
}
