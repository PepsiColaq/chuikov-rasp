import {
  hashAccessCode,
  timingSafeEqual,
  sanitizeText,
  LIMITS,
  checkRateLimit,
  registerFailedAttempt,
  clearRateLimit,
} from './security.js'
import {
  CODE_HASHES,
  SEMESTER_LABEL,
  SCHEDULE_GROUPS,
  SCHEDULE_LESSONS,
  facultyFromName,
} from '../data/seed.js'
import TEACHERS_FULL from '../data/teachers-full.json'
import {
  supabase,
  supabaseConfigured,
  rpcErrorMessage,
  withTimeout,
  toDirectStorageUrl,
} from './supabase.js'

const STORAGE_KEY = 'rasp_db_v4'
const DB_VERSION = 4
const OFFLINE_SNAP_KEY = 'rasp_offline_snap_v1'
const SESSION_KEY = 'rasp_session_v3'
const SESSION_LEGACY_KEY = 'rasp_session_v2'
const CODE_SALT = 'chuikov-rasp-v1'
/** «Вечная» сессия (клиент). Сервер: access_rooms_bans_session.sql → 100 years */
const SESSION_MS = 100 * 365 * 24 * 60 * 60 * 1000
const LOCAL_BAN_KEY = 'rasp_device_ban_v1'

const OFFLINE_MSG =
  'Сейчас нет интернета на телефоне — показаны сохранённые данные. Когда сеть появится, ДЗ и замены обновятся сами.'
const UPDATING_MSG = 'Обновляем данные…'

function networkLooksOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

function saveOfflineSnap(data) {
  if (!data?.groups?.length) return
  try {
    let prev = null
    if (!Array.isArray(data.news) || !Array.isArray(data.programs)) {
      try {
        prev = JSON.parse(localStorage.getItem(OFFLINE_SNAP_KEY) || 'null')
      } catch {
        prev = null
      }
    }
    const news = Array.isArray(data.news) ? data.news : Array.isArray(prev?.news) ? prev.news : []
    const programs = Array.isArray(data.programs)
      ? data.programs
      : Array.isArray(prev?.programs)
        ? prev.programs
        : []
    localStorage.setItem(
      OFFLINE_SNAP_KEY,
      JSON.stringify({
        version: DB_VERSION,
        savedAt: Date.now(),
        semesterLabel: data.semesterLabel,
        siteEnabled: data.siteEnabled !== false,
        closedMessage: data.closedMessage || '',
        winterSnowEnabled: data.winterSnowEnabled === true,
        winterGarlandEnabled: data.winterGarlandEnabled === true,
        homeNoLessonsText: data.homeNoLessonsText || '',
        homeNoLessonsUntil: data.homeNoLessonsUntil || '',
        formationAutofill: !!data.formationAutofill,
        formationAutofillMinutes: data.formationAutofillMinutes ?? 15,
        formationAutofillNeedsMarks: data.formationAutofillNeedsMarks !== false,
        formationFaculties: data.formationFaculties || [],
        sessionStart: data.sessionStart || '',
        sessionEnd: data.sessionEnd || '',
        sessionLabel: data.sessionLabel || '',
        groups: data.groups,
        lessons: data.lessons,
        sessionLessons: data.sessionLessons || [],
        homework: data.homework,
        overrides: data.overrides,
        news,
        programs,
      }),
    )
  } catch {
    /* quota */
  }
}

function loadOfflineSnap() {
  try {
    const raw = JSON.parse(localStorage.getItem(OFFLINE_SNAP_KEY) || 'null')
    if (!raw || !raw.groups?.length) return null
    return {
      version: DB_VERSION,
      semesterLabel: raw.semesterLabel || '',
      siteEnabled: raw.siteEnabled !== false,
      closedMessage: raw.closedMessage || '',
      winterSnowEnabled: raw.winterSnowEnabled === true,
      winterGarlandEnabled: raw.winterGarlandEnabled === true,
      homeNoLessonsText: raw.homeNoLessonsText || '',
      homeNoLessonsUntil: raw.homeNoLessonsUntil || '',
      formationAutofill: !!raw.formationAutofill,
      formationAutofillMinutes: raw.formationAutofillMinutes ?? 15,
      formationAutofillNeedsMarks: raw.formationAutofillNeedsMarks !== false,
      formationFaculties: Array.isArray(raw.formationFaculties) ? raw.formationFaculties : [],
      sessionStart: raw.sessionStart || '',
      sessionEnd: raw.sessionEnd || '',
      sessionLabel: raw.sessionLabel || '',
      adminCodeHash: '',
      groups: raw.groups,
      lessons: raw.lessons || [],
      sessionLessons: Array.isArray(raw.sessionLessons) ? raw.sessionLessons : [],
      homework: raw.homework || [],
      overrides: raw.overrides || [],
      news: raw.news || [],
      programs: raw.programs || [],
      audit: [],
      remote: false,
      offline: true,
      connectionError: OFFLINE_MSG,
      savedAt: raw.savedAt,
    }
  } catch {
    return null
  }
}

const DEFAULT_SETTINGS = {
  winterSnowEnabled: false,
  winterGarlandEnabled: false,
  homeNoLessonsText: '',
  homeNoLessonsUntil: '',
  formationAutofill: false,
  formationAutofillMinutes: 15,
  formationAutofillNeedsMarks: true,
  formationFaculties: ['ПД', 'МЧС'],
  sessionStart: '',
  sessionEnd: '',
  sessionLabel: '',
}

/** Ответ RPC может прийти строкой, массивом из одной строки или с lower-case ключами. */
function parseMetaPayload(data) {
  let meta = data
  if (typeof meta === 'string') {
    try {
      meta = JSON.parse(meta)
    } catch {
      meta = null
    }
  }
  if (Array.isArray(meta)) meta = meta[0] || null
  return meta && typeof meta === 'object' ? meta : null
}

function pickMeta(meta, camel, lower, fallback) {
  if (!meta) return fallback
  if (meta[camel] !== undefined && meta[camel] !== null) return meta[camel]
  const lc = meta[lower] ?? meta[lower.toLowerCase()]
  return lc === undefined || lc === null ? fallback : lc
}

function settingsFromMeta(meta, base = DEFAULT_SETTINGS) {
  const out = { ...base }
  if (!meta) return out
  const snow = pickMeta(meta, 'winterSnowEnabled', 'wintersnowenabled', out.winterSnowEnabled)
  out.winterSnowEnabled = snow === true || snow === 'true'
  const garland = pickMeta(meta, 'winterGarlandEnabled', 'wintergarlandenabled', out.winterGarlandEnabled)
  out.winterGarlandEnabled = garland === true || garland === 'true'
  const text = pickMeta(meta, 'homeNoLessonsText', 'homenolessonstext', out.homeNoLessonsText)
  out.homeNoLessonsText = typeof text === 'string' ? text : ''
  const until = pickMeta(meta, 'homeNoLessonsUntil', 'homenolessonsuntil', out.homeNoLessonsUntil)
  out.homeNoLessonsUntil = typeof until === 'string' ? until : ''
  const auto = pickMeta(meta, 'formationAutofill', 'formationautofill', out.formationAutofill)
  out.formationAutofill = auto === true || auto === 'true'
  const mins = Number(pickMeta(meta, 'formationAutofillMinutes', 'formationautofillminutes', out.formationAutofillMinutes))
  out.formationAutofillMinutes = Number.isFinite(mins) ? Math.max(0, Math.min(120, mins)) : 15
  const need = pickMeta(meta, 'formationAutofillNeedsMarks', 'formationautofillneedsmarks', out.formationAutofillNeedsMarks)
  out.formationAutofillNeedsMarks = need !== false && need !== 'false'
  const facs = pickMeta(meta, 'formationFaculties', 'formationfaculties', out.formationFaculties)
  out.formationFaculties = Array.isArray(facs) && facs.length
    ? facs.map((x) => String(x || '').trim().toUpperCase()).filter(Boolean)
    : [...DEFAULT_SETTINGS.formationFaculties]
  const start = pickMeta(meta, 'sessionStart', 'sessionstart', out.sessionStart)
  out.sessionStart = typeof start === 'string' ? start : ''
  const end = pickMeta(meta, 'sessionEnd', 'sessionend', out.sessionEnd)
  out.sessionEnd = typeof end === 'string' ? end : ''
  const label = pickMeta(meta, 'sessionLabel', 'sessionlabel', out.sessionLabel)
  out.sessionLabel = typeof label === 'string' ? label : ''
  return out
}

function readSessionRaw() {
  try {
    const cur = localStorage.getItem(SESSION_KEY)
    if (cur) return cur
    const legacy = sessionStorage.getItem(SESSION_LEGACY_KEY) || localStorage.getItem(SESSION_LEGACY_KEY)
    if (legacy) {
      localStorage.setItem(SESSION_KEY, legacy)
      try {
        sessionStorage.removeItem(SESSION_LEGACY_KEY)
        localStorage.removeItem(SESSION_LEGACY_KEY)
      } catch {
        /* ignore */
      }
      return legacy
    }
  } catch {
    /* ignore */
  }
  return null
}

function writeSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session))
  try {
    sessionStorage.removeItem(SESSION_LEGACY_KEY)
  } catch {
    /* ignore */
  }
}

function clearSessionStorage() {
  try {
    localStorage.removeItem(SESSION_KEY)
    localStorage.removeItem(SESSION_LEGACY_KEY)
    sessionStorage.removeItem(SESSION_KEY)
    sessionStorage.removeItem(SESSION_LEGACY_KEY)
  } catch {
    /* ignore */
  }
}

/** Раньше был broadcast через Realtime WS — через прокси рвался и лагал. Синк = опрос. */
export function startPeersChannel() {
  return null
}

export async function notifyPeers() {
  /* no-op: poll подхватит */
}

function uid(prefix = 'id') {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`
}

const ALLOWED_FILE_EXT = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif',
  'mp4', 'webm', 'mov', 'm4v',
  'pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'txt', 'rtf', 'odt', 'odp',
])

const ALLOWED_MIME = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/jpg',
  'video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'application/rtf',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.presentation',
])

const MIME_BY_EXT = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
  odp: 'application/vnd.oasis.opendocument.presentation',
}

function normalizeAttachments(raw, legacyImages = []) {
  const out = []
  const seen = new Set()
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const url = typeof item.url === 'string' ? item.url : ''
      if (!url.startsWith('https://') && !url.startsWith('http://')) continue
      if (seen.has(url)) continue
      seen.add(url)
      out.push({
        url,
        name: sanitizeText(item.name || 'файл', 120) || 'файл',
        mime: sanitizeText(item.mime || '', 120),
      })
    }
  }
  // Раньше images игнорировались, если attachments не пустой — из‑за этого
  // в сетке могло быть 4 превью (часть из кэша/images), а в lightbox 3.
  if (Array.isArray(legacyImages)) {
    for (const url of legacyImages) {
      if (typeof url !== 'string') continue
      if (!url.startsWith('https://') && !url.startsWith('http://')) continue
      if (seen.has(url)) continue
      seen.add(url)
      out.push({ url, name: 'фото', mime: 'image/jpeg' })
    }
  }
  return out.slice(0, 8)
}

export function groupIdFromName(name) {
  return `g_${name.replace(/[^a-zA-Z0-9а-яА-ЯёЁ]+/gi, '_').toLowerCase()}`
}

function lessonId(groupId, l, i) {
  const sub = String(l.subject || '')
    .replace(/[^a-zA-Z0-9а-яА-ЯёЁ]+/gi, '_')
    .slice(0, 40)
  return `${groupId}_${l.day}_${String(l.start).replace(':', '')}_${i}_${sub}`.slice(0, 120)
}

function buildLocalSeed() {
  const groups = []
  const lessons = []
  for (const name of SCHEDULE_GROUPS) {
    const id = groupIdFromName(name)
    groups.push({
      id,
      name,
      faculty: facultyFromName(name),
      active: true,
      starostaCodeHash: CODE_HASHES.groups[name],
    })
    const rows = SCHEDULE_LESSONS[name] || []
    rows.forEach((l, i) => {
      lessons.push({
        id: lessonId(id, l, i),
        groupId: id,
        day: Number(l.day),
        start: l.start,
        end: l.end,
        subject: l.subject,
        teacher: l.teacher || '',
        room: l.room || '',
        remote: !!l.remote,
        weekType: l.weekType || 'every',
        pair: l.pair || null,
      })
    })
  }
  return {
    version: DB_VERSION,
    semesterLabel: SEMESTER_LABEL,
    // Admin code never shipped for offline brute-force; remote login uses server.
    adminCodeHash: '',
    siteEnabled: true,
    winterSnowEnabled: false,
    winterGarlandEnabled: false,
    closedMessage: '',
    homeNoLessonsText: '',
    homeNoLessonsUntil: '',
    formationAutofill: false,
    formationAutofillMinutes: 15,
    formationAutofillNeedsMarks: true,
    formationFaculties: ['ПД', 'МЧС'],
    sessionStart: '',
    sessionEnd: '',
    sessionLabel: '',
    groups,
    lessons,
    sessionLessons: [],
    overrides: [],
    homework: [],
    news: [],
    programs: [],
    audit: [],
    remote: false,
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function loadFromSupabase() {
  // Пары всегда из seed (уже в телефоне). С сервера — только группы + ДЗ + замены + сессия.
  const seed = buildLocalSeed()

  // Группы не обязательны с сервера: при сбое берём seed
  let groups = seed.groups.map((g) => ({
    id: g.id,
    name: g.name,
    faculty: g.faculty || '',
    active: true,
    starostaCodeHash: '',
  }))
  let semesterLabel = SEMESTER_LABEL
  // Optimistic: не показываем «сайт выключен», пока сервер явно не сказал false.
  // Иначе при медленной сети/прокси мигает заглушка и админ-баннер.
  let siteEnabled = true
  let closedMessage = 'Сайт временно закрыт. Зайдите позже.'
  let settings = { ...DEFAULT_SETTINGS }

  // Сначала — что уже лежит на телефоне: если сеть моргнёт, главная не «прыгнет».
  try {
    const snap = loadOfflineSnap()
    if (snap) {
      if (typeof snap.siteEnabled === 'boolean') siteEnabled = snap.siteEnabled !== false
      settings = settingsFromMeta(
        {
          winterSnowEnabled: snap.winterSnowEnabled,
          winterGarlandEnabled: snap.winterGarlandEnabled,
          homeNoLessonsText: snap.homeNoLessonsText,
          homeNoLessonsUntil: snap.homeNoLessonsUntil,
          formationAutofill: snap.formationAutofill,
          formationAutofillMinutes: snap.formationAutofillMinutes,
          formationAutofillNeedsMarks: snap.formationAutofillNeedsMarks,
          formationFaculties: snap.formationFaculties,
          sessionStart: snap.sessionStart,
          sessionEnd: snap.sessionEnd,
          sessionLabel: snap.sessionLabel,
        },
        settings,
      )
    }
  } catch {
    /* ignore */
  }

  try {
    const [metaRes, groupsRes] = await withTimeout(
      Promise.all([
        supabase.rpc('rasp_public_meta'),
        supabase.from('groups').select('id,name,faculty,active').eq('active', true),
      ]),
      10000,
      'групп',
    )
    if (!groupsRes.error && groupsRes.data?.length) {
      groups = groupsRes.data.map((g) => ({
        id: g.id,
        name: g.name,
        faculty: g.faculty || '',
        active: g.active,
        starostaCodeHash: '',
      }))
    }
    const meta = parseMetaPayload(metaRes.data)
    if (meta?.semesterLabel) semesterLabel = meta.semesterLabel
    if (meta && typeof meta.siteEnabled === 'boolean') siteEnabled = meta.siteEnabled
    else if (meta && typeof meta.siteenabled === 'boolean') siteEnabled = meta.siteenabled
    if (meta?.closedMessage || meta?.closedmessage) {
      closedMessage = meta.closedMessage || meta.closedmessage
    }
    // Если SQL-миграция ещё не выполнена, ключей не будет — останутся дефолты.
    settings = settingsFromMeta(meta, settings)
  } catch {
    /* seed groups OK */
  }

  const groupIds = new Set(groups.map((g) => g.id))
  const lessons = seed.lessons.filter((l) => groupIds.has(l.groupId))

  let homework = []
  let overrides = []
  let sessionLessons = []
  try {
    const [hwRes, ovrRes, sessRes] = await withTimeout(
      Promise.all([
        supabase
          .from('homework')
          .select('*')
          .order('created_at', { ascending: false }),
        supabase.from('overrides').select('id,group_id,lesson_id,on_date,type,new_room,new_subject,note'),
        supabase
          .from('session_lessons')
          .select('id,group_id,on_date,start_time,end_time,subject,teacher,room,kind,remote,batch_id')
          .order('on_date', { ascending: true }),
      ]),
      12000,
      'ДЗ',
    )
    if (!hwRes.error) {
      homework = (hwRes.data || []).map((h) => mapHomeworkRow(h))
    }
    if (!ovrRes.error) {
      overrides = (ovrRes.data || []).map((o) => ({
        id: o.id,
        groupId: o.group_id,
        lessonId: o.lesson_id,
        date: o.on_date,
        type: o.type,
        newRoom: o.new_room || '',
        newSubject: o.new_subject || '',
        note: o.note || '',
      }))
    }
    if (!sessRes.error) {
      sessionLessons = (sessRes.data || []).map(mapSessionRow)
    }
  } catch {
    const snap = loadOfflineSnap()
    homework = snap?.homework || []
    overrides = snap?.overrides || []
    sessionLessons = snap?.sessi…135389 tokens truncated…         ? 'Пока пусто — отметь ниже, что взять с собой.'
                : 'Пока пусто — добавь ДЗ ниже.'
              : isSessionLesson
                ? 'Что принести — пока не отмечено.'
                : 'Домашнее задание не задано.',
          }),
      editor ? renderAddHwInline(groupId, lesson) : null,
    ])
    const details = disclosure(toggle, expanded, build, (open) => {
      if (open) state.expandedHw.add(lesson.id)
      else state.expandedHw.delete(lesson.id)
    })
    details.body.dataset.hwBody = String(lesson.id)
    kids.push(toggle, details.body)
  }

  return el(
    'article',
    {
      dataset: { start: lesson.start, end: lesson.end || '' },
      className: `lesson${view.cancelled ? ' cancelled' : ''}${ov ? ' has-override' : ''}${
        isLive ? ' is-live' : ''
      }`,
    },
    kids,
  )
}

export function isFormationSkipHw(h) {
  return h && h.subject === FORMATION_SKIP_SUBJECT
}

export function isLessonInPerson(lesson, view) {
  if (!lesson || view?.cancelled) return false
  if (lesson.remote) return false
  return true
}

/** Факультет группы: поле faculty, а если оно пустое — по названию. */
export function facultyOfGroup(group) {
  const raw = String(group?.faculty || '').trim().toUpperCase()
  if (raw) return raw
  return String(facultyFromName(group?.name || '')).toUpperCase()
}

/**
 * Есть ли у группы построение.
 * Список факультетов приходит из настроек сайта: по умолчанию ПД и МЧС.
 * Сравниваем и по факультету, и по названию — в базе faculty бывает пустым.
 */
export function groupHasFormation(group) {
  if (!group) return false
  const settings = getAppSettings()
  const allowed = (settings.formationFaculties || []).map((x) => String(x).toUpperCase())
  if (!allowed.length) return false
  const byField = String(group.faculty || '').toUpperCase()
  if (byField && allowed.includes(byField)) return true
  const name = String(group.name || '').toUpperCase()
  return allowed.some((f) => f && name.includes(f))
}

function formationLeadMinutes() {
  const settings = getAppSettings()
  const raw = Number(settings.formationAutofillMinutes)
  return Number.isFinite(raw) ? Math.max(0, Math.min(120, raw)) : 15
}

/** Построение: за несколько минут до первой очной (не отменённой) пары — и в семестре, и в сессию. */
export function resolveFormation(groupId, dateStr, lessons) {
  const group = getGroup(groupId)
  if (!groupHasFormation(group)) {
    return { show: false, reason: 'faculty' }
  }
  const overs = getOverridesForDate(groupId, dateStr)
  const inPerson = (lessons || []).filter((l) => {
    const ov = overs.find((o) => o.lessonId === l.id)
    return isLessonInPerson(l, resolveLesson(l, ov))
  })
  if (!inPerson.length) {
    return { show: false, reason: 'no_campus' }
  }
  const lead = formationLeadMinutes()
  const anchor = inPerson[0]
  const day = getLoadedFormationDay(groupId, dateStr)
  return {
    show: true,
    // Отмену подтягиваем из formation_days асинхронно (см. state.formationDay).
    skipped: !!day?.cancelled,
    note: day?.note || '',
    anchorStart: anchor.start,
    formStart: subtractMinutes(anchor.start, lead),
    anchorSubject: anchor.subject,
    leadMinutes: lead,
  }
}

export function renderFormationCard(groupId, dateStr, formation) {
  if (!formation?.show || !formation.formStart) return null
  const editable = canGradeGroup(getSession(), groupId)

  const toggle = async (cancelled) => {
    const token = getSession()?.token || ''
    const key = `${groupId}|${dateStr}`
    try {
      const res = await setFormationCancelled(groupId, dateStr, cancelled, '')
      // An old response must not overwrite a newly selected day or session.
      const current = formationLoadKey === key && formationLoadToken === token &&
        (getSession()?.token || '') === token
      if (current) {
        ++formationLoadVersion
        state.formationDay = { cancelled: !!res?.cancelled, note: '', canEdit: true, marks: [] }
      }
      flash(cancelled ? 'Построение отменено на этот день' : 'Построение снова в расписании')
      if (current) render({ force: true })
    } catch (err) {
      flash(err.message, true)
    }
  }

  if (formation.skipped) {
    return el('article', { className: 'lesson lesson-formation cancelled' }, [
      el('div', { className: 'lesson-top' }, [
        el('div', {}, [
          el('p', { className: 'lesson-subject', text: 'Построение' }),
          el('div', { className: 'lesson-meta' }, [
            el('span', { className: 'badge warn', text: 'не будет' }),
            textNode(' · отменено на этот день'),
          ]),
        ]),
        el('div', { className: 'lesson-time', text: '—' }),
      ]),
      editable
        ? el('button', {
            type: 'button',
            className: 'btn secondary',
            style: 'margin-top:10px',
            text: 'Вернуть построение',
            onClick: () => void toggle(false),
          })
        : null,
    ])
  }

  return el('article', { className: 'lesson lesson-formation' }, [
    el('div', { className: 'lesson-top' }, [
      el('div', {}, [
        el('p', { className: 'lesson-subject', text: 'Построение' }),
        el('div', {
          className: 'lesson-meta',
          text: `плац · за ${formation.leadMinutes ?? 15} мин до первой очной пары (${formation.anchorStart})`,
        }),
      ]),
      el('div', { className: 'lesson-time', text: formation.formStart }),
    ]),
    editable
      ? el('div', { className: 'formation-actions' }, [
          el('button', {
            type: 'button',
            className: 'btn secondary',
            style: 'margin-top:10px',
            text: 'Отменить построение',
            onClick: () => void toggle(true),
          }),
          el('button', {
            type: 'button',
            className: 'btn',
            style: 'margin-top:10px',
            text: 'Расход построения',
            onClick: () => {
              state.formationMarks = {
                groupId,
                date: dateStr,
                formStart: formation.formStart,
                anchorStart: formation.anchorStart,
              }
              render({ force: true })
            },
          }),
        ])
      : null,
  ])
}

// A snapshot is valid only for the exact group, date and current login.
export function getLoadedFormationDay(groupId, dateStr) {
  const token = getSession()?.token || ''
  return token && formationLoadToken === token && formationLoadKey === `${groupId}|${dateStr}`
    ? state.formationDay : null
}

export function loadFormationDay(groupId, dateStr) {
  const key = `${groupId}|${dateStr}`
  const token = getSession()?.token || ''
  if (formationLoadKey === key && formationLoadToken === token) return
  const request = ++formationLoadVersion
  formationLoadKey = key
  formationLoadToken = token
  // Clear the old date immediately, before the next network response.
  state.formationDay = null
  if (!token) return
  const isCurrent = () => formationLoadVersion === request &&
    formationLoadKey === key && formationLoadToken === token &&
    (getSession()?.token || '') === token
  getFormationDay(groupId, dateStr)
    .then((day) => {
      if (!isCurrent()) return
      const before = state.formationDay
      state.formationDay = day
      if (!!before?.cancelled !== !!day?.cancelled || (before?.note || '') !== (day?.note || '')) softRefreshCurrentTab()
    })
    .catch(() => {
      if (isCurrent()) formationLoadKey = ''
    })
}

/** Экран расхода построения: явка на построение + текст для чата. */
export function renderFormationMarksOverlay() {
  const spec = state.formationMarks
  if (!spec) return null
  const session = getSession()
  if (!session?.token) {
    state.formationMarks = null
    return null
  }
  const group = getGroup(spec.groupId)
  const close = () => {
    state.formationMarks = null
    render({ force: true })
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
    el('button', { type: 'button', className: 'journal-back', text: '← Назад', onClick: close }),
    el('div', { className: 'journal-head-text' }, [
      el('p', {
        className: 'muted journal-kicker',
        text: `${group?.name || 'Группа'} · ${formatDateRu(spec.date)}`,
      }),
      el('h2', { text: 'Расход построения' }),
      el('p', { className: 'muted', text: `${spec.formStart} · до пары в ${spec.anchorStart}` }),
    ]),
  ])
  const tools = el('div', { className: 'journal-tools' })
  const list = el('div', { className: 'journal-list', text: 'Загружаем…' })
  sheet.append(head, tools, list)
  root.append(sheet)

  const paint = async () => {
    try {
      // Автоотметка: сервер сам решит, наступило ли время и включён ли режим.
      if (!spec.autoChecked) {
        spec.autoChecked = true
        const auto = await formationAutofill(spec.groupId, spec.date)
        if (auto?.filled > 0) {
          flash(`Автоотметка: «н» поставили ${auto.filled} чел.`)
        }
      }
      const [students, day] = await Promise.all([
        listStudents(spec.groupId),
        getFormationDay(spec.groupId, spec.date),
      ])
      if (day.cancelled) {
        state.formationMarks = null
        flash('Построение отменено — расхода нет', true)
        render({ force: true })
        return
      }
      const byStudent = new Map(
        (day.marks || []).map((m) => [
          m.studentId,
          {
            attendance: m.attendance || '',
            comment: m.comment || '',
            author: m.author || '',
            updatedAt: m.updatedAt || '',
          },
        ]),
      )
      paintFormationTools(spec, group, students, byStudent, tools, paint)
      paintFormationRows(spec, students, byStudent, list, paint)
    } catch (err) {
      list.replaceChildren(
        el('p', {
          className: 'muted',
          text: err.message || 'Не удалось открыть расход. Выполни supabase/journal_v2.sql.',
        }),
      )
    }
  }
  void paint()
  return root
}

export function paintFormationTools(spec, group, students, byStudent, tools, reload) {
  tools.replaceChildren()
  const links = el('div', { className: 'journal-links' })
  const stamp = reportStampLine([...byStudent.values()], students.length)
  links.append(
    el('button', {
      type: 'button',
      className: 'journal-link',
      text: 'Текст расхода',
      onClick: async () => {
        const present = students.filter((s) => byStudent.get(s.id)?.attendance === 'present')
        const absent = students.filter((s) => byStudent.get(s.id)?.attendance === 'absent')
        const unmarked = students.filter((s) => !byStudent.get(s.id)?.attendance)
        const lines = [
          `Построение ${group?.name || ''} · ${formatDateRu(spec.date)}:`,
        ]
        if (stamp) lines.push(stamp)
        lines.push(
          `По списку: ${students.length}`,
          `На построении: ${present.length}`,
        )
        if (unmarked.length) lines.push(`Не отмечены: ${unmarked.length}`)
        if (absent.length) {
          lines.push(`Отсутствуют: ${absent.length}`)
          for (const s of absent) {
            const reason = (byStudent.get(s.id)?.comment || '').trim()
            lines.push(reason ? `${s.surname} (${reason})` : s.surname)
          }
        } else {
          lines.push('Отсутствуют: 0')
        }
        const text = lines.join('\n')
        try {
          await navigator.clipboard.writeText(text)
          flash('Текст расхода скопирован')
        } catch {
          flash(text)
        }
      },
    }),
  )
  tools.append(links)
  if (stamp) tools.append(el('p', { className: 'journal-report-stamp', text: stamp }))
  tools.append(
    el('p', {
      className: 'muted journal-hint',
      text: 'Отмечай только построение. Оценки и пары — в журнале пары.',
    }),
  )
}

export function paintFormationRows(spec, students, byStudent, list, reload) {
  list.replaceChildren()
  if (!students.length) {
    list.append(el('p', { className: 'muted', text: 'В этой группе пока нет студентов.' }))
    return
  }
  const repaint = () => paintFormationRows(spec, students, byStudent, list, reload)
  students.forEach((student, index) => {
    const mark = byStudent.get(student.id) || { attendance: '', comment: '', author: '', updatedAt: '' }
    const save = async (attendance) => {
      const next = attendance === mark.attendance ? '' : attendance
      // Причина нужна только когда человек отсутствует. Если вернули «+» —
      // старую причину стираем, чтобы она не висела у явившегося.
      const keepComment = next && next !== 'present' ? mark.comment || '' : ''
      byStudent.set(student.id, { ...mark, attendance: next, comment: keepComment })
      repaint()
      try {
        const saved = await setFormationMark(student.id, spec.date, next, keepComment)
        const cur = byStudent.get(student.id)
        if (cur) {
          if (saved?.author) cur.author = saved.author
          if (saved?.updatedAt) cur.updatedAt = saved.updatedAt
          if (saved?.deleted) {
            cur.author = ''
            cur.updatedAt = ''
          }
        }
        repaint()
      } catch (err) {
        byStudent.set(student.id, mark)
        flash(err.message, true)
        repaint()
      }
    }
    const seg = el('div', { className: 'seg' })
    for (const [id, label] of [
      ['present', '+'],
      ['absent', 'н'],
      ['sick', 'б'],
    ]) {
      seg.append(
        el('button', {
          type: 'button',
          className: mark.attendance === id ? 'on' : '',
          text: label,
          onClick: (e) => {
            e.currentTarget.blur()
            void save(id)
          },
        }),
      )
    }
    // «Причина» есть только у отсутствия: у «+» её быть не может.
    const needsReason = !!mark.attendance && mark.attendance !== 'present'
    const comment = needsReason
      ? el('input', {
          maxlength: '200',
          placeholder: 'Причина',
          value: mark.comment || '',
        })
      : null
    if (comment) {
      comment.addEventListener('change', async () => {
        const value = comment.value
        byStudent.set(student.id, { ...mark, comment: value })
        try {
          await setFormationMark(student.id, spec.date, mark.attendance || '', value)
        } catch (err) {
          flash(err.message, true)
        }
      })
    }
    const stampText = markStampLine({ author: mark.author, updatedAt: mark.updatedAt })
    list.append(
      el('article', { className: 'journal-row' }, [
        el('span', { className: 'journal-num', text: String(index + 1) }),
        el('div', { className: 'journal-person' }, [
          el('strong', { text: personSurname(student) }),
          personRest(student) ? el('span', { className: 'muted', text: personRest(student) }) : null,
          stampText ? el('span', { className: 'journal-stamp', text: stampText }) : null,
        ]),
        el('div', { className: 'journal-controls' }, [seg, comment]),
      ]),
    )
  })
}

async function shareDay(group, iso, lessons, formation) {
  const overrides = getOverridesForDate(group.id, iso)
  const lines = [group.name + ' · ' + formatDateRu(iso)]
  if (formation?.formStart && !formation.skipped) lines.push(formation.formStart + '  Построение')
  for (const lesson of lessons) {
    const view = resolveLesson(lesson, overrides.find((o) => o.lessonId === lesson.id))
    const place = lesson.remote ? 'онлайн' : (view.effectiveRoom ? 'ауд. ' + view.effectiveRoom : '')
    const time = lesson.start + (lesson.end && lesson.end !== lesson.start ? '–' + lesson.end : '')
    const details = view.cancelled ? ['отмена'] : [place, lesson.teacher]
    lines.push([time, subjectLabel(view.effectiveSubject), ...details].filter(Boolean).join(' · '))
  }
  const text = lines.join('\n')
  try {
    if (navigator.share) await navigator.share({ text })
    else {
      await navigator.clipboard.writeText(text)
      showToast('Расписание скопировано')
    }
  } catch (error) {
    if (error.name !== 'AbortError') window.prompt('Скопируй расписание', text)
  }
}

export function renderSchedule() {
  const group = getGroup(state.groupId)
  const displayDay = state.scheduleView === 'grid' ? state.day : visibleWeekDay(visibleTeachingDays(group), state.day)
  const dateStr = dateForWeekday(displayDay)
  // В сессию на дате стоят «свои» пары — недельный шаблон на этот день не показываем.
  const lessons = group ? lessonsForDate(group.id, dateStr) : []
  const sessionMode = !!(group && getSessionLessons(group.id, dateStr).length)
  loadFormationDay(group.id, dateStr)
  const nowStatus = getScheduleNowStatus(group.id, dateStr, lessons)
  const liveId = nowStatus?.kind === 'now' ? nowStatus.lesson?.id : null
  const formation = resolveFormation(group.id, dateStr, lessons)
  const frag = el('div', { className: daySwapPanelClass('panel') }, [
    el('div', { className: 'day-heading mobile-only' }, [
      el('h3', { text: dayLabel(dateStr, { weekday: 'long', day: 'numeric', month: 'long' }) }),
      lessons.length ? el('button', {
        type: 'button', className: 'share-day', 'aria-label': 'Поделиться расписанием на день',
        onClick: () => shareDay(group, dateStr, lessons, formation),
      }, [icon('share', 18)]) : null,
    ]),
    el('p', {
      className: 'muted',
      text: `${DAY_NAMES[displayDay] || ''} · ${formatDateRu(dateStr)}`,
    }),
  ])

  if (sessionMode) {
    const info = getSessionInfo()
    frag.append(
      el('div', { className: 'schedule-session-note' }, [
        el('span', { className: 'schedule-session-badge', text: 'Сессия' }),
        el('span', {
          className: 'muted',
          text: info.label || lessons[0]?.kind || 'Расписание экзаменов',
        }),
      ]),
    )
  }

  const strip = renderNowStrip(nowStatus, formation, dateStr)
  if (strip) frag.append(strip)

  if (!lessons.length) {
    // Внутри сессии пустое состояние особенное: иначе человек видит
    // «В этот день пар нет» и не понимает, каникулы это или просто окно.
    const ses = group ? sessionStatusForGroup(group.id, dateStr) : null
    let emptyText = 'В этот день пар нет'
    let extra = null
    if (ses?.kind === 'gap') {
      emptyText = 'Каникулы'
      extra = `до ${formatDateRu(ses.next.start)}`
    } else if (ses?.kind === 'wave') {
      emptyText = 'Пар нет · сессия'
      extra = ses.wave ? `${formatDateRu(ses.wave.start)} — ${formatDateRu(ses.wave.end)}` : null
    } else if (ses?.kind === 'after') {
      emptyText = 'Сессия закончилась'
    }
    frag.append(
      el('div', { className: 'empty' }, [
        el('span', { text: emptyText }),
        extra ? el('span', { className: 'empty-sub', text: ` · ${extra}` }) : null,
      ]),
    )
    return frag
  }

  if (formation) {
    const card = renderFormationCard(group.id, dateStr, formation)
    if (card) {
      frag.append(card)
      if (!formation.skipped) {
        frag.append(
          el('div', {
            className: 'break-line',
            text: `${formation.leadMinutes ?? 15} мин до пары`,
          }),
        )
      }
    }
  }

  lessons.forEach((lesson, i) => {
    frag.append(
      renderLessonCard(lesson, dateStr, group.id, {
        isLive: !!(liveId && lesson.id === liveId),
      }),
    )
    if (i < lessons.length - 1) {
      const mins = breakMinutes(lesson.end, lessons[i + 1].start)
      if (mins > 0) {
        frag.append(el('div', { className: 'break-line', text: `перемена ${mins} мин` }))
      }
    }
  })
  return frag
}

/** «Экзамен» / «Дифф.зачёт» / «Контрольная работа» — бейдж на строке. */
function sessionKindBadge(kind) {
  const k = String(kind || '').trim()
  if (!k) return null
  const low = k.toLowerCase()
  let tone = 'kind-work'
  if (/экзамен/.test(low)) tone = 'kind-exam'
  else if (/зач[её]т/.test(low)) tone = 'kind-credit'
  return el('span', { className: `sess-kind ${tone}`, text: k })
}

/**
 * Весь список сессионных пар группы — без кликов по дням и без листания недель.
 *
 * Почему так: в сессию у группы ровно одна пара в день (проверено по базе:
 * 505 пар на 50 групп — все «1 пара в день»). Через полосу дней приходилось
 * нажимать 14 раз и листать до 6 недель вперёд.
 */
export function renderSessionList() {
  const group = getGroup(state.groupId)
  if (!group) return el('div', { className: 'empty', text: 'Сначала выбери группу' })

  const rawRows = sessionLessonsForGroup(group.id)
  if (!rawRows.length) {
    return el('div', { className: 'card sess-card' }, [
      el('p', { className: 'muted', style: 'margin:0', text: 'У этой группы сессионных пар пока нет.' }),
    ])
  }
  // Сессионные пары тоже поддерживают замены/отмены (id sl_… в overrides.lesson_id).
  const rows = rawRows.map((r) => {
    const dow = new Date(`${r.date}T12:00:00`).getDay() || 7
    const ov = getOverridesForDate(group.id, r.date).find((o) => o.lessonId === r.id)
    if (!ov) return { ...r, cancelled: false, overrideType: null, hasOverride: false }
    const view = resolveLesson(
      {
        ...r,
        day: dow,
        end: r.end || r.start,
        session: true,
        pair: null,
        weekType: 'every',
      },
      ov,
    )
    return {
      ...r,
      subject: view.effectiveSubject,
      room: view.effectiveRoom,
      cancelled: !!view.cancelled,
      overrideType: view.overrideType,
      oldRoom: view.oldRoom || '',
      oldSubject: view.oldSubject || '',
      hasOverride: true,
      note: ov.note || '',
    }
  })

  const todayStr = todayISO()
  const waves = sessionWavesForGroup(group.id)
  const status = sessionStatusForGroup(group.id, todayStr)

  // Заголовок-плашка: что сейчас происходит.
  const headKids = [el('h3', { className: 'sess-title', text: 'Сессия' })]
  if (waves.length === 1) {
    headKids.push(
      el('p', {
        className: 'sess-range',
        text: `${formatDateRu(waves[0].start)} — ${formatDateRu(waves[0].end)}`,
      }),
    )
  } else {
    headKids.push(
      el(
        'p',
        { className: 'sess-range' },
        waves.map((w, i) => [
          i ? el('span', { className: 'sess-range-sep', text: ' · ' }) : null,
          el('span', { text: `${formatDateRu(w.start)} — ${formatDateRu(w.end)}` }),
        ]),
      ),
    )
  }

  let note = null
  if (status?.kind === 'date' || status?.kind === 'wave') {
    note = el('span', { className: 'sess-note is-live', text: 'идёт сейчас' })
  } else if (status?.kind === 'gap') {
    note = el('span', {
      className: 'sess-note is-gap',
      text: `каникулы · сессия с ${formatDateRu(status.next.start)}`,
    })
  } else if (status?.kind === 'after') {
    note = el('span', { className: 'sess-note is-done', text: 'сессия закончилась' })
  } else if (waves.length && todayStr < waves[0].start) {
    note = el('span', {
      className: 'sess-note is-soon',
      text: `начнётся ${formatDateRu(waves[0].start)}`,
    })
  }
  if (note) headKids.push(note)

  // Группируем по месяцу — 14 строк подряд читаются хуже, чем два блока.
  const byMonth = []
  for (const r of rows) {
    const ym = String(r.date).slice(0, 7)
    let block = byMonth.find((b) => b.ym === ym)
    if (!block) {
      const d = new Date(`${r.date}T12:00:00`)
      const raw = d.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }).replace(/\s*г\.$/, '')
      block = { ym, title: raw.charAt(0).toUpperCase() + raw.slice(1), items: [] }
      byMonth.push(block)
    }
    block.items.push(r)
  }

  const finished = (r) => r.date < todayStr ||
    (r.date === todayStr && hhmmToMinutes(r.end || r.start) <= nowMinutesOfDay())
  const pastCount = rows.filter(finished).length
  const canFold = pastCount > 0 && pastCount < rows.length
  const upcoming = rows.find((r) => !finished(r) && !r.cancelled)
  const monthBlocks = byMonth.map((b) => {
    const items = []
    for (const r of b.items) {
      const past = finished(r)
      const isToday = r.date === todayStr
      const dow = new Date(`${r.date}T12:00:00`).getDay() || 7
      const cls = ['sess-row', r === upcoming ? 'is-upcoming' : '', past ? 'is-past' : '', isToday ? 'is-today' : '', r.cancelled ? 'is-cancelled' : '']
        .filter(Boolean)
        .join(' ')
      items.push(
        el('button', {
          type: 'button',
          className: cls,
          title: `Открыть ${formatDateRu(r.date)} в расписании`,
          onClick: () => {
            hapticTap()
            selectScheduleDate(r.date)
            setScheduleView('simple', { picked: false })
            const pane = document.querySelector('.tab-pane[data-tab="schedule"]')
            if (pane) pane.scrollTop = 0
            if (!refreshTabPanes(['schedule', 'hw'])) render({ force: true })
            else {
              softUpdateNav()
              maybeSeekHwDay()
            }
          },
        }, [
          el('div', { className: 'sess-date' }, [
            el('span', { className: 'sess-dow', text: DAY_SHORT[dow] }),
            el('span', { className: 'sess-day', text: String(Number(String(r.date).slice(8, 10))) }),
          ]),
          el('div', { className: 'sess-main' }, [
            el('div', { className: 'sess-subject', text: subjectLabel(r.subject) || '—' }),
            el('div', { className: 'sess-meta' }, [
              el('span', { className: 'sess-time', text: `${r.start}–${r.end || r.start}` }),
              r.cancelled
                ? el('span', { className: 'badge warn', text: 'пары не будет' })
                : r.hasOverride && r.oldRoom && r.overrideType === 'room_only'
                  ? el('span', { className: 'strike', text: `ауд. ${r.oldRoom}` })
                  : null,
              r.room && !r.cancelled ? el('span', { className: 'sess-room', text: `ауд. ${r.room}` }) : null,
              r.hasOverride && !r.cancelled && (r.overrideType === 'subject' || r.overrideType === 'subject_and_room')
                ? el('span', { className: 'badge warn', text: 'замена' })
                : null,
              r.hasOverride && !r.cancelled && r.overrideType === 'room_only'
                ? el('span', { className: 'badge warn', text: 'кабинет заменён' })
                : null,
              r.teacher ? el('span', { className: 'sess-teacher', text: r.teacher }) : null,
            ]),
          ]),
          el('div', { className: 'sess-side' }, [
            sessionKindBadge(r.kind),
            r === upcoming && !isToday ? el('span', { className: 'mobile-only sess-next', text: 'Ближайшее' }) : null,
            isToday ? el('span', { className: 'sess-today-badge', text: 'сегодня' }) : null,
          ]),
        ]),
      )
    }
    return el('div', { className: b.items.every(finished) ? 'sess-month is-finished' : 'sess-month' }, [
      el('div', { className: 'sess-month-head', text: b.title }),
      ...items,
    ])
  })

  const card = el('div', { className: 'card sess-card' }, [
    el('div', { className: 'sess-head' }, headKids),
  ])
  if (canFold) {
    const toggle = el('button', {
      type: 'button', className: 'mobile-only sess-past-toggle',
      onClick: () => {
        state.showPastExams = !state.showPastExams
        paintPast()
      },
    })
    function paintPast() {
      card.classList.toggle('fold-history', !state.showPastExams)
      toggle.setAttribute('aria-expanded', String(state.showPastExams))
      toggle.replaceChildren(state.showPastExams ? 'Скрыть прошедшие' : `Прошедшие · ${pastCount}`, icon('down', 16))
    }
    paintPast()
    card.append(toggle)
  }
  card.append(...monthBlocks)
  return card
}

/**
 * Календарь на месяц: сетка Пн–Вс.
 *
 * Точки под числом:
 *   • акцентная — в этот день есть пары по расписанию;
 *   • красная   — я был на занятиях (персональная, только у студента).
 *
 * Клик по дню выбирает эту дату: пары под сеткой сразу показывают её,
 * вид остаётся «Сетка» — календарь не исчезает из-под пальца.
 */
// Keep the month header steady while the actual grid pages horizontally.
function animateCalendarMonth(oldGrid, oldHeight, delta) {
  if (!motionOk()) return
  const card = document.querySelector('.tab-pane[data-tab="schedule"] .cal-card')
  const stage = card?.querySelector('.cal-month-stage')
  const incoming = stage?.querySelector('.cal-grid')
  if (!stage || !incoming) return
  const arrow = card.querySelectorAll('.cal-head .cal-nav')[delta > 0 ? 1 : 0]
  arrow?.classList.add('cal-arrow-hit')
  window.setTimeout(() => arrow?.classList.remove('cal-arrow-hit'), 250)
  const newHeight = incoming.offsetHeight
  if (!oldGrid || !oldHeight || !newHeight) return
  oldGrid.classList.remove('cal-month-enter')
  oldGrid.classList.add('cal-month-out')
  oldGrid.setAttribute('aria-hidden', 'true')
  oldGrid.inert = true
  oldGrid.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'))
  stage.style.height = oldHeight + 'px'
  stage.classList.add('is-month-sliding', delta > 0 ? 'month-next' : 'month-prev')
  incoming.classList.add('cal-month-enter')
  stage.append(oldGrid)
  void stage.offsetHeight
  stage.style.height = newHeight + 'px'
  const done = () => {
    oldGrid.remove()
    incoming.classList.remove('cal-month-enter')
    stage.classList.remove('is-month-sliding', 'month-next', 'month-prev')
    stage.style.removeProperty('height')
  }
  window.setTimeout(done, 400)
}

export function renderMonthCalendar() {
  const group = getGroup(state.groupId)
  if (!group) return null

  const now = clockNow()
  const todayStr = todayISO()
  // Выбранная в расписании дата. Пока человек не полистал месяцы стрелками
  // (calendarMonthOffset === null), сетка показывает именно её месяц:
  // иначе после листания недель открывался текущий месяц без выделения,
  // и выглядело так, будто сетка «не работает».
  const selectedIso = dateForWeekday(state.day, state.weekOffset)
  const monthOffset = state.calendarMonthOffset
  const baseDate =
    monthOffset == null
      ? new Date(`${selectedIso}T12:00:00`)
      : new Date(now.getFullYear(), now.getMonth() + Number(monthOffset), 1)
  const year = baseDate.getFullYear()
  const month = baseDate.getMonth()

  // toLocaleDateString даёт «декабрь 2026 г.» — сокращение тут лишнее.
  const rawTitle = baseDate.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }).replace(/\s*г\.$/, '')
  const monthTitle = rawTitle.charAt(0).toUpperCase() + rawTitle.slice(1)

  // Понедельник — первый столбец. getDay(): 0 = Вс.
  const firstDow = (new Date(year, month, 1).getDay() + 6) % 7
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const hasSat = getLessons(group.id, 6).length > 0
  const waves = sessionWavesForGroup(group.id)
  const winterGaps = waves.slice(1).map((next, i) => ({ prev: waves[i], next })).filter(({ prev, next }) =>
    prev.end.slice(5, 7) === '12' && next.start.slice(5, 7) === '01' &&
    Number(next.start.slice(0, 4)) === Number(prev.end.slice(0, 4)) + 1
  )
  let hasWinterBreak = false

  const attendance = state.calShowAttendance ? attendanceSnapshot() : new Map()
  // Слева от месяца — от какой недели считать сдвиг. Считаем один раз:
  // dateForWeekday зависит от state.weekOffset, а он тут же и меняется.
  const anchorWeekStart = dateForWeekday(1, 0)

  const cells = []
  for (let i = 0; i < firstDow; i++) cells.push(el('span', { className: 'cal-cell is-out' }))

  for (let d = 1; d <= daysInMonth; d++) {
    const date = new Date(year, month, d, 12)
    const dow = date.getDay() || 7
    const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    const isToday = iso === todayStr

    // Сессия может стоять и в субботу — приоритет у конкретной даты.
    const dayLessons = lessonsForDate(group.id, iso)
    const hasSession = dayLessons.some((l) => l.session)
    const isWinterBreak = !dayLessons.length && winterGaps.some(({ prev, next }) => iso > prev.end && iso < next.start)
    if (isWinterBreak) hasWinterBreak = true
    const isWeekend = !hasSession && (dow === 7 || (dow === 6 && !hasSat))

    // Явка: заливка — был, кольцо — в этот день только пропуски.
    const att = attendance.get(iso)
    const attended = !!att && att.present > 0
    const skipped = !!att && att.present === 0 && att.absent > 0

    // Сдвиг недели: номер недели, в которой стоит это число.
    // floor, а не round: round отправлял пятницу на неделю назад.
    const diffDays = Math.round(
      (new Date(`${iso}T12:00:00`) - new Date(`${anchorWeekStart}T12:00:00`)) / 86400000,
    )
    const weekOffset = Math.floor(diffDays / 7)
    const selected = iso === selectedIso

    const cls = [
      'cal-cell',
      isToday ? 'is-today' : '',
      selected ? 'is-selected' : '',
      isWeekend ? 'is-weekend' : '',
      hasSession ? 'is-session' : '',
      isWinterBreak ? 'is-winter-break' : '',
      dayLessons.length ? 'has-lessons' : '',
      attended ? 'is-attended' : '',
      skipped ? 'is-skipped' : '',
    ]
      .filter(Boolean)
      .join(' ')

    cells.push(
      el(
        'button',
        {
          type: 'button',
          className: cls,
          'aria-pressed': String(selected),
          'aria-current': isToday ? 'date' : null,
          'aria-disabled': String(isWeekend),
          'aria-label': isWinterBreak ? `${formatDateRu(iso)}: Зимние каникулы` : null,
          title: isWinterBreak ? 'Зимние каникулы' : att ? `${formatDateRu(iso)} · ${attended ? 'был' : 'пропуск'}` : formatDateRu(iso),
          onClick: () => {
            if (isWeekend || selected) return
            hapticTap()
            state.daySwap = DAY_SWAP_MOTION && motionOk() ? (iso > selectedIso ? 'right' : 'left') : null
            state.weekOffset = weekOffset
            state.day = dow
            // Остаёмся в сетке: человек выбрал день внутри календаря, а не
            // попросил убрать календарь. Пары под сеткой меняются сразу.
            state.calendarMonthOffset = null
            if (!refreshTabPanes(['schedule', 'hw'])) render({ force: true })
            else {
              softUpdateNav()
              maybeSeekHwDay()
            }
          },
        },
        [
          el('span', { className: 'cal-day', text: String(d) }),
          el('span', { className: 'cal-dots' }, isWinterBreak
            ? [el('span', { className: 'cal-snowflake', 'aria-hidden': 'true' }, [icon('snowflake', 12)])]
            : [
                dayLessons.length ? el('span', { className: 'cal-dot' }) : null,
                attended ? el('span', { className: 'cal-dot is-attended' }) : null,
                skipped ? el('span', { className: 'cal-dot is-skipped' }) : null,
              ]),
        ],
      ),
    )
  }

  // Пустые клетки в конце, чтобы сетка не «рвалась»
  while (cells.length % 7 !== 0) cells.push(el('span', { className: 'cal-cell is-out' }))

  // Строки недель отдельными контейнерами: так текущую неделю можно
  // подсветить цельной плашкой со скруглением, как в МГЮА.
  const weeks = []
  for (let i = 0; i < cells.length; i += 7) {
    const row = cells.slice(i, i + 7)
    const hasToday = row.some((c) => (c.getAttribute?.('class') || '').includes('is-today'))
    weeks.push(el('div', { className: `cal-week${hasToday ? ' is-current' : ''}` }, row))
  }

  // Листание месяцев: вместе с месяцем переносим и выбранный день,
  // иначе в новом месяце ничего не выделено и клик по числам «теряется».
  const shift = (delta) => {
    const grid = card.querySelector('.cal-month-stage .cal-grid')
    const oldHeight = grid?.offsetHeight || 0
    const oldGrid = oldHeight && motionOk() ? grid.cloneNode(true) : null
    const next = new Date(year, month + delta, 1)
    // Offsets храним от текущего месяца, а не прибавляем к прошлому значению:
    // иначе после листания недель (месяц уже другой) первый клик «›» прыгал назад.
    const nextOffset = (next.getFullYear() - now.getFullYear()) * 12 + (next.getMonth() - now.getMonth())
    state.calendarMonthOffset = nextOffset
    const maxDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()
    const dayNum = Math.min(Number(String(selectedIso).slice(8, 10)) || 1, maxDay)
    const picked = new Date(next.getFullYear(), next.getMonth(), dayNum, 12)
    state.day = picked.getDay() || 7
    // Неделя, в которой оказалось выбранное число: от её понедельника и считаем.
    const monday = new Date(picked)
    monday.setDate(picked.getDate() - ((picked.getDay() || 7) - 1))
    state.weekOffset = Math.round(
      (monday - new Date(`${anchorWeekStart}T12:00:00`)) / 86400000 / 7,
    )
    if (!refreshTabPanes(['schedule'])) render({ force: true })
    else softUpdateNav()
    animateCalendarMonth(oldGrid, oldHeight, delta)
  }

  const legend = (kind, text) =>
    el('span', { className: 'cal-legend-item' }, [
      kind === 'winter-break'
        ? el('span', { className: 'cal-snowflake', 'aria-hidden': 'true' }, [icon('snowflake', 12)])
        : el('span', { className: `cal-legend-dot ${kind}`.trim() }),
      el('span', { className: 'cal-legend-text', text }),
    ])

  const card = el('div', { className: `card cal-card${hasWinterBreak ? ' has-winter-break' : ''}` }, [
    el('div', { className: 'cal-head' }, [
      el('button', {
        type: 'button',
        className: 'cal-nav',
        text: '‹',
        title: 'Прошлый месяц',
        onClick: () => shift(-1),
      }),
      el('span', { className: 'cal-title', text: monthTitle }),
      el('button', {
        type: 'button',
        className: 'cal-nav',
        text: '›',
        title: 'Следующий месяц',
        onClick: () => shift(1),
      }),
    ]),
    el(
      'div',
      { className: 'cal-dow' },
      ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((n) =>
        el('span', { className: 'cal-dow-cell', text: n }),
      ),
    ),
    el('div', { className: 'cal-month-stage' }, [el('div', { className: 'cal-grid' }, weeks)]),
    el('div', { className: 'cal-foot' }, [
      el('div', { className: 'cal-legend' }, [
        hasWinterBreak ? legend('winter-break', 'Зимние каникулы') : null,
        legend('', 'пары'),
        state.calShowAttendance && attendance.size ? legend('is-attended', 'был') : null,
        state.calShowAttendance && attendance.size ? legend('is-skipped', 'пропуск') : null,
      ]),
      Number(state.calendarMonthOffset) !== 0
        ? el('button', {
            type: 'button',
            className: 'cal-today-btn',
            text: 'Сегодня',
            onClick: () => {
              state.calendarMonthOffset = null
              state.weekOffset = 0
              state.day = weekdayNumFromIso(todayISO()) || state.day
              if (!refreshTabPanes(['schedule'])) render({ force: true })
              else softUpdateNav()
            },
          })
        : null,
    ]),
  ])
  return card
}

function swapHomework(week, direction, rebuildDays) {
  const panel = week?.nextElementSibling
  if (!panel) return false
  state.daySwap = null
  if (rebuildDays) {
    week.replaceWith(renderDays())
  } else {
    for (const button of week.querySelectorAll('.days button[data-day]')) {
      const active = dateForWeekday(Number(button.dataset.day)) === state.hwFilterDate
      button.classList.toggle('active', active)
      button.setAttribute('aria-pressed', String(active))
    }
  }
  const next = renderHwTab()
  if (direction && DAY_SWAP_MOTION && motionOk()) {
    next.classList.add('day-swap', direction > 0 ? 'day-swap-left' : 'day-swap-right')
  }
  replaceDayPanel(panel, next)
  refreshTabPanes(['schedule'])
  softUpdateNav()
  return true
}

export function renderHwTab() {
  const group = getGroup(state.groupId)
  const weekStart = dateForWeekday(1)
  const weekEnd = dateForWeekday(7)
  const list = getHomework(group.id).filter((h) => {
    if (isFormationSkipHw(h)) return false
    if (!h.dueDate) return state.weekOffset === 0
    return h.dueDate >= weekStart && h.dueDate <= weekEnd
  })

  // Пока реальные ДЗ ещё тянутся с сервера и локально пусто — показываем скелетоны,
  // чтобы контент не «прыгал».
  if (isInitialDataLoading() && isRemoteMode() && !list.length) {
    const sk = el('div', { className: daySwapPanelClass('panel', { allow: !HW_TAB_BY_DAY }) }, [
      el('p', { className: 'muted', text: `За ${weekRangeLabel(visibleTeachingDays(group).at(-1)).toLowerCase()}` }),
    ])
    for (let i = 0; i < 3; i++) {
      sk.append(
        el('div', { className: 'hw-card hw-skeleton' }, [
          el('div', { className: 'sk sk-title' }),
          el('div', { className: 'sk sk-line' }),
          el('div', { className: 'sk sk-line short' }),
        ]),
      )
    }
    return sk
  }

  const panel = el('div', { className: daySwapPanelClass('panel', { allow: !HW_TAB_BY_DAY }) }, [
    el('p', {
      className: 'muted',
      text: `За ${weekRangeLabel(visibleTeachingDays(group).at(-1)).toLowerCase()}`,
    }),
  ])
  if (!list.length) {
    panel.append(
      el('div', {
        className: 'empty hw-empty',
      }, [icon('complete', 36), 'На этой неделе заданий пока нет.']),
    )
    return panel
  }

  if (!HW_TAB_BY_DAY) {
    for (const h of list) {
      panel.append(
        renderHwCard(h, {
          showDue: true,
          groupId: group.id,
          canDelete: canWriteHomeworkGroup(getSession(), group.id),
        }),
      )
    }
    return panel
  }

  const byDay = new Map()
  const selected = state.hwFilterDate === dateForWeekday(visibleWeekDay(visibleTeachingDays(group), state.day))
  if (selected) {
    panel.classList.add('hw-filtered')
    panel.append(el('button', {
      type: 'button', className: 'hw-week-reset mobile-only',
      text: 'Все задания за неделю · ' + list.length,
      onClick: () => {
        state.hwFilterDate = ''
        if (!swapHomework(panel.previousElementSibling, -1, false)) render({ force: true })
      },
    }))
    if (!list.some((item) => item.dueDate === state.hwFilterDate)) {
      panel.append(el('div', { className: 'empty hw-empty mobile-only' }, [
        icon('complete', 34), 'На ' + dayLabel(state.hwFilterDate) + ' заданий нет.',
      ]))
    }
  }
  for (const h of list) {
    const key = h.dueDate || ''
    if (!byDay.has(key)) byDay.set(key, [])
    byDay.get(key).push(h)
  }
  const keys = [...byDay.keys()].sort((a, b) => {
    if (!a) return 1
    if (!b) return -1
    return a.localeCompare(b)
  })

  for (const key of keys) {
    const items = byDay.get(key)
    items.sort((a, b) => String(a.subject || '').localeCompare(String(b.subject || ''), 'ru'))
    const dayNum = key ? weekdayNumFromIso(key) : 0
    const title = key
      ? `${DAY_SHORT[dayNum] || DAY_NAMES[dayNum] || ''} · ${formatDateRu(key)}`
      : 'Без даты'
    panel.append(
      el(
        'div',
        {
          className: 'hw-day-block' + (key && key === state.hwFilterDate ? ' is-selected' : ''),
          dataset: dayNum ? { hwDay: String(dayNum) } : undefined,
        },
        [
          el('div', { className: 'hw-day-head' }, [
            el('h2', { className: 'hw-day-title', text: title }),
            el('span', { className: 'hw-day-count', text: String(items.length) }),
          ]),
          ...items.map((h) =>
            renderHwCard(h, {
              showDue: false,
              groupId: group.id,
              canDelete: canWriteHomeworkGroup(getSession(), group.id),
            }),
          ),
        ],
      ),
    )
  }
  return panel
}

/** Открыт ли сейчас список ДЗ (вкладка «Учёба» в режиме «Домашка»). */
export function isHwView() {
  return state.tab === 'grades' && state.studyMode === 'hw'
}

export function maybeSeekHwDay() {
  // Прыжок к дню — только по явному нажатию на день (notify: true), не при открытии вкладки
  if (!HW_TAB_BY_DAY || !isHwView()) {
    state.hwDaySeek = null
    return
  }
  const seek = state.hwDaySeek
  state.hwDaySeek = null
  if (!seek || !seek.notify) return

  const day = state.day
  const pane = document.querySelector('#tab-stage .tab-pane[data-tab="grades"]')
  const block =
    (pane && pane.querySelector(`[data-hw-day="${day}"]`)) ||
    document.querySelector(`[data-hw-day="${day}"]`)
  if (block) {
    requestAnimationFrame(() => {
      if (pane) {
        const top = block.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - 8
        pane.scrollTo({
          top: Math.max(0, top),
          behavior: motionOk() ? 'smooth' : 'auto',
        })
      } else {
        block.scrollIntoView({
          behavior: motionOk() ? 'smooth' : 'auto',
          block: 'start',
        })
      }
      block.classList.add('is-jump-target')
      window.setTimeout(() => block.classList.remove('is-jump-target'), 700)
    })
    return
  }
  if (seek.notify) {
    const label = DAY_SHORT[day] || DAY_NAMES[day] || 'этот день'
    flash(`На ${label} ДЗ нет`)
  }
}

export function renderHwToggleAvatar(h) {
  if (!PROFILE_AVATARS || !h) return null
  const label = (h.authorLabel || '').trim()
  if (!label || /^староста$/i.test(label)) return null
  const ava = (h.authorAvatarUrl || '').trim()
  const letter = label.charAt(0).toUpperCase() || '?'
  if (ava) {
    return avatarImage(ava, { className: 'hw-mini-ava' }, () => el('span', { className: 'hw-mini-letter', text: letter }))
  }
  return el('span', { className: 'hw-mini-letter', text: letter })
}

export function renderAuthorChip(h) {
  if (!PROFILE_AVATARS) return null
  const label = (h?.authorLabel || '').trim()
  // Пустые/«Староста» не показываем — это старые ДЗ без автора, а не реальное имя
  if (!label || /^староста$/i.test(label)) return null
  const letter = label.charAt(0).toUpperCase() || '?'
  const ava = (h?.authorAvatarUrl || '').trim()
  return el('div', { className: 'hw-author' }, [
    ava
      ? avatarImage(ava, { className: 'hw-author-ava' }, () => el('span', { className: 'hw-author-letter', text: letter }))
      : el('span', { className: 'hw-author-letter', text: letter }),
    el('span', { className: 'hw-author-name', text: label }),
  ])
}

/** Текст ДЗ: http(s)/www → кликабельные ссылки, без вылезания за рамку. */
export function linkifyHwText(raw, className = 'hw-text') {
  const s = String(raw || '')
  if (!s.trim()) return null
  const re = /(https?:\/\/[^\s<]+)|(www\.[^\s<]+)/gi
  const kids = []
  let last = 0
  for (const m of s.matchAll(re)) {
    if (m.index > last) kids.push(s.slice(last, m.index))
    let url = m[0]
    let trail = ''
    while (url && /[.,);:!?»"'\]}>]$/.test(url)) {
      trail = url.slice(-1) + trail
      url = url.slice(0, -1)
    }
    const href = url.startsWith('www.') ? `https://${url}` : url
    try {
      const u = new URL(href)
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        kids.push(
          el('a', {
            href: u.href,
            target: '_blank',
            rel: 'noopener noreferrer',
            className: 'hw-link',
            text: url,
          }),
        )
        if (trail) kids.push(trail)
      } else {
        kids.push(m[0])
      }
    } catch {
      kids.push(m[0])
    }
    last = m.index + m[0].length
  }
  if (last < s.length) kids.push(s.slice(last))
  return el('p', { className }, kids.length ? kids : [s])
}

// Приватная отметка на этом устройстве. Храним только ID, без текста и вложений.
export function homeworkCheck(h, groupId, compact = false) {
  if (!h.id) return null
  const session = getSession()
  const owner = session?.studentId || session?.codeId || session?.role || 'guest'
  const key = 'rasp_done_v1:' + groupId + ':' + owner
  const id = String(h.id)
  const read = () => {
    const ids = JSON.parse(localStorage.getItem(key) || '[]')
    return new Set(Array.isArray(ids) ? ids : [])
  }
  const button = el('button', {
    className: 'hw-check mobile-only' + (compact ? ' is-compact' : ''), type: 'button',
    title: 'Отметка сохраняется на этом устройстве',
    onClick: () => {
      try {
        const ids = read()
        if (ids.has(id)) ids.delete(id)
        else ids.add(id)
        localStorage.setItem(key, JSON.stringify([...ids].slice(-500)))
        for (const other of document.querySelectorAll('.hw-check')) {
          if (other.dataset.homeworkKey === key && other.dataset.homeworkId === id) paint(ids.has(id), other)
        }
        hapticTap()
        showToast(ids.has(id) ? 'Выполнено · на этом устройстве' : 'Отметка снята')
      } catch {
        showToast('Не удалось сохранить отметку на устройстве', true)
      }
    },
  })
  button.dataset.homeworkKey = key
  button.dataset.homeworkId = id
  if (compact) button.setAttribute('aria-label', 'Готово · ' + h.subject)
  const paint = (done, target = button) => {
    target.setAttribute('aria-pressed', String(done))
    target.replaceChildren(icon(done ? 'complete' : 'done', 18))
    if (!target.classList.contains('is-compact')) target.append(done ? 'Выполнено' : 'Отметить выполненным')
  }
  try {
    paint(read().has(id))
  } catch {
    return null
  }
  return button
}

export function renderHwCard(h, { showDue = true, groupId = '', canDelete = false } = {}) {
  const by = (h?.authorLabel || '').trim()
  const showBy = by && !/^староста$/i.test(by)
  return el('div', { className: 'card hw-card' }, [
    el('div', { className: 'hw-card-head' }, [
      PROFILE_AVATARS ? renderHwToggleAvatar(h) : null,
      el('h3', { text: subjectLabel(h.subject) }),
    ]),
    PROFILE_AVATARS && showBy
      ? el('p', {
          className: 'muted hw-card-by',
          text: `от ${by}`,
        })
      : null,
    showDue && h.dueDate
      ? el('p', { className: 'muted', text: `на ${formatDateRu(h.dueDate)}` })
      : null,
    h.text && h.text.trim() ? linkifyHwText(h.text, 'hw-text') : null,
    renderHwAttachments(h.attachments, h.images),
    homeworkCheck(h, groupId),
    canDelete
      ? el('button', {
          type: 'button',
          className: 'muted',
          style: 'display:block;margin-top:4px',
          text: 'Удалить',
          onClick: async (e) => {
            e.stopPropagation()
            if (!confirm('Удалить это ДЗ? Отменить будет нельзя.')) return
            try {
              await deleteHomework(groupId, h.id)
              flash('ДЗ удалено')
            } catch (err) {
              flash(err.message, true)
            }
          },
        })
      : null,
  ])
}

/** Подтянуть статус построения дня (отмена + расход) без блокировки UI. */
let formationLoadKey = ''
let formationLoadToken = ''
let formationLoadVersion = 0
