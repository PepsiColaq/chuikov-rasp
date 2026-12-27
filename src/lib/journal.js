import { supabase, supabaseConfigured, rpcErrorMessage } from './supabase.js'
import { getSession, sessionCanWriteGroup } from './store.js'

function parseJson(data) {
  let payload = data
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload)
    } catch {
      payload = null
    }
  }
  if (Array.isArray(payload) && payload.length === 1 && !payload[0]?.id && !payload[0]?.studentId) {
    payload = payload[0]
  }
  return payload
}

async function rpc(name, args) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token) throw new Error('Сначала войди')
  const { data, error } = await supabase.rpc(name, args)
  if (error) {
    let msg = rpcErrorMessage(error)
    if (/админ-код/i.test(msg)) msg = 'Такой код уже используется'
    throw new Error(msg)
  }
  return parseJson(data)
}

const journalCapabilityCache = new Map()
const journalCapabilityKey = (session, groupId) => String(session?.token || '') + '|' + groupId
export function hasPersonalDiary(session) {
  return !!session && session.role !== 'admin' && (session.role === 'student' || String(session.studentId || session.codeId || '').startsWith('st_'))
}
export function canGradeGroup(session, groupId) {
  if (!session || !groupId) return false
  if (hasPersonalDiary(session) && !session.allGroups && (session.homeGroupId||session.groupId) !== groupId) return false
  if (sessionCanWriteGroup(session, groupId)) return true
  return !!session.token && journalCapabilityCache.get(journalCapabilityKey(session, groupId))?.allowed === true
}

// A deputy can have a student session. The server remains the source of truth.
export async function resolveJournalEditor(session, groupId) {
  if (!session?.token || !groupId) return false
  if (hasPersonalDiary(session) && !session.allGroups && (session.homeGroupId||session.groupId) !== groupId) return false
  if (sessionCanWriteGroup(session, groupId)) return true
  if (!supabaseConfigured || !supabase) return false
  const key = journalCapabilityKey(session, groupId)
  const cached = journalCapabilityCache.get(key)
  if (cached?.pending) return cached.pending
  if (cached && Date.now() - cached.at < 60000) return cached.allowed
  const pending = supabase.rpc('_group_capability', { p_token: session.token, p_group_id: groupId }).then(({ data, error }) => {
    if (error) throw error
    const capability = String(data || '')
    const allowed = ['admin','curator','starosta','deputy'].includes(capability)
    journalCapabilityCache.set(key, { allowed, capability, at: Date.now() })
    return allowed
  }).catch(() => {
    journalCapabilityCache.delete(key)
    return false
  })
  journalCapabilityCache.set(key, { allowed: cached?.allowed === true, capability: cached?.capability, at: Date.now(), pending })
  return pending
}

export async function listStudents(groupId) {
  const session = getSession()
  const rows = await rpc('rasp_list_students', {
    p_token: session?.token,
    p_group_id: groupId,
  })
  return Array.isArray(rows) ? rows : []
}

// Просмотр расписания другой группы не меняет принадлежность аккаунта.
export function canWriteHomeworkGroup(session, groupId) {
  if (!session || !groupId || (hasPersonalDiary(session) && !session.allGroups && (session.homeGroupId||session.groupId) !== groupId)) return false
  if (sessionCanWriteGroup(session, groupId)) return true
  const cached = journalCapabilityCache.get(journalCapabilityKey(session, groupId))
  return cached?.allowed === true || cached?.capability === 'hw'
}

export async function resolveHomeworkEditor(session, groupId) {
  if (canWriteHomeworkGroup(session, groupId)) return true
  await resolveJournalEditor(session, groupId)
  return canWriteHomeworkGroup(session, groupId)
}

// The selected timetable group may differ from the account's study group.
export function studyGroupTarget(session, selected) {
  if (!session) return selected
  if(session.allGroups && session.role==='starosta') return selected
  if (hasPersonalDiary(session) || ['student', 'starosta', 'deputy'].includes(session.role)) {
    return session.homeGroupId || session.groupId || selected
  }
  if (session.role === 'curator' && !canGradeGroup(session, selected)) {
    return accountGroup(session, selected) || selected
  }
  return selected
}

export function accountGroup(session, selected) {
  if (!session) return ''
  if(session.allGroups && session.role==='starosta') return selected || session.homeGroupId || ''
  if (hasPersonalDiary(session)) return session.homeGroupId || session.groupId || ''
  if (session.role === 'curator') {
    if (selected && sessionCanWriteGroup(session, selected)) return selected
    return session.curatorGroupIds?.[0] || session.groupId || ''
  }
  if (session.role === 'admin' || session.allGroups) return selected
  return session.groupId || ''
}

export function canManageRoles(groupId, session = getSession()) {
  return !!session && ['admin','curator'].includes(session.role) && sessionCanWriteGroup(session, groupId)
}

/**
 * Одногруппники текущего пользователя (только имя и роль).
 * Доступно любому вошедшему — в отличие от listStudents, которая требует прав редактора.
 */
export async function groupmates(groupId) {
  const session = getSession()
  const own = accountGroup(session, groupId)
  if (!own) throw new Error('Войди ещё раз, чтобы определить свою группу.')
  const res = await rpc('rasp_groupmates', {
    p_token: session?.token,
    // У админа и у кода «все группы» в сессии group_id = null, поэтому
    // группу передаём явно — иначе сервер не знает, кого показывать.
    p_group_id: own,
  })
  if ((res?.groupId || res?.groupid) !== own) throw new Error('Не удалось подтвердить группу аккаунта.')
  const me = res?.me || null
  return {
    groupId: res?.groupId || res?.groupid || '',
    groupName: res?.groupName || res?.groupname || '',
    me: me
      ? {
          phone: me.phone || '',
          email: me.email || '',
          telegram: me.telegram || '',
          visible: !!me.visible,
        }
      : null,
    students: Array.isArray(res?.students) ? res.students : [],
  }
}

/** Студент сохраняет свои контакты. Пустые строки допустимы — это «не хочу указывать». */
export async function setMyContacts({ phone = '', email = '', telegram = '', visible = false } = {}) {
  const session = getSession()
  if (!hasPersonalDiary(session) || !(session.homeGroupId||session.groupId)) throw new Error('Войди по личному коду.')
  return rpc('rasp_set_my_contacts', {
    p_token: session?.token,
    p_phone: phone,
    p_email: email,
    p_telegram: telegram,
    p_visible: !!visible,
  })
}

export async function addStudent(groupId, fullName) {
  const session = getSession()
  return rpc('rasp_add_student', {
    p_token: session?.token,
    p_group_id: groupId,
    p_full_name: fullName,
  })
}

export async function setStudentCode(studentId, code) {
  const session = getSession()
  return rpc('rasp_set_student_code', {
    p_token: session?.token,
    p_student_id: studentId,
    p_code: code,
  })
}

/**
 * Убрать студента из группы. Это мягкое удаление: строка остаётся в базе
 * с active = false, оценки и отметки не теряются. Вернуть — restoreStudent.
 */
export async function deleteStudent(studentId) {
  const session = getSession()
  return rpc('rasp_delete_student', {
    p_token: session?.token,
    p_student_id: studentId,
  })
}

/** Вернуть удалённого студента обратно в группу. */
export async function restoreStudent(studentId) {
  const session = getSession()
  return rpc('rasp_set_student_active', {
    p_token: session?.token,
    p_student_id: studentId,
    p_active: true,
  })
}

/** Кого убрали из группы — чтобы можно было вернуть. */
export async function listArchivedStudents(groupId) {
  const session = getSession()
  const rows = await rpc('rasp_list_students_archive', {
    p_token: session?.token,
    p_group_id: groupId,
  })
  return Array.isArray(rows) ? rows : []
}

export async function setOwnStudentCode(code) {
  const session = getSession()
  return rpc('rasp_student_set_own_code', {
    p_token: session?.token,
    p_code: code,
  })
}

export async function listJournalMarks(groupId, dateStr) {
  const session = getSession()
  const rows = await rpc('rasp_journal_marks', {
    p_token: session?.token,
    p_group_id: groupId,
    p_date: dateStr,
  })
  return Array.isArray(rows) ? rows : []
}

export async function upsertMark(row) {
  const session = getSession()
  return rpc('rasp_upsert_mark', {
    p_token: session?.token,
    p_student_id: row.studentId,
    p_date: row.date,
    p_lesson_id: row.lessonId || '',
    p_start: row.start,
    p_end: row.end,
    p_subject: row.subject,
    // undefined = «не трогать», '' = снять отметку. Раньше '' превращалось
    // в 'present', и снять плюс было невозможно.
    p_attendance: row.attendance === undefined ? 'present' : row.attendance || '',
    p_grade: 0,
    p_comment: row.comment || '',
  })
}

/* ── Оценки: несколько на одну пару ─────────────────────────────── */

export const GRADE_KINDS = [
  ['answer', 'ответ'],
  ['test', 'тест'],
  ['independent', 'самост.'],
  ['project', 'проект'],
  ['oral', 'устно'],
  ['other', 'другое'],
]

/** Все оценки пары: [{ id, studentId, value, kind, comment, author }] */
export async function listLessonGrades(groupId, date, start, end) {
  const session = getSession()
  const rows = await rpc('rasp_lesson_grades', {
    p_token: session?.token,
    p_group_id: groupId,
    p_date: date,
    p_start: start,
    p_end: end,
  })
  return Array.isArray(rows) ? rows : []
}

export async function addGrade(row) {
  const session = getSession()
  return rpc('rasp_add_grade', {
    p_token: session?.token,
    p_student_id: row.studentId,
    p_date: row.date,
    p_lesson_id: row.lessonId || '',
    p_start: row.start,
    p_end: row.end,
    p_subject: row.subject,
    p_value: Number(row.value),
    p_kind: row.kind || 'answer',
    p_comment: row.comment || '',
  })
}

export async function deleteGrade(gradeId) {
  const session = getSession()
  return rpc('rasp_delete_grade', {
    p_token: session?.token,
    p_grade_id: gradeId,
  })
}

/* ── Построение: явка и отмена ──────────────────────────────────── */

/** { cancelled, note, canEdit, marks: [{ studentId, attendance, comment }] } */
export async function getFormationDay(groupId, date) {
  const session = getSession()
  if (!session?.token) return { cancelled: false, note: '', canEdit: false, marks: [] }
  const data = await rpc('rasp_formation_day', {
    p_token: session?.token,
    p_group_id: groupId,
    p_date: date,
  })
  const payload = data || {}
  return {
    cancelled: payload.cancelled === true,
    note: payload.note || '',
    canEdit: payload.canEdit === true,
    marks: Array.isArray(payload.marks) ? payload.marks : [],
  }
}

export async function setFormationCancelled(groupId, date, cancelled, note = '') {
  const session = getSession()
  return rpc('rasp_set_formation_cancelled', {
    p_token: session?.token,
    p_group_id: groupId,
    p_date: date,
    p_cancelled: !!cancelled,
    p_note: note || '',
  })
}

export async function setFormationMark(studentId, date, attendance, comment = '') {
  const session = getSession()
  return rpc('rasp_set_formation_mark', {
    p_token: session?.token,
    p_student_id: studentId,
    p_date: date,
    p_attendance: attendance || '',
    p_comment: comment || '',
  })
}

/**
 * Автоотметка «н» на построении. Сервер сам проверяет: включён ли режим,
 * наступило ли время (первая пара − N минут), сегодняшняя ли дата, есть ли
 * право записи. Клиент вызывает это при открытии расхода и по таймеру.
 * @returns {Promise<{filled:number, skipped:string}>}
 */
export async function formationAutofill(groupId, date) {
  const session = getSession()
  if (!session?.token) return { filled: 0, skipped: 'no_session' }
  try {
    const data = await rpc('rasp_formation_autofill', {
      p_token: session?.token,
      p_group_id: groupId,
      p_date: date,
    })
    const payload = data && typeof data === 'object' ? data : {}
    return { filled: Number(payload.filled || 0), skipped: String(payload.skipped || '') }
  } catch (err) {
    // Нет миграции v150 или нет прав — это не повод ломать экран расхода.
    return { filled: 0, skipped: 'error', error: err?.message || '' }
  }
}

export async function listMyMarks() {
  const session = getSession()
  const rows = await rpc('rasp_my_marks', { p_token: session?.token })
  return Array.isArray(rows) ? rows : []
}

/* ── Делегированные роли в группе ─────────────────────────────── */

/** { me, deputyLimit, deputies, hwEditors } — кто я и кого назначили. */
export async function staffList(groupId) {
  const session = getSession()
  if (!groupId || accountGroup(session, groupId) !== groupId) throw new Error('Открой свою группу.')
  const data = await rpc('rasp_staff_list', { p_token: session?.token, p_group_id: groupId })
  const payload = data || {}
  return {
    me: String(payload.me || 'student'),
    canAssignStarosta: payload.canAssignStarosta === true,
    starostaGrantRemaining: payload.starostaGrantRemaining ?? null,
    students: Array.isArray(payload.students) ? payload.students : [],
    deputyLimit: Number(payload.deputyLimit || 4),
    deputies: Array.isArray(payload.deputies) ? payload.deputies : [],
    hwEditors: Array.isArray(payload.hwEditors) ? payload.hwEditors : [],
    newsEditors: Array.isArray(payload.newsEditors) ? payload.newsEditors : [],
  }
}

/** Включить/выключить роль. kind: 'deputy' | 'hw' | 'news'. */
export async function staffSet(groupId, studentId, kind, on = true) {
  const session = getSession()
  if (!groupId || groupId !== accountGroup(session, groupId)) throw new Error('Открой свою группу.')
  if (kind === 'deputy' && on && String(session?.codeId) === String(studentId)) throw new Error('Выбери другого студента.')
  const data = await rpc('rasp_staff_set', {
    p_token: session?.token,
    p_group_id: groupId,
    p_student_id: studentId,
    p_kind: kind,
    p_on: !!on,
  })
  const payload = data || {}
  return {
    me: String(payload.me || 'student'),
    canAssignStarosta: payload.canAssignStarosta === true,
    starostaGrantRemaining: payload.starostaGrantRemaining ?? null,
    students: Array.isArray(payload.students) ? payload.students : [],
    deputyLimit: Number(payload.deputyLimit || 4),
    deputies: Array.isArray(payload.deputies) ? payload.deputies : [],
    hwEditors: Array.isArray(payload.hwEditors) ? payload.hwEditors : [],
    newsEditors: Array.isArray(payload.newsEditors) ? payload.newsEditors : [],
  }
}
/* ── Роли и дополнительные админы ──────────────────────────────── */

/** Поставить роль студенту: 'student' | 'starosta' | 'teacher'. */
export async function setStudentRole(studentId, role, groupId) {
  const session = getSession()
  if (!canManageRoles(groupId, session) && role !== 'starosta') throw new Error('Основные роли меняет куратор или администратор.')
  if (role === 'starosta' && !canManageRoles(groupId, session) && accountGroup(session, groupId) !== groupId) throw new Error('Открой свою группу.')
  return rpc('rasp_set_student_role', {
    p_token: session?.token,
    p_student_id: studentId,
    p_role: role,
  })
}

/** { main: 'Имя', extra: [{ id, label, code, active, createdAt }] } */
export async function listAdmins() {
  const session = getSession()
  const data = await rpc('rasp_list_admins', { p_token: session?.token })
  const payload = data || {}
  return {
    main: payload.main || 'Админ',
    extra: Array.isArray(payload.extra) ? payload.extra : [],
  }
}

export async function addAdmin(code, label) {
  const session = getSession()
  return rpc('rasp_add_admin', {
    p_token: session?.token,
    p_code: code,
    p_label: label,
  })
}

export async function revokeAdmin(adminId) {
  const session = getSession()
  return rpc('rasp_revoke_admin', {
    p_token: session?.token,
    p_admin_id: adminId,
  })
}

/* ── Кураторы: назначает админ, куратор ведёт старост и права ────── */

/** [{ id, groupId, groupName, label, code, active, createdAt }] */
export async function curatorsList() {
  const session = getSession()
  const rows = await rpc('rasp_curators_list', { p_token: session?.token })
  return Array.isArray(rows) ? rows : []
}

/** p_group_id = null → куратор всех групп. */
export async function curatorCreate(groupId, label, code) {
  const session = getSession()
  return rpc('rasp_curator_create', {
    p_token: session?.token,
    p_group_id: groupId || null,
    p_label: label,
    p_code: code,
  })
}

export async function curatorRevoke(id) {
  const session = getSession()
  return rpc('rasp_curator_revoke', { p_token: session?.token, p_id: id })
}

/** Назначить студента старостой группы (куратор или админ). */
export async function setStarosta(groupId, studentId) {
  const session = getSession()
  return rpc('rasp_set_starosta', {
    p_token: session?.token,
    p_group_id: groupId,
    p_student_id: studentId,
  })
}

export function newStudentCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const buf = new Uint8Array(10)
  crypto.getRandomValues(buf)
  let out = ''
  for (const b of buf) out += alphabet[b % alphabet.length]
  return out
}

const ATT_SHORT = {
  present: '+',
  absent: 'н',
  sick: 'б',
  duty: 'наряд',
  event: 'мп',
  excused: 'отп',
}

export function attendanceShort(att) {
  return ATT_SHORT[att] || ''
}

/** Текст расхода, как на сайте посещаемости: без оценок. */
export function buildJournalReport(groupName, people) {
  const onList = people.length
  const event = people.filter((p) => p.attendance === 'event')
  const duty = people.filter((p) => p.attendance === 'duty')
  const absent = people.filter((p) =>
    ['absent', 'sick', 'excused'].includes(p.attendance),
  )
  const present = people.filter((p) => p.attendance === 'present')
  const unmarked = people.filter((p) => !p.attendance)
  const lines = [`Расход группы ${groupName}:`, `По списку: ${onList}`, `На лицо: ${present.length}`]
  if (unmarked.length) lines.push(`Не отмечены: ${unmarked.length}`)
  if (absent.length) {
    lines.push(`Отсутствуют: ${absent.length}`)
    for (const p of absent) {
      const reason = (p.comment || '').trim()
      const tag = p.attendance === 'sick' ? 'б' : p.attendance === 'excused' ? 'отп' : 'н'
      lines.push(reason ? `${p.surname} (${tag}, ${reason})` : `${p.surname} (${tag})`)
    }
  } else {
    lines.push('Отсутствуют: 0')
  }
  lines.push('', `Мероприятие: ${event.length}`)
  for (const p of event) lines.push(p.surname)
  lines.push('', `Наряд: ${duty.length}`)
  for (const p of duty) lines.push(p.surname)
  return lines.join('\n').trimEnd()
}
