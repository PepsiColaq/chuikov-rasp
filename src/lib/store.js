import { createVisitTracker } from './visit-tracking.js'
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
    sessionLessons = snap?.sessionLessons || []
  }

  const cachedSnap = loadOfflineSnap()
  const cachedNews = Array.isArray(cachedSnap?.news) ? cachedSnap.news : []
  const cachedPrograms = Array.isArray(cachedSnap?.programs) ? cachedSnap.programs : []

  return {
    version: DB_VERSION,
    semesterLabel,
    siteEnabled,
    closedMessage,
    ...settings,
    adminCodeHash: '',
    groups,
    lessons,
    sessionLessons,
    homework,
    overrides,
    // Лента новостей грузится отдельно (refreshNews). Пока ответа нет (медленная
    // сеть/офлайн), показываем последние сохранённые новости, а не пустоту.
    news: cachedNews,
    programs: cachedPrograms,
    audit: [],
    remote: true,
    offline: false,
    savedAt: Date.now(),
  }
}

async function loadFromSupabaseWithRetry() {
  let lastErr
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await loadFromSupabase()
    } catch (e) {
      lastErr = e
      if (attempt < 3) await sleep(1200)
    }
  }
  throw lastErr
}

let reconnectTimer = null
function startBackgroundReconnect() {
  if (reconnectTimer || typeof window === 'undefined') return
  reconnectTimer = setInterval(() => {
    tryReconnect().then((ok) => {
      if (ok) {
        clearInterval(reconnectTimer)
        reconnectTimer = null
        window.dispatchEvent(new CustomEvent('rasp-reconnected'))
      }
    })
  }, 8000)
}

function baseFromSeedAndSnap() {
  const seed = buildLocalSeed()
  const snap = loadOfflineSnap()
  // Нет кэша → считаем сайт открытым (не мигаем заглушкой до ответа сервера).
  // В кэше false только если сервер уже подтверждал выключение.
  const siteEnabled = snap ? snap.siteEnabled !== false : true
  const settings = settingsFromMeta(
    {
      winterSnowEnabled: snap?.winterSnowEnabled ?? seed.winterSnowEnabled,
      winterGarlandEnabled: snap?.winterGarlandEnabled ?? seed.winterGarlandEnabled,
      homeNoLessonsText: snap?.homeNoLessonsText ?? seed.homeNoLessonsText,
      homeNoLessonsUntil: snap?.homeNoLessonsUntil ?? seed.homeNoLessonsUntil,
      formationAutofill: snap?.formationAutofill ?? seed.formationAutofill,
      formationAutofillMinutes: snap?.formationAutofillMinutes ?? seed.formationAutofillMinutes,
      formationAutofillNeedsMarks: snap?.formationAutofillNeedsMarks ?? seed.formationAutofillNeedsMarks,
      formationFaculties: snap?.formationFaculties?.length ? snap.formationFaculties : seed.formationFaculties,
      sessionStart: snap?.sessionStart ?? seed.sessionStart,
      sessionEnd: snap?.sessionEnd ?? seed.sessionEnd,
      sessionLabel: snap?.sessionLabel ?? seed.sessionLabel,
    },
    { ...DEFAULT_SETTINGS },
  )
  return {
    version: DB_VERSION,
    semesterLabel: snap?.semesterLabel || seed.semesterLabel,
    siteEnabled,
    closedMessage: snap?.closedMessage || 'Сайт временно закрыт. Зайдите позже.',
    ...settings,
    adminCodeHash: seed.adminCodeHash || '',
    groups: snap?.groups?.length ? snap.groups : seed.groups,
    lessons: snap?.lessons?.length ? snap.lessons : seed.lessons,
    sessionLessons: snap?.sessionLessons || [],
    homework: snap?.homework || [],
    overrides: snap?.overrides || [],
    news: snap?.news || [],
    programs: snap?.programs || [],
    audit: [],
    remote: true,
    offline: false,
    connectionError: null,
    quietSync: true,
    savedAt: snap?.savedAt || null,
  }
}

function loadRaw() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
  } catch {
    return null
  }
}

function saveRaw(data) {
  if (data.remote) return
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
}

let db = null

export function isRemoteMode() {
  return !!(db && db.remote && !db.offline)
}

export function isOfflineMode() {
  // Баннер «нет связи» только когда браузер сам говорит, что сети нет
  return !!(db && (db.offline || networkLooksOffline()))
}

export function getConnectionError() {
  if (networkLooksOffline()) return OFFLINE_MSG
  // Не пугаем, если LTE есть, а сервер просто долго отвечает
  return null
}

export function getOfflineSavedAt() {
  return db?.savedAt || null
}

export function bootFromCache() {
  if (db?.groups?.length) return true
  db = baseFromSeedAndSnap()
  return true
}

export async function initStore() {
  if (supabaseConfigured) {
    if (!db?.groups?.length) db = baseFromSeedAndSnap()

    try {
      const remote = await loadFromSupabase()
      db = remote
      db.offline = false
      db.quietSync = false
      db.connectionError = null
      saveOfflineSnap(db)
      try {
        localStorage.removeItem(STORAGE_KEY)
      } catch {
        /* ignore */
      }
      return db
    } catch (e) {
      console.warn('Supabase load failed', e)
      if (!db?.groups?.length) db = baseFromSeedAndSnap()
      db.quietSync = false
      // Расписание уже на экране из seed/кэша — не орём «нет связи» при живом LTE
      if (networkLooksOffline()) {
        db.offline = true
        db.connectionError = OFFLINE_MSG
      } else {
        db.offline = false
        db.connectionError = null
        db.remote = true
      }
      startBackgroundReconnect()
      return db
    }
  }
  db = loadRaw()
  if (!db || db.version !== DB_VERSION || db.remote) {
    db = buildLocalSeed()
    saveRaw(db)
  }
  db.connectionError = null
  db.offline = false
  return db
}

export async function goOfflineUi() {
  if (!db) return
  if (!networkLooksOffline()) {
    // LTE «есть», просто фоновый ретрай — без красной плашки
    startBackgroundReconnect()
    return
  }
  db.offline = true
  db.connectionError = OFFLINE_MSG
  startBackgroundReconnect()
}

export async function tryReconnect() {
  if (!supabaseConfigured) return false
  try {
    const next = await loadFromSupabase()
    db = next
    db.offline = false
    db.connectionError = null
    db.quietSync = false
    saveOfflineSnap(db)
    if (reconnectTimer) {
      clearInterval(reconnectTimer)
      reconnectTimer = null
    }
    return true
  } catch {
    return false
  }
}

export async function refreshMutable(groupIdHint = null) {
  if (!supabaseConfigured || !db) return false
  const gid =
    groupIdHint ||
    (typeof localStorage !== 'undefined' ? localStorage.getItem('rasp_selected_group_v3') : '') ||
    ''

  let hwQ = supabase.from('homework').select('*').order('created_at', { ascending: false }).limit(400)
  let ovrQ = supabase.from('overrides').select('*').order('on_date', { ascending: false }).limit(400)
  if (gid) {
    hwQ = hwQ.eq('group_id', gid)
    ovrQ = ovrQ.eq('group_id', gid)
  }

  const [hwRes, ovrRes] = await Promise.all([hwQ, ovrQ])
  if (hwRes.error) throw hwRes.error
  if (ovrRes.error) throw ovrRes.error

  const mappedHw = (hwRes.data || []).map((h) => mapHomeworkRow(h))
  const mappedOvr = (ovrRes.data || []).map((o) => ({
    id: o.id,
    groupId: o.group_id,
    lessonId: o.lesson_id,
    date: o.on_date,
    type: o.type,
    newRoom: o.new_room || '',
    newSubject: o.new_subject || '',
    note: o.note || '',
  }))

  if (gid) {
    // Keep other groups' cached rows; replace only current group (less load + no flicker).
    db.homework = [...(db.homework || []).filter((h) => h.groupId !== gid), ...mappedHw]
    db.overrides = [...(db.overrides || []).filter((o) => o.groupId !== gid), ...mappedOvr]
  } else {
    db.homework = mappedHw
    db.overrides = mappedOvr
  }
  db.remote = true
  db.offline = false
  db.connectionError = null
  db.savedAt = Date.now()
  saveOfflineSnap(db)
  return true
}

export function getDefaultGroupId() {
  // Не подставляем «любимую» группу — человек сам выбирает при входе
  return ''
}

export function getDb() {
  return db
}

/** Natural order: ПД1, ПД2 … ПД9, ПД10 (not ПД1, ПД10, ПД2) */
export function listGroups() {
  return [...db.groups]
    .filter((g) => g.active)
    .sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true, sensitivity: 'base' }))
}

export function getGroup(id) {
  return db.groups.find((g) => g.id === id) || null
}

export function findGroupByName(name) {
  const n = sanitizeText(name, LIMITS.groupName).toLowerCase()
  return db.groups.find((g) => g.name.toLowerCase() === n) || null
}

export function getLessons(groupId, day) {
  return db.lessons
    .filter((l) => l.groupId === groupId && (day == null || l.day === day))
    .sort((a, b) => a.start.localeCompare(b.start))
}

export function getOverridesForDate(groupId, dateStr) {
  return db.overrides.filter((o) => o.groupId === groupId && o.date === dateStr)
}

/* ── Сессионное расписание (дата + время, из Excel) ─────────────────── */

function isoOf(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || ''))
  return m ? `${m[1]}-${m[2]}-${m[3]}` : ''
}

function dowFromIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return 0
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0)
  const js = d.getDay()
  return js === 0 ? 7 : js
}

function sessionToLesson(row, dow) {
  return {
    id: row.id,
    groupId: row.groupId,
    day: dow,
    start: row.start,
    end: row.end || row.start,
    subject: row.subject,
    teacher: row.teacher || '',
    room: row.room || '',
    remote: !!row.remote,
    weekType: 'every',
    pair: null,
    session: true,
    kind: row.kind || '',
    date: row.date,
  }
}

/** Сессионные пары группы на конкретную дату (уже отсортированные). */
export function getSessionLessons(groupId, dateStr) {
  const iso = isoOf(dateStr)
  if (!iso || !db?.sessionLessons?.length) return []
  return db.sessionLessons
    .filter((r) => r.groupId === groupId && r.date === iso)
    .sort((a, b) => a.start.localeCompare(b.start))
}

/**
 * Пары группы на дату: сессионные, если они есть, иначе недельный шаблон.
 * Именно это должно вызывать расписание — иначе в сессию показывался бы
 * обычный семестр.
 *
 * Внутри волны сессии и в каникулах между волнами семестровый шаблон НЕ
 * подставляем: раньше 29 декабря показывались пары вторника из семестра,
 * хотя занятий в этот день нет.
 */
export function lessonsForDate(groupId, dateStr) {
  const iso = isoOf(dateStr)
  const dow = dowFromIso(iso)
  const session = getSessionLessons(groupId, iso)
  if (session.length) return session.map((r) => sessionToLesson(r, dow))
  const status = sessionStatusForGroup(groupId, iso)
  if (status && (status.kind === 'wave' || status.kind === 'gap')) return []
  if (!dow || dow === 7) return []
  return getLessons(groupId, dow)
}

/** Есть ли вообще загруженная сессия (для баннера/подписи). */
export function getSessionInfo() {
  const rows = db?.sessionLessons || []
  if (!rows.length) return { count: 0, start: '', end: '', label: '', batches: [] }
  const dates = [...new Set(rows.map((r) => r.date).filter(Boolean))].sort()
  const batches = [...new Set(rows.map((r) => r.batchId).filter(Boolean))]
  return {
    count: rows.length,
    start: dates[0] || '',
    end: dates[dates.length - 1] || '',
    label: db?.sessionLabel || '',
    batches,
  }
}

/** Все даты сессионных пар группы — чтобы календарь знал, где точки. */
export function sessionDatesForGroup(groupId) {
  const out = new Set()
  for (const r of db?.sessionLessons || []) {
    if (r.groupId === groupId && r.date) out.add(r.date)
  }
  return out
}

/**
 * Волны сессии группы: непрерывные отрезки дат, где есть сессионные пары.
 * Разрыв больше 7 дней считается каникулами и начинает новую волну —
 * у 0903-ПД3 это 14–25 декабря и 11–15 января.
 *
 * Пустые дни внутри волны (суббота/воскресенье) волну не рвут: между
 * парами 19 и 22 декабря всего 3 дня, это одна сессия.
 */
export function sessionWavesForGroup(groupId) {
  const dates = [...sessionDatesForGroup(groupId)].sort()
  if (!dates.length) return []
  const DAY = 86400000
  const at = (iso) => new Date(`${iso}T12:00:00`).getTime()
  const waves = []
  let cur = { start: dates[0], end: dates[0], dates: [dates[0]] }
  for (let i = 1; i < dates.length; i++) {
    const gapDays = Math.round((at(dates[i]) - at(cur.end)) / DAY)
    if (gapDays > 7) {
      waves.push(cur)
      cur = { start: dates[i], end: dates[i], dates: [dates[i]] }
    } else {
      cur.end = dates[i]
      cur.dates.push(dates[i])
    }
  }
  waves.push(cur)
  return waves
}

/**
 * Что происходит у группы в конкретную дату:
 *   { kind: 'date' }  — есть сессионная пара (показываем её);
 *   { kind: 'wave' }  — будний день внутри волны, но пары нет;
 *   { kind: 'gap', next } — каникулы между волнами, next = дата начала следующей;
 *   { kind: 'after' } — сессия закончилась;
 *   null              — дата вне сессии, работаем как обычный семестр.
 */
export function sessionStatusForGroup(groupId, dateStr) {
  const iso = isoOf(dateStr)
  if (!iso) return null
  const waves = sessionWavesForGroup(groupId)
  if (!waves.length) return null
  if (getSessionLessons(groupId, iso).length) return { kind: 'date' }

  const inWave = waves.find((w) => iso >= w.start && iso <= w.end)
  if (inWave) return { kind: 'wave', wave: inWave }

  // Между волнами — каникулы. Границы включаем: 26.12 уже не сессия.
  for (let i = 0; i < waves.length - 1; i++) {
    if (iso > waves[i].end && iso < waves[i + 1].start) {
      return { kind: 'gap', prev: waves[i], next: waves[i + 1] }
    }
  }
  if (iso > waves[waves.length - 1].end) {
    return { kind: 'after', last: waves[waves.length - 1] }
  }
  return null
}

/** Все сессионные пары группы — для списка «Сессия». */
export function sessionLessonsForGroup(groupId) {
  if (!db?.sessionLessons?.length) return []
  return db.sessionLessons
    .filter((r) => r.groupId === groupId && r.date)
    .sort((a, b) => (a.date === b.date ? a.start.localeCompare(b.start) : a.date.localeCompare(b.date)))
}

/**
 * Живёт ли группа в этот день по обычному семестровому шаблону.
 * В день сессии, внутри волны сессии и в каникулах между волнами
 * семестровые пары показывать нельзя — иначе справочник преподавателей
 * и аудиторий и «свободные кабинеты» видят «призраков» семестра.
 */
export function isSemesterDay(groupId, dateStr) {
  const iso = isoOf(dateStr)
  if (!iso) return false
  if (getSessionLessons(groupId, iso).length) return false
  const status = sessionStatusForGroup(groupId, iso)
  if (status && (status.kind === 'wave' || status.kind === 'gap')) return false
  return true
}

/** Кэширующая обёртка вокруг isSemesterDay для одного прохода по всем группам. */
function semesterDayChecker(iso) {
  const cache = new Map()
  return (groupId) => {
    if (cache.has(groupId)) return cache.get(groupId)
    const ok = isSemesterDay(groupId, iso)
    cache.set(groupId, ok)
    return ok
  }
}

/* ── Настройки сайта (главная, построения, сессия) ──────────────────── */

export function getAppSettings() {
  if (!db) return { ...DEFAULT_SETTINGS }
  return settingsFromMeta(db, { ...DEFAULT_SETTINGS })
}

/**
 * Обновить настройки. Требует админ-токен; после успеха локальная копия
 * обновляется сразу, чтобы UI не ждал перезагрузки.
 */
export async function setAppSettings(patch = {}) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token || session.role !== 'admin') throw new Error('Нужен вход админа')
  const { data, error } = await withTimeout(
    supabase.rpc('rasp_set_app_settings', { p_token: session.token, p_patch: patch }),
    15000,
    'сохранения настроек',
  )
  if (error) {
    const msg = rpcErrorMessage(error)
    if (/could not find|does not exist|schema cache/i.test(msg)) {
      throw new Error('На сервере нет настроек v150 — выполни supabase/v150_features.sql в Supabase')
    }
    throw new Error(msg)
  }
  const meta = parseMetaPayload(data)
  if (db) {
    const next = settingsFromMeta(meta, getAppSettings())
    Object.assign(db, next)
    saveOfflineSnap(db)
  }
  return getAppSettings()
}

/**
 * Порядок строк для импорта с заменой: в первую пачку (≤ size) обязательно
 * кладём по одной строке на каждую группу и на каждую дату файла.
 * SQL rasp_import_session удаляет старые пары только в разрезе
 * `даты × группы` из ПЕРВОЙ пачки; без покрывающего набора группы,
 * которых нет в первой пачке, оставались бы со старыми парами + новыми (дубли).
 */
export function planSessionImportOrder(rows, size) {
  const list = Array.isArray(rows) ? rows : []
  const limit = Math.max(1, Number(size) || 400)
  if (list.length <= limit) return list
  const picked = new Array(list.length).fill(false)
  const cover = []
  const seenGroups = new Set()
  const seenDates = new Set()
  for (let i = 0; i < list.length; i++) {
    const r = list[i]
    const g = r?.groupId
    const d = r?.date
    let take = false
    if (g && !seenGroups.has(g)) {
      seenGroups.add(g)
      take = true
    }
    if (d && !seenDates.has(d)) {
      seenDates.add(d)
      take = true
    }
    if (take) {
      picked[i] = true
      cover.push(r)
      if (cover.length >= limit) break
    }
  }
  const rest = []
  for (let i = 0; i < list.length; i++) {
    if (!picked[i]) rest.push(list[i])
  }
  return cover.concat(rest)
}

/**
 * Импорт пачки сессионных пар. rows: [{groupId,date,start,end,subject,teacher,room,kind,remote}]
 * replace = true — сначала снести всё за эти же даты у этих же групп.
 */
export async function importSessionLessons(rows, { replace = true, batch = '', chunkSize = 400 } = {}) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token) throw new Error('Сначала войди')
  const list = Array.isArray(rows) ? rows : []
  if (!list.length) throw new Error('Нечего импортировать')

  const size = Math.max(50, Number(chunkSize) || 400)
  // При замене первая пачка обязана покрыть все группы и даты файла,
  // иначе старые пары части групп не удалятся и появятся дубли.
  const ordered = replace ? planSessionImportOrder(list, size) : list
  let batchId = String(batch || '').trim()
  let imported = 0
  let skipped = 0

  for (let from = 0; from < ordered.length; from += size) {
    const chunk = ordered.slice(from, from + size)
    const first = from === 0
    const { data, error } = await withTimeout(
      supabase.rpc('rasp_import_session', {
        p_token: session.token,
        p_batch: batchId || '',
        p_rows: chunk,
        // Сносим старое только на первой пачке: иначе следующие удалят
        // то, что эта же операция только что вставила за те же даты.
        p_replace: !!replace && first,
      }),
      60000,
      'импорта расписания',
    )
    if (error) {
      const msg = rpcErrorMessage(error)
      if (/could not find|does not exist|schema cache/i.test(msg)) {
        throw new Error('На сервере нет таблицы сессии — выполни supabase/v150_features.sql в Supabase')
      }
      throw new Error(msg)
    }
    let payload = data
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload)
      } catch {
        /* keep */
      }
    }
    if (Array.isArray(payload)) payload = payload[0]
    if (!batchId && payload?.batch) batchId = String(payload.batch)
    imported += Number(payload?.imported || 0)
    skipped += Number(payload?.skipped || 0)
  }

  await refreshSessionLessons()
  return { imported, skipped, batch: batchId }
}

/** Откат импорта по batch_id. */
export async function deleteSessionBatch(batchId) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token) throw new Error('Сначала войди')
  const id = String(batchId || '').trim()
  if (!id) throw new Error('Не указана пачка импорта')
  const { data, error } = await withTimeout(
    supabase.rpc('rasp_delete_session_batch', { p_token: session.token, p_batch: id }),
    15000,
    'отмены импорта',
  )
  if (error) throw new Error(rpcErrorMessage(error))
  let payload = data
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload)
    } catch {
      /* keep */
    }
  }
  if (Array.isArray(payload)) payload = payload[0]
  await refreshSessionLessons()
  return payload || { deleted: 0 }
}

/** Перечитать сессионные пары с сервера (после импорта или в фоне). */
export async function refreshSessionLessons({strict = false} = {}) {
  if (!supabaseConfigured || !supabase || !db) return 0
  const { data, error } = await supabase
    .from('session_lessons')
    .select('id,group_id,on_date,start_time,end_time,subject,teacher,room,kind,remote,batch_id')
    .order('on_date', { ascending: true })
  if (error && strict) throw error
  if (error) return db.sessionLessons?.length || 0
  db.sessionLessons = (data || []).map(mapSessionRow)
  saveOfflineSnap(db)
  return db.sessionLessons.length
}

let sessionCloudStamp = null

/**
 * Дешёвый опрос: 1 строка + count. Полную выгрузку сессии (600+ строк) делаем
 * только когда на сервере что-то реально поменялось (новый импорт/откат).
 */
export async function refreshSessionLessonsIfChanged() {
  if (!supabaseConfigured || !supabase || !db) return false
  try {
    const { data, count, error } = await supabase
      .from('session_lessons')
      .select('created_at', { count: 'exact' })
      .order('created_at', { ascending: false })
      .limit(1)
    if (error) return false
    const stamp = `${count ?? ''}|${data?.[0]?.created_at || ''}`
    if (sessionCloudStamp === stamp) return false
    sessionCloudStamp = stamp
    const sig = () =>
      JSON.stringify((db.sessionLessons || []).map((r) => [r.id, r.date, r.start, r.end, r.subject, r.teacher, r.room, r.kind]))
    const before = sig()
    await refreshSessionLessons()
    return sig() !== before
  } catch {
    return false
  }
}

function cleanTeacherName(raw) {
  return String(raw || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .trim()
}

function normalizeTeacherKey(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[.\u00a0]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Ключ преподавателя «фамилия + инициалы»: «Батурин Е.В.» и
 * «Батурин Евгений Валерьевич» дают один и тот же ключ «батурин ев».
 */
function teacherCanonKey(raw) {
  const parts = normalizeTeacherKey(raw).split(' ').filter(Boolean)
  if (!parts.length) return ''
  const surname = parts[0]
  const initials = parts
    .slice(1, 3)
    .map((p) => p[0] || '')
    .join('')
  return initials ? `${surname} ${initials}` : surname
}

/** Опечатки, которые встречаются в файлах расписания. */
const TEACHER_KEY_FIX = {
  'басхакова св': 'баскакова св',
  'мишенева оо': 'мишенева оа',
  'тимченкова ап': 'тимченкова сп',
}

function teacherKey(raw) {
  const k = teacherCanonKey(raw)
  return TEACHER_KEY_FIX[k] || k
}

const FULL_TEACHER_LIST = Array.isArray(TEACHERS_FULL)
  ? TEACHERS_FULL.map((x) => cleanTeacherName(x)).filter(Boolean)
  : []
const TEACHERS_FULL_STORAGE_KEY = 'rasp_teachers_full_v1'

let fullTeachersMap = null

function buildFullTeachersMap(extraNames) {
  const map = new Map()
  for (const name of [...FULL_TEACHER_LIST, ...(extraNames || [])]) {
    const k = teacherKey(name)
    if (k && !map.has(k)) map.set(k, name)
  }
  return map
}

function readStoredFullTeachers() {
  try {
    const raw = JSON.parse(localStorage.getItem(TEACHERS_FULL_STORAGE_KEY) || 'null')
    if (Array.isArray(raw)) return raw.map((x) => cleanTeacherName(x)).filter(Boolean)
  } catch {
    /* ignore */
  }
  return []
}

function getFullTeachersMap() {
  if (fullTeachersMap) return fullTeachersMap
  fullTeachersMap = buildFullTeachersMap(readStoredFullTeachers())
  return fullTeachersMap
}

/** Обновить список полных ФИО (например, со второго листа таблицы сессии). */
export function setFullTeacherNames(names) {
  const list = (Array.isArray(names) ? names : [])
    .map((x) => cleanTeacherName(x))
    .filter(Boolean)
  if (!list.length) return
  const stored = readStoredFullTeachers()
  const seen = new Set()
  const merged = []
  // Новые имена идут первыми: если в свежем файле ФИО поправили — возьмётся новое.
  for (const name of [...list, ...stored]) {
    const k = teacherKey(name)
    if (!k || seen.has(k)) continue
    seen.add(k)
    merged.push(name)
  }
  try {
    localStorage.setItem(TEACHERS_FULL_STORAGE_KEY, JSON.stringify(merged))
  } catch {
    /* ignore */
  }
  fullTeachersMap = buildFullTeachersMap(merged)
}

/** Полное ФИО преподавателя, если оно известно; иначе — как в расписании. */
export function teacherFullName(raw) {
  const clean = cleanTeacherName(raw)
  const k = teacherKey(clean)
  if (!k) return clean
  return getFullTeachersMap().get(k) || clean
}

function teacherForms(name) {
  const out = new Set()
  const clean = cleanTeacherName(name)
  if (clean) out.add(clean)
  const full = teacherFullName(clean)
  if (full) out.add(full)
  return [...out]
}

function teacherMatchesQuery(teacher, query) {
  const q = normalizeTeacherKey(query)
  if (!q) return false
  const qParts = q.split(' ').filter(Boolean)
  if (!qParts.length) return false
  for (const form of teacherForms(teacher)) {
    const t = normalizeTeacherKey(form)
    if (!t) continue
    if (t === q || t.includes(q)) return true
    const tParts = t.split(' ').filter(Boolean)
    // Каждое слово запроса — начало какого-то слова ФИО (фамилия, имя, отчество).
    if (qParts.every((qp) => tParts.some((tp) => tp.startsWith(qp)))) return true
    // Ввод без пробела: «батуринев» / «евгв» — сравниваем склейку.
    if (tParts.join('').includes(qParts.join(''))) return true
  }
  return false
}

function teacherKeysInDb() {
  const keys = new Map()
  const add = (raw) => {
    const clean = cleanTeacherName(raw)
    if (!clean) return
    const k = teacherKey(clean)
    if (k && !keys.has(k)) keys.set(k, teacherFullName(clean))
  }
  for (const l of db?.lessons || []) add(l.teacher)
  for (const l of db?.sessionLessons || []) add(l.teacher)
  return keys
}

/** Уникальные преподаватели из расписания всех групп (полные ФИО, если известны). */
export function listTeachers() {
  if (!db?.lessons && !db?.sessionLessons) return []
  return [...teacherKeysInDb().values()].sort((a, b) =>
    a.localeCompare(b, 'ru', { sensitivity: 'base' }),
  )
}

/** Подсказки ФИО по вводу (по фамилии, имени или отчеству) */
export function suggestTeachers(query, limit = 10) {
  const q = normalizeTeacherKey(query)
  if (!q) return []
  return listTeachers()
    .filter((name) => teacherMatchesQuery(name, q))
    .slice(0, limit)
}

/**
 * Пары преподавателя на дату по всем группам (с учётом замен и сессии).
 * @returns {{ dayNum: number, slots: object[] }}
 */
export function findTeacherSlots(query, dateStr) {
  const q = normalizeTeacherKey(query)
  if ((!db?.lessons && !db?.sessionLessons) || q.length < 1 || !dateStr) {
    return { dayNum: 0, slots: [] }
  }

  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr).slice(0, 10))
  if (!m) return { dayNum: 0, slots: [] }
  const iso = `${m[1]}-${m[2]}-${m[3]}`
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0)
  const js = dt.getDay()
  const dayNum = js === 0 ? 7 : js

  const groupsById = new Map((db.groups || []).map((g) => [g.id, g]))
  const slots = []
  const isSemester = semesterDayChecker(iso)

  // Обычный семестр — по дню недели (только если группа в этот день не на сессии).
  for (const lesson of db.lessons || []) {
    if (Number(lesson.day) !== dayNum) continue
    if (!isSemester(lesson.groupId)) continue
    const teacher = cleanTeacherName(lesson.teacher)
    if (!teacher) continue
    if (!teacherMatchesQuery(teacher, q)) continue
    const ovList = getOverridesForDate(lesson.groupId, iso)
    const ov = ovList.find((o) => o.lessonId === lesson.id)
    const view = resolveLesson(lesson, ov)
    const group = groupsById.get(lesson.groupId)
    slots.push({
      teacher: teacherFullName(teacher),
      shortTeacher: teacher,
      start: lesson.start,
      end: lesson.end,
      subject: view.effectiveSubject,
      room: view.effectiveRoom || (lesson.remote ? 'дистанционно' : ''),
      groupName: group?.name || '',
      cancelled: !!view.cancelled,
      overrideType: view.overrideType,
      subjectChanged: view.overrideType === 'subject' || view.overrideType === 'subject_and_room',
      note: ov?.note || view.note || '',
      remote: !!lesson.remote && !view.effectiveRoom,
      session: false,
    })
  }

  // Сессия — по конкретной дате.
  for (const row of db.sessionLessons || []) {
    if (row.date !== iso) continue
    const teacher = cleanTeacherName(row.teacher)
    if (!teacher) continue
    if (!teacherMatchesQuery(teacher, q)) continue
    const ovList = getOverridesForDate(row.groupId, iso)
    const ov = ovList.find((o) => o.lessonId === row.id)
    const lesson = sessionToLesson(row, dayNum)
    const view = resolveLesson(lesson, ov)
    const group = groupsById.get(row.groupId)
    slots.push({
      teacher: teacherFullName(teacher),
      shortTeacher: teacher,
      start: row.start,
      end: row.end || row.start,
      subject: view.effectiveSubject,
      room: view.effectiveRoom || (row.remote ? 'дистанционно' : ''),
      groupName: group?.name || '',
      cancelled: !!view.cancelled,
      overrideType: view.overrideType,
      subjectChanged: view.overrideType === 'subject' || view.overrideType === 'subject_and_room',
      note: ov?.note || view.note || '',
      remote: !!row.remote && !view.effectiveRoom,
      session: true,
      kind: row.kind || '',
    })
  }

  slots.sort(
    (a, b) =>
      a.start.localeCompare(b.start) ||
      a.groupName.localeCompare(b.groupName, 'ru', { numeric: true }) ||
      a.teacher.localeCompare(b.teacher, 'ru'),
  )
  return { dayNum, slots }
}

/** Ближайшие дни с парами этого препода (включая fromDate). */
export function findTeacherUpcoming(query, fromDate, horizonDays = 14) {
  const q = normalizeTeacherKey(query)
  if (!q || !fromDate) return []
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fromDate).slice(0, 10))
  if (!m) return []
  const base = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0)
  const out = []
  const scan = (days) => {
    for (let i = 0; i < days; i++) {
      const d = new Date(base)
      d.setDate(base.getDate() + i)
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      if (out.some((x) => x.date === iso)) continue
      const { dayNum, slots } = findTeacherSlots(q, iso)
      if (!slots.length) continue
      out.push({ date: iso, dayNum, slots })
    }
  }
  scan(Math.max(1, Number(horizonDays) || 14))
  // В каникулы между волнами сессии 14 дней могут не захватить пары — досматриваем до 45 дней.
  if (!out.length) scan(45)
  return out
}

function normalizeRoomKey(room) {
  return String(room || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    // Латинские A/а в файлах: «218A» и «218А» — один и тот же кабинет.
    .replace(/a/g, 'а')
    .replace(/\s+/g, ' ')
    .trim()
}

function isUsableRoom(room, remote) {
  const r = String(room || '').trim()
  if (!r) return false
  const key = normalizeRoomKey(r)
  if (!key) return false
  if (key === 'дистанционно' || key === 'дистант' || key === 'online' || key === 'онлайн') return false
  if (remote && !r) return false
  return true
}

/** Все аудитории из расписания — семестр + сессия (уникальные). */
export function listScheduleRooms() {
  if (!db?.lessons && !db?.sessionLessons) return []
  const map = new Map()
  const add = (l) => {
    if (!isUsableRoom(l.room, l.remote)) return
    const r = String(l.room).trim()
    const key = normalizeRoomKey(r)
    const prev = map.get(key)
    // Если встретили «218А» (кириллица) — она красивее латинской «218A».
    if (!prev || (/[A-Za-z]/.test(prev) && !/[A-Za-z]/.test(r))) map.set(key, r)
  }
  for (const l of db.lessons || []) add(l)
  for (const l of db.sessionLessons || []) add(l)
  return [...map.values()].sort((a, b) =>
    a.localeCompare(b, 'ru', { numeric: true }),
  )
}

/** Уникальные слоты пар на дату (семестр по дню недели + сессия на эту дату). */
export function listDayPairSlots(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').slice(0, 10))
  if (!m || (!db?.lessons && !db?.sessionLessons)) return []
  const iso = `${m[1]}-${m[2]}-${m[3]}`
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0)
  const js = dt.getDay()
  const dayNum = js === 0 ? 7 : js
  if (dayNum === 7) return []
  const map = new Map()
  const add = (l) => {
    const start = String(l.start || '').trim()
    const end = String(l.end || '').trim()
    if (!start || !end) return
    const key = `${start}|${end}`
    if (!map.has(key)) map.set(key, { start, end, key })
  }
  const isSemester = semesterDayChecker(iso)
  for (const l of db.lessons || []) {
    if (Number(l.day) !== dayNum) continue
    if (!isSemester(l.groupId)) continue
    add(l)
  }
  for (const r of db.sessionLessons || []) {
    if (r.date !== iso) continue
    add(r)
  }
  return [...map.values()].sort((a, b) => a.start.localeCompare(b.start))
}

/** Подсказки аудиторий по вводу: «21» → 210, 214… */
export function suggestRooms(query, limit = 12) {
  const q = normalizeRoomKey(query)
  if (!q) return []
  const all = listScheduleRooms()
  const starts = all.filter((r) => normalizeRoomKey(r).startsWith(q))
  const contains = all.filter(
    (r) => !normalizeRoomKey(r).startsWith(q) && normalizeRoomKey(r).includes(q),
  )
  return [...starts, ...contains].slice(0, limit)
}

/**
 * Кто в какой аудитории на дату (с учётом замен и сессии).
 * Возвращает все пары этого дня, отфильтрованные по номеру кабинета.
 * @returns {{ dayNum: number, slots: object[] }}
 */
export function findRoomSlots(query, dateStr) {
  const q = normalizeRoomKey(query)
  if ((!db?.lessons && !db?.sessionLessons) || !q || !dateStr) {
    return { dayNum: 0, slots: [] }
  }

  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr).slice(0, 10))
  if (!m) return { dayNum: 0, slots: [] }
  const iso = `${m[1]}-${m[2]}-${m[3]}`
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0)
  const js = dt.getDay()
  const dayNum = js === 0 ? 7 : js

  const groupsById = new Map((db.groups || []).map((g) => [g.id, g]))
  const slots = []

  const push = (lesson, view, teacherRaw, extra = {}) => {
    const room = String(view.effectiveRoom || '').trim()
    if (!isUsableRoom(room, lesson.remote && !room)) return
    const key = normalizeRoomKey(room)
    // точное совпадение номера или вхождение («210» найдёт «210а»)
    if (key !== q && !key.includes(q)) return
    const group = groupsById.get(lesson.groupId)
    slots.push({
      room,
      start: lesson.start,
      end: lesson.end,
      subject: view.effectiveSubject,
      teacher: teacherFullName(teacherRaw),
      shortTeacher: cleanTeacherName(teacherRaw),
      groupName: group?.name || '',
      groupId: lesson.groupId,
      cancelled: !!view.cancelled,
      overrideType: view.overrideType,
      subjectChanged: view.overrideType === 'subject' || view.overrideType === 'subject_and_room',
      note: view.note || '',
      remote: !!lesson.remote && !room,
      ...extra,
    })
  }

  const isSemester = semesterDayChecker(iso)
  if (dayNum !== 7) {
    for (const lesson of db.lessons || []) {
      if (Number(lesson.day) !== dayNum) continue
      if (!isSemester(lesson.groupId)) continue
      const ovList = getOverridesForDate(lesson.groupId, iso)
      const ov = ovList.find((o) => o.lessonId === lesson.id)
      const view = resolveLesson(lesson, ov)
      push(lesson, { ...view, note: ov?.note || view.note || '' }, lesson.teacher, { session: false })
    }
  }

  for (const row of db.sessionLessons || []) {
    if (row.date !== iso) continue
    const ovList = getOverridesForDate(row.groupId, iso)
    const ov = ovList.find((o) => o.lessonId === row.id)
    const lesson = sessionToLesson(row, dayNum)
    const view = resolveLesson(lesson, ov)
    push(lesson, { ...view, note: ov?.note || view.note || '' }, row.teacher, {
      session: true,
      kind: row.kind || '',
    })
  }

  slots.sort(
    (a, b) =>
      a.start.localeCompare(b.start) ||
      a.groupName.localeCompare(b.groupName, 'ru', { numeric: true }),
  )
  return { dayNum, slots }
}

/**
 * Занятость аудиторий на дату в слоте start–end (с учётом замен).
 * @returns {{ dayNum: number, free: string[], busy: { room: string, lessons: object[] }[] }}
 */
export function findFreeRooms(dateStr, start, end) {
  const empty = { dayNum: 0, free: [], busy: [] }
  if ((!db?.lessons && !db?.sessionLessons) || !dateStr || !start || !end) return empty
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr).slice(0, 10))
  if (!m) return empty
  const iso = `${m[1]}-${m[2]}-${m[3]}`
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0)
  const js = dt.getDay()
  const dayNum = js === 0 ? 7 : js
  if (dayNum === 7) return { dayNum, free: [], busy: [] }

  const allRooms = listScheduleRooms()
  const groupsById = new Map((db.groups || []).map((g) => [g.id, g]))
  const busyMap = new Map()

  const take = (lesson, view, teacherRaw) => {
    if (view.cancelled) return
    if (String(lesson.start) !== String(start) || String(lesson.end) !== String(end)) return
    const room = String(view.effectiveRoom || '').trim()
    if (!isUsableRoom(room, lesson.remote && !room)) return
    const key = normalizeRoomKey(room)
    const group = groupsById.get(lesson.groupId)
    const row = {
      room,
      start: lesson.start,
      end: lesson.end,
      subject: view.effectiveSubject,
      teacher: teacherFullName(teacherRaw),
      groupName: group?.name || '',
    }
    if (!busyMap.has(key)) busyMap.set(key, { room, lessons: [] })
    busyMap.get(key).lessons.push(row)
  }

  const isSemester = semesterDayChecker(iso)
  for (const lesson of db.lessons || []) {
    if (Number(lesson.day) !== dayNum) continue
    if (!isSemester(lesson.groupId)) continue
    const ovList = getOverridesForDate(lesson.groupId, iso)
    const ov = ovList.find((o) => o.lessonId === lesson.id)
    const view = resolveLesson(lesson, ov)
    take(lesson, view, lesson.teacher)
  }
  for (const row of db.sessionLessons || []) {
    if (row.date !== iso) continue
    const ovList = getOverridesForDate(row.groupId, iso)
    const ov = ovList.find((o) => o.lessonId === row.id)
    const lesson = sessionToLesson(row, dayNum)
    const view = resolveLesson(lesson, ov)
    take(lesson, view, row.teacher)
  }

  const busy = [...busyMap.values()].sort((a, b) =>
    a.room.localeCompare(b.room, 'ru', { numeric: true }),
  )
  const busyKeys = new Set(busyMap.keys())
  const free = allRooms.filter((r) => !busyKeys.has(normalizeRoomKey(r)))

  return { dayNum, free, busy }
}

export function getHomework(groupId, { subject, fromDate } = {}) {
  return db.homework
    .filter((h) => {
      if (h.groupId !== groupId) return false
      if (subject && h.subject !== subject) return false
      if (fromDate && h.dueDate && h.dueDate < fromDate) return false
      return true
    })
    .sort((a, b) => {
      const ca = String(a.createdAt || '')
      const cb = String(b.createdAt || '')
      if (ca !== cb) return cb.localeCompare(ca)
      return String(b.id || '').localeCompare(String(a.id || ''))
    })
}

function pushAudit(entry) {
  db.audit.unshift({ id: uid('aud'), at: new Date().toISOString(), ...entry })
  db.audit = db.audit.slice(0, 200)
}

/** Sentinel для кода с правами на все группы (админка → «Все группы»). */
export const ALL_GROUPS_ID = '__all__'

export function sessionCanWriteGroup(session, groupId) {
  if (!session) return false
  if (session.role === 'admin') return true
  // Куратор: свои группы, либо все, если группа не задана.
  if (session.role === 'curator') {
    if (Array.isArray(session.curatorGroupIds)) return !!session.allGroups || session.curatorGroupIds.includes(groupId)
    return !!session.allGroups || !session.groupId || session.groupId === groupId
  }
  if (session.role === 'starosta' && String(session.codeId || session.studentId || '').startsWith('st_')) return session.groupId === groupId
  if (session.role === 'starosta' && session.allGroups) return true
  return session.role === 'starosta' && session.groupId === groupId
}

function requireWrite(session, groupId) {
  if (networkLooksOffline()) {
    throw new Error('Нет интернета — сейчас только просмотр. Когда сеть появится, данные обновятся.')
  }
  if (!session) throw new Error('Нужен вход старосты или админа')
  if (sessionCanWriteGroup(session, groupId)) return
  throw new Error('Нет прав на эту группу')
}

// Delegated homework editors use the authenticated server RPC; never grant offline writes.
function requireHomeworkWrite(session, groupId) {
  if (supabaseConfigured && supabase && session?.token && session.groupId === groupId && !networkLooksOffline()) return
  requireWrite(session, groupId)
}

export function getSession() {
  try {
    const raw = readSessionRaw()
    if (!raw) return null
    const s = JSON.parse(raw)
    if (!s) return null
    if (s.expiresAt && Date.now() > s.expiresAt) {
      if (s.role === 'teacher') { clearSessionStorage(); return null }
      // старые 30-дневные сессии: тихо продлеваем локально (сервер всё равно проверит)
      s.expiresAt = Date.now() + SESSION_MS
      writeSession(s)
    }
    return s
  } catch {
    return null
  }
}

export function isLocalDeviceBanned() {
  try {
    const raw = localStorage.getItem(LOCAL_BAN_KEY)
    if (!raw) return false
    const j = JSON.parse(raw)
    return !!(j && j.banned)
  } catch {
    return !!localStorage.getItem(LOCAL_BAN_KEY)
  }
}

/** Текст причины бана с устройства (если админ указал). */
export function getLocalBanReason() {
  try {
    const raw = localStorage.getItem(LOCAL_BAN_KEY)
    if (!raw) return ''
    const j = JSON.parse(raw)
    return sanitizeText(j?.reason || '', 200)
  } catch {
    return ''
  }
}

export function markLocalDeviceBanned(extra = {}) {
  try {
    localStorage.setItem(
      LOCAL_BAN_KEY,
      JSON.stringify({ banned: true, at: Date.now(), ...extra }),
    )
  } catch {
    /* ignore */
  }
}

export function clearLocalDeviceBanned() {
  try {
    localStorage.removeItem(LOCAL_BAN_KEY)
  } catch {
    /* ignore */
  }
}

function looksLikeBanError(err) {
  const msg = String(err?.message || err || '').toLowerCase()
  return (
    msg.includes('закрыт') ||
    msg.includes('заблокирован') ||
    msg.includes('device') ||
    msg.includes('banned')
  )
}

function payloadCanFreeRooms(payload, role, fallback = false) {
  if (role === 'admin') return true
  return (
    payload?.canFreeRooms === true ||
    payload?.canfreerooms === true ||
    payload?.can_free_rooms === true ||
    !!fallback
  )
}

/** Право на сравнение групп. Админу — всегда. */
function payloadCanCompareGroups(payload, role, fallback = false) {
  if (role === 'admin') return true
  return (
    payload?.canCompareGroups === true ||
    payload?.cancomparegroups === true ||
    payload?.can_compare_groups === true ||
    !!fallback
  )
}

/** Право сравнивать сессии двух групп. Админу и куратору — всегда. */
function payloadCanCompareSession(payload, role, fallback = false) {
  if (role === 'admin' || role === 'curator') return true
  return (
    payload?.canCompareSession === true ||
    payload?.cancomparesession === true ||
    payload?.can_compare_session === true ||
    !!fallback
  )
}

/** Сервер: бан этого браузера (visitor_id). */
export async function refreshDeviceBanStatus() {
  if (!supabaseConfigured || !supabase) return isLocalDeviceBanned()
  if (networkLooksOffline()) return isLocalDeviceBanned()
  try {
    const { data, error } = await withTimeout(
      supabase.rpc('rasp_device_status', { p_visitor_id: getVisitorId() }),
      8000,
      'проверки устройства',
    )
    if (error) return isLocalDeviceBanned()
    let payload = data
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload)
      } catch {
        payload = null
      }
    }
    if (Array.isArray(payload)) payload = payload[0]
    if (payload?.banned === true) {
      markLocalDeviceBanned({
        codeId: payload.codeId || payload.codeid || null,
        label: payload.label || '',
        reason: sanitizeText(payload.reason || payload.banReason || payload.ban_reason || '', 200),
      })
      return true
    }
    clearLocalDeviceBanned()
    return false
  } catch {
    return isLocalDeviceBanned()
  }
}

/** Сервер сказал, что сессии больше нет (код отозван / бан) — чистим локально. */
export async function validateRemoteSession({ strict = false } = {}) {
  const s = getSession()
  if (!s?.token || !supabaseConfigured) return s
  if (networkLooksOffline()) return s
  try {
    const { data, error } = await withTimeout(
      supabase.rpc(s.role === 'teacher' ? 'rasp_teacher_session' : 'rasp_session', {
        p_token: s.token,
        p_visitor_id: getVisitorId(),
      }),
      8000,
      'проверки сессии',
    )
    if (getSession()?.token !== s.token) return getSession()
    if (error && strict) throw error
    if (error) return s
    let payload = data
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload)
      } catch {
        payload = null
      }
    }
    if (Array.isArray(payload)) payload = payload[0]
    if (!payload || !payload.token) {
      clearSessionStorage()
      try {
        await refreshDeviceBanStatus()
      } catch {
        /* ignore */
      }
      return null
    }
    const declaredScope = payload.allGroups ?? payload.allgroups ?? payload.all_groups
    const allGroups = payload.role === 'admin' || (declaredScope == null ? s.allGroups === true : declaredScope === true)
    const next = {
      ...s,
      role: payload.role || s.role,
      groupId: Object.hasOwn(payload, 'groupId') ? payload.groupId : (payload.groupid ?? s.groupId),
      allGroups: !!allGroups,
      canFreeRooms: payloadCanFreeRooms(payload, payload.role || s.role, s.canFreeRooms),
      canCompareGroups: payloadCanCompareGroups(
        payload,
        payload.role || s.role,
        s.canCompareGroups,
      ),
      canCompareSession: payloadCanCompareSession(
        payload,
        payload.role || s.role,
        s.canCompareSession,
      ),
      label: payload.label != null ? sanitizeText(payload.label, 64) : s.label,
      roleTitle:
        payload.roleTitle != null || payload.roletitle != null || payload.role_title != null
          ? sanitizeText(payload.roleTitle || payload.roletitle || payload.role_title || '', 32)
          : s.roleTitle || '',
      codeId: payload.codeId || payload.codeid || s.codeId || null,
      studentId: Object.hasOwn(payload,'studentId') ? payload.studentId : s.studentId || null,
      homeGroupId: Object.hasOwn(payload,'homeGroupId') ? payload.homeGroupId : s.homeGroupId || null,
      avatarUrl:
        payload.avatarUrl != null || payload.avatarurl != null
          ? sanitizeText(payload.avatarUrl || payload.avatarurl || '', 500)
          : s.avatarUrl || '',
      expiresAt: s.role === 'teacher' ? Number(payload.expiresAt || s.expiresAt) : Date.now() + SESSION_MS,
    }
    if (next.role === 'curator') {
      const ids = payload.groupIds ?? payload.groupids ?? payload.group_ids
      if (Array.isArray(ids)) next.curatorGroupIds = ids.filter(id => typeof id === 'string')
      else next.allGroups = !!s.allGroups
    }
    if (next.role === 'student') {
      next.roleTitle = 'Студент'
      next.studentId = next.codeId
      next.allGroups = false
      next.canFreeRooms = false
      next.canCompareGroups = false
      next.canCompareSession = false
    }
    writeSession(next)
    return next
  } catch (error) {
    if (strict) throw error
    return s
  }
}

export function canUseFreeRooms(session = getSession()) {
  if (!session) return false
  if (session.role === 'admin') return true
  return !!session.canFreeRooms
}

/**
 * Право открывать сравнение групп.
 *
 * Сравнение показывает расписание любой группы, но не личные данные —
 * поэтому это не «секретная» функция, а просто ограниченная: админ выдаёт
 * её выборочно, как доступ к свободным аудиториям.
 */
export function canCompareGroups(session = getSession()) {
  if (!session) return false
  if (session.role === 'admin') return true
  return !!session.canCompareGroups
}

/**
 * Право открывать сравнение сессий двух групп.
 * Админу и куратору — всегда, остальным — по флагу из админки.
 */
export function canCompareSession(session = getSession()) {
  if (!session) return false
  if (session.role === 'admin' || session.role === 'curator') return true
  return !!session.canCompareSession
}

/** Сколько секунд ещё нельзя входить (0 — не заблокировано/миграция не применена). */
export async function fetchLoginWaitSeconds() {
  if (!supabaseConfigured || !supabase) return 0
  try {
    const { data, error } = await withTimeout(supabase.rpc('rasp_login_wait'), 6000, 'таймера входа')
    if (error) return 0
    let payload = data
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload)
      } catch {
        return 0
      }
    }
    if (Array.isArray(payload)) payload = payload[0]
    const sec = Number(payload?.seconds ?? payload?.Seconds ?? 0)
    return Number.isFinite(sec) && sec > 0 ? Math.ceil(sec) : 0
  } catch {
    return 0
  }
}

export async function logout() {
  const s = getSession()
  if (s?.token && supabaseConfigured) {
    await supabase.rpc(s.role === 'teacher' ? 'rasp_teacher_logout' : 'rasp_logout', { p_token: s.token })
  }
  clearSessionStorage()
}

function checkLoginPayload(payload) {
  if (payload?.needWho || payload?.needwho) {
    const err = new Error(payload.error || 'Напиши фамилию — так поймём, чей это код.')
    err.needWho = true
    throw err
  }
  if (payload?.error) {
    const err = new Error(String(payload.error))
    err.noFallback = payload.noFallback === true
    throw err
  }
}

async function loginAsStudent(clean, who = '') {
  const { data, error } = await withTimeout(
    supabase.rpc('rasp_student_login', {
      p_code: clean,
      p_visitor_id: getVisitorId(),
      p_who: who || null,
    }),
    15000,
    'входа студента',
  )
  if (error) throw new Error(rpcErrorMessage(error))
  let payload = data
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload)
    } catch {
      payload = null
    }
  }
  if (Array.isArray(payload)) payload = payload[0]
  checkLoginPayload(payload)
  if (!payload?.token) throw new Error('Неверный код')
  const session = {
    role: payload.role === 'starosta' ? 'starosta' : 'student',
    groupId: payload.groupId || payload.groupid || null,
    studentId: payload.studentId || payload.studentid || payload.codeId || null,
    allGroups: false,
    canFreeRooms: false,
    canCompareGroups: false,
    token: payload.token,
    label: sanitizeText(payload.label || '', 64),
    roleTitle: sanitizeText(payload.roleTitle || (payload.role === 'starosta' ? 'Староста' : 'Студент'), 32),
    codeId: payload.codeId || payload.codeid || payload.studentId || payload.studentid || null,
    avatarUrl: '',
    expiresAt: Date.now() + SESSION_MS,
  }
  writeSession(session)
  return session
}

/**
 * Вход по коду куратора. Коды кураторов выдаёт админ, они живут в отдельной
 * таблице и не пересекаются с кодами старост и студентов.
 */
async function loginAsCurator(clean) {
  const { data, error } = await withTimeout(
    supabase.rpc('rasp_curator_login', {
      p_code: clean,
      p_visitor_id: getVisitorId(),
    }),
    15000,
    'входа куратора',
  )
  if (error) throw new Error(rpcErrorMessage(error))
  let payload = data
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload)
    } catch {
      payload = null
    }
  }
  if (Array.isArray(payload)) payload = payload[0]
  checkLoginPayload(payload)
  if (!payload?.token) throw new Error('Неверный код')
  const session = {
    role: 'curator',
    groupId: payload.groupId || payload.groupid || null,
    allGroups: payload.allGroups === true || (payload.allGroups == null && !(payload.groupId || payload.groupid)),
    curatorGroupIds: Array.isArray(payload.groupIds) ? payload.groupIds.filter(id => typeof id === 'string') : undefined,
    canFreeRooms: false,
    canCompareGroups: payloadCanCompareGroups(payload, 'curator'),
    canCompareSession: true,
    token: payload.token,
    label: sanitizeText(payload.label || '', 64),
    roleTitle: 'Куратор',
    codeId: payload.codeId || payload.codeid || null,
    avatarUrl: '',
    expiresAt: Date.now() + SESSION_MS,
  }
  writeSession(session)
  return session
}

export async function loginWithCode(code, groupIdHint = null, who = '') {
  const clean = sanitizeText(code, LIMITS.accessCode)
  const person = sanitizeText(who, 64)
  if (clean.length < LIMITS.minCodeLength) {
    throw new Error(`Код слишком короткий (мин. ${LIMITS.minCodeLength})`)
  }

  if (await refreshDeviceBanStatus()) {
    throw new Error('Доступ с этого устройства закрыт.')
  }

  if (supabaseConfigured) {
    if (networkLooksOffline()) {
      throw new Error('Нет интернета — вход нужен с сетью. Расписание можно смотреть и так.')
    }
    if (/^TEACH-[A-F0-9]{24}$/i.test(clean)) {
      const { data, error } = await withTimeout(supabase.rpc('rasp_teacher_login', {p_code:clean,p_visitor_id:getVisitorId()}),15000,'входа преподавателя')
      if(error)throw new Error(rpcErrorMessage(error))
      const p=parseMetaPayload(data)
      checkLoginPayload(p)
      if(!p?.token||p.role!=='teacher')throw new Error('Неверный код преподавателя')
      const session={role:'teacher',groupId:p.groupId||null,codeId:p.codeId||null,label:sanitizeText(p.label||'',100),roleTitle:'Преподаватель',token:p.token,allGroups:false,canFreeRooms:false,canCompareGroups:false,canCompareSession:false,expiresAt:Number(p.expiresAt)||Date.now()+30*86400000}
      writeSession(session)
      return session
    }
    try {
      const { data: hint, error: hintErr } = await supabase.rpc('rasp_code_shared', { p_code: clean })
      const shared = hint?.shared === true || hint?.Shared === true
      if (!hintErr && shared && !person) {
        const err = new Error('Напиши фамилию — так поймём, чей это код.')
        err.needWho = true
        throw err
      }
    } catch (err) {
      if (err?.needWho) throw err
    }
    if (person) {
      try {
        return await loginAsStudent(clean, person)
      } catch (err) {
        if (err?.needWho) throw err
        if (!/неверный код/i.test(String(err?.message || ''))) throw err
      }
    }
    let lastErr = null
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const { data, error } = await withTimeout(
          supabase.rpc('rasp_login', {
            p_code: clean,
            p_group_id: groupIdHint || null,
            p_visitor_id: getVisitorId(),
          }),
          15000,
          'входа',
        )
        if (error) throw new Error(rpcErrorMessage(error))
        let payload = data
        if (typeof payload === 'string') {
          try {
            payload = JSON.parse(payload)
          } catch {
            /* keep */
          }
        }
        // PostgREST иногда отдаёт json как массив из одного элемента
        if (Array.isArray(payload)) payload = payload[0]
        if (!payload || typeof payload !== 'object') throw new Error('Пустой ответ входа')
        checkLoginPayload(payload)
        const role = payload.role || payload.Role
        const groupId = payload.groupId || payload.groupid || payload.group_id || null
        const token = payload.token || payload.Token
        const label = sanitizeText(payload.label || payload.Label || '', 64)
        const roleTitle = sanitizeText(
          payload.roleTitle || payload.roletitle || payload.role_title || '',
          32,
        )
        const codeId = payload.codeId || payload.codeid || payload.code_id || null
        const avatarUrl = sanitizeText(payload.avatarUrl || payload.avatarurl || '', 500)
        const allGroups =
          role === 'admin' ||
          payload.allGroups === true ||
          payload.allgroups === true ||
          payload.all_groups === true
        if (!role || !token) throw new Error('Неверный код или сервер вернул пустой ответ')
        const session = {
          role,
          groupId,
          allGroups,
          canFreeRooms: payloadCanFreeRooms(payload, role),
          canCompareGroups: payloadCanCompareGroups(payload, role),
          canCompareSession: payloadCanCompareSession(payload, role),
          token,
          label,
          roleTitle,
          codeId,
          avatarUrl,
          expiresAt: Date.now() + SESSION_MS,
        }
        writeSession(session)
        try {
          const { data: live } = await supabase.rpc('rasp_session', {
            p_token: token,
            p_visitor_id: getVisitorId(),
          })
          let p = live
          if (typeof p === 'string') {
            try {
              p = JSON.parse(p)
            } catch {
              p = null
            }
          }
          if (Array.isArray(p)) p = p[0]
          if (p && typeof p === 'object') {
            session.codeId = p.codeId || p.codeid || session.codeId
            session.studentId = p.studentId || null
            session.homeGroupId = p.homeGroupId || null
            session.avatarUrl = sanitizeText(p.avatarUrl || p.avatarurl || '', 500)
            session.label = sanitizeText(p.label != null ? p.label : session.label, 64)
            session.roleTitle = sanitizeText(
              p.roleTitle != null || p.roletitle != null || p.role_title != null
                ? p.roleTitle || p.roletitle || p.role_title || ''
                : session.roleTitle,
              32,
            )
            session.allGroups =
              session.role === 'admin' ||
              p.allGroups === true ||
              p.allgroups === true ||
              p.all_groups === true ||
              session.allGroups
            session.canFreeRooms = payloadCanFreeRooms(p, session.role, session.canFreeRooms)
            session.canCompareGroups = payloadCanCompareGroups(
              p,
              session.role,
              session.canCompareGroups,
            )
            session.canCompareSession = payloadCanCompareSession(
              p,
              session.role,
              session.canCompareSession,
            )
            writeSession(session)
          }
        } catch {
          /* ok */
        }
        // тихо подтянуть ДЗ после входа
        tryReconnect().then((ok) => {
          if (ok && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('rasp-reconnected'))
          }
        })
        return session
      } catch (e) {
        lastErr = e
        if (e?.needWho) throw e
        if (looksLikeBanError(e)) {
          markLocalDeviceBanned({ reason: String(e.message || '') })
          throw e
        }
        // A bad or throttled code is a server decision, not a transient network failure.
        if (e?.noFallback || /неверный код|слишком много попыток|подождите/i.test(String(e?.message || ''))) break
        if (attempt < 3) await sleep(700 * attempt)
      }
    }
    if (lastErr && !lastErr.noFallback && /неверный код/i.test(String(lastErr.message || ''))) {
      // Код куратора: отдельная таблица, живёт параллельно кодам старост.
      try {
        return await loginAsCurator(clean)
      } catch (curatorErr) {
        if (looksLikeBanError(curatorErr)) {
          markLocalDeviceBanned({ reason: String(curatorErr.message || '') })
          throw curatorErr
        }
        const curMsg = String(curatorErr.message || '')
        // Функции ещё нет — просто идём дальше, к студенту.
        if (!/неверный код/i.test(curMsg) && !/rasp_curator_login|does not exist|schema cache/i.test(curMsg)) {
          throw curatorErr
        }
      }
      try {
        return await loginAsStudent(clean, person)
      } catch (studentErr) {
        if (looksLikeBanError(studentErr)) {
          markLocalDeviceBanned({ reason: String(studentErr.message || '') })
          throw studentErr
        }
        const studentMsg = String(studentErr.message || '')
        if (/rasp_student_login|does not exist|schema cache/i.test(studentMsg)) {
          throw lastErr
        }
        if (!/неверный код/i.test(studentMsg)) throw studentErr
      }
    }
    if (lastErr && /подождите|слишком много попыток/i.test(String(lastErr.message || ''))) {
      const left = await fetchLoginWaitSeconds()
      if (left > 0) {
        throw new Error(
          left >= 60
            ? `Слишком много попыток. Подождите ~${Math.ceil(left / 60)} мин.`
            : `Слишком много попыток. Подождите ${left} с.`,
        )
      }
    }
    throw lastErr || new Error('Не удалось войти')
  }

  const bucket = `login:${groupIdHint || 'any'}`
  const rate = checkRateLimit(bucket)
  if (!rate.ok) {
    throw new Error(`Слишком много попыток. Подождите ${Math.ceil(rate.retryAfterMs / 60000)} мин.`)
  }
  const hash = await hashAccessCode(clean, CODE_SALT)
  // Offline-only fallback: no admin hash in bundle. Only starosta hashes for local demo.
  if (db.adminCodeHash && timingSafeEqual(hash, db.adminCodeHash)) {
    clearRateLimit(bucket)
    const session = {
      role: 'admin',
      groupId: null,
      allGroups: true,
      label: 'Никитос',
      roleTitle: 'Админ',
      expiresAt: Date.now() + SESSION_MS,
    }
    writeSession(session)
    pushAudit({ action: 'login_admin' })
    saveRaw(db)
    return session
  }
  if (!db.globalStarostaCodes) db.globalStarostaCodes = []
  {
    const globalHit = db.globalStarostaCodes.find(
      (c) => c.active !== false && c.hash && timingSafeEqual(hash, c.hash),
    )
    if (globalHit) {
      clearRateLimit(bucket)
      const session = {
        role: 'starosta',
        groupId: null,
        allGroups: true,
        label: sanitizeText(globalHit.label || '', 64),
        roleTitle: sanitizeText(globalHit.roleTitle || '', 32),
        codeId: globalHit.id || null,
        expiresAt: Date.now() + SESSION_MS,
      }
      writeSession(session)
      pushAudit({ action: 'login_starosta', detail: 'all_groups' })
      saveRaw(db)
      return session
    }
  }
  const groups = groupIdHint ? [getGroup(groupIdHint)].filter(Boolean) : db.groups
  for (const g of groups) {
    const hashes = [
      g.starostaCodeHash,
      ...((g.starostaCodes || []).filter((c) => c.active !== false).map((c) => c.hash)),
    ].filter(Boolean)
    const codes = (g.starostaCodes || []).filter((c) => c.active !== false)
    const matched = codes.find((c) => c.hash && timingSafeEqual(hash, c.hash))
    const legacyOk = g.starostaCodeHash && timingSafeEqual(hash, g.starostaCodeHash)
    if (matched || legacyOk) {
      clearRateLimit(bucket)
      const session = {
        role: 'starosta',
        groupId: g.id,
        label: sanitizeText(matched?.label || '', 64),
        roleTitle: sanitizeText(matched?.roleTitle || '', 32),
        codeId: matched?.id || null,
        expiresAt: Date.now() + SESSION_MS,
      }
      writeSession(session)
      pushAudit({ action: 'login_starosta', groupId: g.id })
      saveRaw(db)
      return session
    }
  }
  const fail = registerFailedAttempt(bucket)
  if (fail.locked) throw new Error('Слишком много попыток. Вход заблокирован на 15 минут.')
  throw new Error('Неверный код')
}

function storageFolder(groupId) {
  // Supabase Storage rejects non-ASCII object keys (e.g. g_0903_пд3/...)
  const raw = String(groupId || 'group')
  let h = 2166136261
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const ascii = raw.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32)
  return `${ascii || 'g'}_${(h >>> 0).toString(16)}`
}

export async function uploadHomeworkFiles(groupId, files) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с хранилищем файлов — нужен интернет и настройка Storage')
  const session = getSession()
  if (!session?.token) throw new Error('Войди кодом старосты или админа, чтобы прикрепить файл')
  requireHomeworkWrite(session, groupId)

  const list = [...files].slice(0, 8)
  if (!list.length) return []
  const folder = storageFolder(groupId)
  const attachments = []
  for (const file of list) {
    const isVideo = /^video\//i.test(file.type || '') || /\.(mp4|webm|mov|m4v)$/i.test(file.name || '')
    const maxBytes = isVideo ? 60 * 1024 * 1024 : 20 * 1024 * 1024
    if (file.size > maxBytes) {
      throw new Error(
        isVideo ? `«${file.name}»: видео максимум 60 МБ` : `«${file.name}»: максимум 20 МБ`,
      )
    }
    const rawExt = (file.name.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '')
    if (!ALLOWED_FILE_EXT.has(rawExt)) {
      throw new Error(`Тип .${rawExt || '?'} не поддерживается. Можно: фото, видео, pdf, doc/docx, ppt/pptx, xls/xlsx, txt`)
    }
    let uploadBlob = file
    let mime = (file.type && ALLOWED_MIME.has(file.type) ? file.type : null) || MIME_BY_EXT[rawExt] || 'application/octet-stream'
    let outExt = rawExt
    try {
      if (/^image\/(jpeg|jpg|png|webp)$/i.test(mime) || /^(jpe?g|png|webp)$/i.test(rawExt)) {
        const compressed = await compressImageFile(file)
        if (compressed) {
          uploadBlob = compressed.blob
          mime = compressed.mime
          outExt = compressed.ext
        }
      }
    } catch {
      /* keep original */
    }
    const safeName = sanitizeText(file.name, 120) || `file.${outExt}`

    let ticket = null
    let lastTicketErr = null
    for (let tAttempt = 1; tAttempt <= 3 && !ticket; tAttempt++) {
      try {
        const { data, error } = await withTimeout(
          supabase.rpc('rasp_issue_hw_upload_ticket', {
            p_token: session.token,
            p_group_id: groupId,
            p_ext: outExt,
            p_folder: folder,
          }),
          15000,
          'билета загрузки',
        )
        if (error) throw new Error(rpcErrorMessage(error))
        let payload = data
        if (typeof payload === 'string') {
          try {
            payload = JSON.parse(payload)
          } catch {
            /* keep */
          }
        }
        if (Array.isArray(payload)) payload = payload[0]
        const path = payload?.path || payload?.object_path
        const bucket = payload?.bucket || payload?.bucket_id || 'hw-files'
        if (!path) throw new Error('Сервер не выдал путь для файла')
        ticket = { path, bucket }
      } catch (e) {
        lastTicketErr = e
        if (tAttempt < 3) await sleep(600 * tAttempt)
      }
    }
    if (!ticket) {
      const msg = lastTicketErr?.message || 'Не удалось получить разрешение на загрузку'
      if (/нужен вход|нет прав|войти|сесси/i.test(msg)) throw new Error(msg)
      if (/не найдена|does not exist|PGRST|schema cache|issue_hw_upload/i.test(msg)) {
        throw new Error('На сервере ещё нет защиты загрузок: в Supabase SQL Editor запусти secure_storage_upload.sql')
      }
      if (/разрешён|allowed|mime/i.test(msg)) {
        throw new Error('Сервер пока не принимает этот тип: запусти supabase/news_edit_video.sql в SQL Editor')
      }
      throw new Error(msg)
    }

    let error = null
    let uploaded = false
    for (let attempt = 1; attempt <= 3 && !uploaded; attempt++) {
      const res = await supabase.storage.from(ticket.bucket).upload(ticket.path, uploadBlob, {
        contentType: mime,
        upsert: false,
      })
      if (!res.error) {
        const { data } = supabase.storage.from(ticket.bucket).getPublicUrl(ticket.path)
        if (data?.publicUrl) {
          attachments.push({
            url: toDirectStorageUrl(data.publicUrl),
            name: safeName,
            mime,
          })
        }
        error = null
        uploaded = true
        break
      }
      error = res.error
      if (attempt < 3) await sleep(800 * attempt)
    }
    if (!uploaded) {
      const msg = error?.message || 'Не удалось загрузить файл'
      if (/abort|timeout|network|fetch|Failed/i.test(msg)) {
        throw new Error(`«${safeName}»: слабая сеть или таймаут. Сожми фото / попробуй ещё раз.`)
      }
      if (/invalid key/i.test(msg)) {
        throw new Error('Ошибка пути файла — обнови страницу и попробуй снова')
      }
      if (/row-level security|policy|not allowed|403/i.test(msg)) {
        throw new Error('Нет прав на загрузку (нужен вход) или в Supabase не применён secure_storage_upload.sql')
      }
      if (/bucket|not found/i.test(msg)) {
        throw new Error('Хранилище ещё не настроено: в Supabase запусти SQL admin_files_codes.sql')
      }
      throw new Error(msg)
    }
  }
  return attachments
}

/** Сжать фото перед загрузкой (меньше срывов на LTE). */
async function compressImageFile(file, maxSide = 1600, quality = 0.82) {
  if (!file || typeof createImageBitmap === 'undefined') return null
  // Для обычных ДЗ мелкие файлы не трогаем; для аватаров (maxSide меньше) — всегда ужимаем.
  if (maxSide >= 1200 && file.size < 350 * 1024) return null
  const bmp = await createImageBitmap(file)
  let { width, height } = bmp
  const scale = Math.min(1, maxSide / Math.max(width, height))
  width = Math.round(width * scale)
  height = Math.round(height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    bmp.close()
    return null
  }
  ctx.drawImage(bmp, 0, 0, width, height)
  bmp.close()
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
  if (!blob) return null
  if (maxSide >= 1200 && blob.size >= file.size) return null
  return { blob, mime: 'image/jpeg', ext: 'jpg' }
}

/** @deprecated use uploadHomeworkFiles */
export async function uploadHomeworkPhotos(groupId, files) {
  return uploadHomeworkFiles(groupId, files)
}

function mapHomeworkRow(h) {
  return {
    id: h.id,
    groupId: h.group_id,
    subject: h.subject,
    text: h.body || '',
    dueDate: h.due_date || '',
    lessonId: h.lesson_id,
    createdAt: h.created_at,
    images: Array.isArray(h.images) ? h.images.filter(Boolean) : [],
    attachments: normalizeAttachments(h.attachments, h.images),
    authorCodeId: h.author_code_id || '',
    authorLabel: h.author_label || '',
    authorAvatarUrl: h.author_avatar_url || '',
  }
}

function mapSessionRow(r) {
  return {
    id: r.id,
    groupId: r.group_id || r.groupId,
    date: r.on_date || r.date || '',
    start: r.start_time || r.start || '',
    end: r.end_time || r.end || '',
    subject: r.subject || '',
    teacher: r.teacher || '',
    room: r.room || '',
    kind: r.kind || '',
    remote: !!r.remote,
    batchId: r.batch_id || r.batchId || '',
  }
}

export async function uploadProfileAvatar(file) {
  if (!supabaseConfigured || !supabase) throw new Error('Нужен интернет для загрузки фото')
  let session = getSession()
  if (!session?.token) throw new Error('Сначала войди')
  // Обновим сессию (codeId), чтобы староста без code_id в кэше тоже мог поставить фото
  try {
    const fresh = await validateRemoteSession()
    if (fresh?.token) session = fresh
  } catch {
    /* ignore */
  }
  if (!file) throw new Error('Выбери фото')
  if (file.size > 8 * 1024 * 1024) throw new Error('Фото больше 8 МБ')
  const mime0 = String(file.type || '')
  if (mime0 && !/^image\/(jpeg|jpg|png|webp)$/i.test(mime0)) {
    throw new Error('Нужен JPEG, PNG или WebP')
  }

  let uploadBlob = file
  let mime = mime0 || 'image/jpeg'
  let outExt = 'jpg'
  try {
    const compressed = await compressImageFile(file, 512, 0.85)
    if (compressed) {
      uploadBlob = compressed.blob
      mime = compressed.mime
      outExt = compressed.ext
    }
  } catch {
    /* keep original */
  }

  // Билет на загрузку берём у отдельной функции: старая
  // rasp_issue_hw_upload_ticket требует прав старосты, и студент получал
  // «Нет прав на эту группу». Эта пускает любого, кто вошёл, а папку
  // сервер строит сам из сессии.
  const ext = outExt || 'jpg'
  const askTicket = async (rpc, args, label) => {
    let err = null
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const { data, error } = await withTimeout(supabase.rpc(rpc, args), 12000, label)
        if (error) throw new Error(rpcErrorMessage(error))
        let payload = data
        if (typeof payload === 'string') {
          try {
            payload = JSON.parse(payload)
          } catch {
            /* keep */
          }
        }
        if (Array.isArray(payload)) payload = payload[0]
        if (payload) return { ticket: payload, err: null }
      } catch (e) {
        err = e
        if (attempt < 3) await sleep(400 * attempt)
      }
    }
    return { ticket: null, err }
  }

  let { ticket, err: lastTicketErr } = await askTicket(
    'rasp_issue_avatar_ticket',
    { p_token: session.token, p_ext: ext },
    'билета загрузки фото',
  )

  // SQL с новой функцией ещё не применён — староста и админ должны продолжать
  // работать, поэтому пробуем старый путь (он им разрешён).
  if (!ticket && /could not find the function|schema cache|PGRST202/i.test(String(lastTicketErr?.message || ''))) {
    const groupId = session.groupId || (session.role === 'admin' ? 'admin' : '')
    if (groupId || session.role === 'admin') {
      const legacy = await askTicket(
        'rasp_issue_hw_upload_ticket',
        {
          p_token: session.token,
          p_group_id: groupId || 'admin',
          p_ext: ext,
          p_folder: `avatars_${storageFolder(groupId || 'admin')}`,
        },
        'билета загрузки',
      )
      if (legacy.ticket) {
        ticket = legacy.ticket
        lastTicketErr = null
      }
    }
  }

  if (!ticket) {
    const msg = lastTicketErr?.message || 'Не удалось получить билет загрузки'
    // Понятная подсказка, если SQL с функцией ещё не применён.
    if (/could not find the function|schema cache|PGRST202/i.test(msg)) {
      throw new Error('Фото пока не грузится: в Supabase запусти supabase/avatar_for_everyone.sql')
    }
    throw new Error(msg)
  }

  const bucket = ticket.bucket || ticket.Bucket || 'hw-files'
  const path = ticket.path || ticket.Path || ticket.object_path
  if (!path) throw new Error('Пустой путь загрузки')

  const { error: upErr } = await supabase.storage.from(bucket).upload(path, uploadBlob, {
    contentType: mime,
    upsert: false,
  })
  if (upErr) throw new Error(upErr.message || 'Не удалось загрузить фото')

  const { data: pub } = supabase.storage.from(bucket).getPublicUrl(path)
  const url = toDirectStorageUrl(pub?.publicUrl || '')
  if (!url) throw new Error('Нет публичной ссылки на фото')

  const { data, error } = await supabase.rpc('rasp_set_avatar', {
    p_token: session.token,
    p_url: url,
  })
  if (error) throw new Error(rpcErrorMessage(error))
  const avatarUrl = data?.avatarUrl || data?.avatarurl || url
  const codeId = data?.codeId || data?.codeid || session.codeId || null
  const next = { ...session, avatarUrl, codeId: codeId || session.codeId }
  writeSession(next)
  return next
}

export async function clearProfileAvatar() {
  const session = getSession()
  if (!session?.token) throw new Error('Сначала войди')
  if (supabaseConfigured) {
    const { error } = await supabase.rpc('rasp_clear_avatar', { p_token: session.token })
    if (error) throw new Error(rpcErrorMessage(error))
  }
  const next = { ...session, avatarUrl: '' }
  writeSession(next)
  return next
}

export async function addHomework(groupId, { subject, text, dueDate, lessonId, images = [], attachments = [] }) {
  const session = getSession()
  requireHomeworkWrite(session, groupId)
  const subj = sanitizeText(subject, LIMITS.subject)
  const body = sanitizeText(text, LIMITS.homework)
  const due = sanitizeText(dueDate, 32)
  const atts = normalizeAttachments(attachments.length ? attachments : images.map((url) => ({ url, name: 'фото', mime: 'image/jpeg' })))
  const imgs = atts.filter((a) => (a.mime || '').startsWith('image/')).map((a) => a.url).slice(0, 8)
  if (!subj) throw new Error('Укажите предмет')
  if (!body && !atts.length) throw new Error('Укажите текст ДЗ или прикрепите файл')

  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    if (!db.remote) db = await loadFromSupabase()
    const { error } = await supabase.rpc('rasp_add_homework', {
      p_token: session.token,
      p_group_id: groupId,
      p_subject: subj,
      p_body: body || ' ',
      p_due_date: due || null,
      p_lesson_id: lessonId || null,
      p_images: imgs,
      p_attachments: atts,
    })
    if (error) {
      const msg = rpcErrorMessage(error)
      if (/could not find|does not exist|p_attachments|p_images/i.test(msg)) {
        throw new Error('База ещё без поддержки файлов: запусти в Supabase SQL файл admin_files_codes.sql')
      }
      throw new Error(msg)
    }
    await refreshMutable()
    await notifyPeers('homework')
    return
  }

  const item = {
    id: uid('hw'),
    groupId,
    subject: subj,
    text: body,
    dueDate: due,
    lessonId: lessonId || null,
    images: imgs,
    attachments: atts,
    createdAt: new Date().toISOString(),
    authorCodeId: session.codeId || (session.role === 'admin' ? 'admin' : ''),
    authorLabel:
      (session.label || '').trim() ||
      (session.role === 'admin' ? 'Никитос' : 'Староста'),
    authorAvatarUrl: session.avatarUrl || '',
  }
  db.homework.push(item)
  pushAudit({ action: 'homework_add', groupId, detail: subj, by: session.role })
  saveRaw(db)
  return item
}

export async function deleteHomework(groupId, hwId) {
  const session = getSession()
  requireHomeworkWrite(session, groupId)
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { error } = await supabase.rpc('rasp_delete_homework', {
      p_token: session.token,
      p_group_id: groupId,
      p_hw_id: hwId,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    await refreshMutable()
    await notifyPeers('homework_delete')
    return
  }
  const before = db.homework.length
  db.homework = db.homework.filter((h) => !(h.id === hwId && h.groupId === groupId))
  if (db.homework.length === before) throw new Error('ДЗ не найдено')
  pushAudit({ action: 'homework_delete', groupId, detail: hwId, by: session.role })
  saveRaw(db)
}

export async function setOverride(groupId, payload) {
  const session = getSession()
  requireWrite(session, groupId)
  const date = sanitizeText(payload.date, 32)
  const lessonId = sanitizeText(payload.lessonId, 120)
  const type = payload.type
  const allowed = ['room_only', 'subject', 'subject_and_room', 'cancelled']
  if (!allowed.includes(type)) throw new Error('Неверный тип замены')
  if (!date || !lessonId) throw new Error('Укажите дату и пару')

  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    if (!db.remote) db = await loadFromSupabase()
    const { error } = await supabase.rpc('rasp_set_override', {
      p_token: session.token,
      p_group_id: groupId,
      p_lesson_id: lessonId,
      p_date: date,
      p_type: type,
      p_new_room: sanitizeText(payload.newRoom || '', LIMITS.room),
      p_new_subject: sanitizeText(payload.newSubject || '', LIMITS.subject),
      p_note: sanitizeText(payload.note || '', 200),
    })
    if (error) throw new Error(rpcErrorMessage(error))
    await refreshMutable()
    await notifyPeers('override')
    return
  }

  db.overrides = db.overrides.filter(
    (o) => !(o.groupId === groupId && o.date === date && o.lessonId === lessonId),
  )
  const row = {
    id: uid('ovr'),
    groupId,
    date,
    lessonId,
    type,
    newRoom: sanitizeText(payload.newRoom || '', LIMITS.room),
    newSubject: sanitizeText(payload.newSubject || '', LIMITS.subject),
    note: sanitizeText(payload.note || '', 200),
  }
  db.overrides.push(row)
  pushAudit({ action: 'override_set', groupId, detail: `${type} ${date}`, by: session.role })
  saveRaw(db)
  return row
}

export async function clearOverride(groupId, overrideId) {
  const session = getSession()
  requireWrite(session, groupId)
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { error } = await supabase.rpc('rasp_clear_override', {
      p_token: session.token,
      p_group_id: groupId,
      p_override_id: overrideId,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    await refreshMutable()
    await notifyPeers('override_clear')
    return
  }
  db.overrides = db.overrides.filter((o) => !(o.id === overrideId && o.groupId === groupId))
  pushAudit({ action: 'override_clear', groupId, detail: overrideId, by: session.role })
  saveRaw(db)
}

export async function createGroup({ name, faculty, starostaCode }) {
  const session = getSession()
  if (!session || session.role !== 'admin') throw new Error('Только админ')
  const gName = sanitizeText(name, LIMITS.groupName)
  if (!gName) throw new Error('Укажите название группы')
  if (findGroupByName(gName)) throw new Error('Такая группа уже есть')
  const code = sanitizeText(starostaCode, LIMITS.accessCode)
  if (code.length < LIMITS.minCodeLength) {
    throw new Error(`Код старосты: мин. ${LIMITS.minCodeLength} символов`)
  }

  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc('rasp_create_group', {
      p_token: session.token,
      p_name: gName,
      p_faculty: sanitizeText(faculty || '', 32),
      p_starosta_code: code,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    db = await loadFromSupabase()
    return { id: data.id, name: data.name }
  }

  const starostaCodeHash = await hashAccessCode(code, CODE_SALT)
  const group = {
    id: groupIdFromName(gName),
    name: gName,
    faculty: sanitizeText(faculty || '', 32),
    active: true,
    starostaCodeHash,
    starostaCodes: [
      {
        id: uid('gc'),
        hash: starostaCodeHash,
        code,
        label: 'основной',
        active: true,
        createdAt: new Date().toISOString(),
      },
    ],
  }
  db.groups.push(group)
  pushAudit({ action: 'group_create', groupId: group.id, detail: gName, by: 'admin' })
  saveRaw(db)
  return group
}

/** Скрыть группу из выбора (soft-delete). Админ. */
export async function deactivateGroup(groupId) {
  const session = getSession()
  if (!session || session.role !== 'admin') throw new Error('Только админ')
  if (!groupId) throw new Error('Не выбрана группа')

  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await withTimeout(
      supabase.rpc('rasp_deactivate_group', {
        p_token: session.token,
        p_group_id: groupId,
      }),
      12000,
      'удаления группы',
    )
    if (error) throw new Error(rpcErrorMessage(error))
    db = await loadFromSupabase()
    return parseRpcJson(data)
  }

  const g = db.groups.find((x) => x.id === groupId)
  if (!g) throw new Error('Группа не найдена')
  g.active = false
  pushAudit({ action: 'group_deactivate', groupId, detail: g.name, by: 'admin' })
  saveRaw(db)
  return { ok: true, id: groupId, name: g.name }
}

export async function addStarostaCode(groupId, newCode, label = '', roleTitle = '', homeGroupId = '') {
  const session = getSession()
  if (!session) throw new Error('Сначала войди')
  const canIssue =
    session.role === 'admin' ||
    session.role === 'curator' ||
    session.role === 'starosta'
  if (!canIssue) throw new Error('Коды выдаёт староста группы, куратор или админ')
  const code = sanitizeText(newCode, LIMITS.accessCode)
  const note = sanitizeText(label, 64)
  const title = sanitizeText(roleTitle, 32)
  const allGroups = groupId === ALL_GROUPS_ID
  // Код «на все группы» — это фактически права админа. Только админ.
  if (allGroups && session.role !== 'admin') {
    throw new Error('Код на все группы выдаёт только админ')
  }
  if (session.role !== 'admin' && session.groupId && groupId !== session.groupId) {
    throw new Error('Коды выдаются только своей группе')
  }
  if (!note) throw new Error('Укажи имя (Сидорова…)')
  if (code.length < LIMITS.minCodeLength) throw new Error(`Код: мин. ${LIMITS.minCodeLength} символов`)

  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc(allGroups && homeGroupId ? 'rasp_issue_global_commander' : 'rasp_add_starosta_code', {
      p_token: session.token,
      p_code: code,
      p_role_title: title,
      ...(allGroups && homeGroupId ? {p_full_name:note,p_home_group:homeGroupId} : {p_group_id:allGroups ? ALL_GROUPS_ID : groupId,p_label:note}),
    })
    if (error) throw new Error(rpcErrorMessage(error))
    return data
  }
  const hash = await hashAccessCode(code, CODE_SALT)
  const id = uid('gc')
  if (allGroups) {
    if (!db.globalStarostaCodes) db.globalStarostaCodes = []
    db.globalStarostaCodes.push({
      id,
      hash,
      code,
      label: note,
      roleTitle: title,
      allGroups: true,
      active: true,
      createdAt: new Date().toISOString(),
    })
    pushAudit({ action: 'starosta_code_add', detail: `all · ${note}`, by: 'admin' })
    saveRaw(db)
    return { id, groupId: ALL_GROUPS_ID, allGroups: true, label: note, roleTitle: title, code }
  }
  const g = getGroup(groupId)
  if (!g) throw new Error('Группа не найдена')
  if (!g.starostaCodes) g.starostaCodes = []
  g.starostaCodes.push({
    id,
    hash,
    code: code,
    label: note,
    roleTitle: title,
    active: true,
    createdAt: new Date().toISOString(),
  })
  g.starostaCodeHash = hash
  pushAudit({ action: 'starosta_code_add', groupId, detail: note, by: 'admin' })
  saveRaw(db)
  return { id, groupId, allGroups: false, label: note, roleTitle: title, code }
}

/**
 * Коды группы. Админ видит все, староста и куратор — только свои
 * (сервер сам ограничивает выборку, см. rasp_list_starosta_codes).
 */
export async function linkCommanderCode(codeId,groupId,fullName) {
  const session=getSession()
  if(session?.role!=='admin'||!session.token||!supabaseConfigured) throw new Error('Нужен администратор')
  const {data,error}=await supabase.rpc('rasp_link_commander_code',{p_token:session.token,p_code_id:codeId,p_group_id:groupId,p_full_name:fullName})
  if(error)throw new Error(rpcErrorMessage(error))
  return data
}

export async function listStarostaCodes() {
  const session = getSession()
  if (!session) throw new Error('Сначала войди')
  const canSeeCodes =
    session.role === 'admin' ||
    session.role === 'curator' ||
    session.role === 'starosta'
  if (!canSeeCodes) throw new Error('Коды видит староста, куратор или админ')
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc('rasp_list_starosta_codes', {
      p_token: session.token,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    let rows = data
    if (typeof rows === 'string') {
      try {
        rows = JSON.parse(rows)
      } catch {
        rows = []
      }
    }
    if (!Array.isArray(rows)) return []
    return rows.map((r) => {
      const allGroups =
        r.allGroups === true || r.allgroups === true || r.all_groups === true || r.groupId === ALL_GROUPS_ID
      return {
        id: r.id,
        groupId: allGroups ? ALL_GROUPS_ID : r.groupId || r.group_id,
        groupName: allGroups ? 'Все группы' : r.groupName || r.group_name || '',
        allGroups,
        studentId:r.studentId||null,
        studentName:r.studentName||'',
        homeGroupId:r.homeGroupId||null,
        homeGroupName:r.homeGroupName||'',
        label: r.label || '',
        roleTitle: r.roleTitle || r.roletitle || r.role_title || '',
        code: r.code || r.code_plain || '',
        createdAt: r.createdAt || r.created_at || '',
        active: r.active !== false,
        canFreeRooms:
          r.canFreeRooms === true || r.canfreerooms === true || r.can_free_rooms === true,
        canCompareGroups:
          r.canCompareGroups === true ||
          r.cancomparegroups === true ||
          r.can_compare_groups === true,
        canCompareSession:
          r.canCompareSession === true ||
          r.cancomparesession === true ||
          r.can_compare_session === true,
        banned: r.banned === true,
        banReason: r.banReason || r.banreason || r.ban_reason || '',
      }
    })
  }
  const out = []
  for (const c of db.globalStarostaCodes || []) {
    if (c.active === false) continue
    out.push({
      id: c.id,
      groupId: ALL_GROUPS_ID,
      groupName: 'Все группы',
      allGroups: true,
      label: c.label || '',
      roleTitle: c.roleTitle || '',
      code: c.code || '',
      createdAt: c.createdAt,
      active: true,
      canFreeRooms: !!c.canFreeRooms,
      canCompareGroups: !!c.canCompareGroups,
      canCompareSession: !!c.canCompareSession,
      banned: !!c.banned,
      banReason: c.banReason || '',
    })
  }
  for (const g of db.groups) {
    for (const c of g.starostaCodes || []) {
      if (c.active === false) continue
      out.push({
        id: c.id,
        groupId: g.id,
        groupName: g.name,
        allGroups: false,
        label: c.label || '',
        roleTitle: c.roleTitle || '',
        code: c.code || '',
        createdAt: c.createdAt,
        active: true,
        canFreeRooms: !!c.canFreeRooms,
        canCompareGroups: !!c.canCompareGroups,
        canCompareSession: !!c.canCompareSession,
        banned: !!c.banned,
        banReason: c.banReason || '',
      })
    }
  }
  return out
}

export async function setCodeFreeRooms(codeId, enabled) {
  const session = getSession()
  if (!session || session.role !== 'admin') throw new Error('Только админ')
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc('rasp_set_code_free_rooms', {
      p_token: session.token,
      p_code_id: codeId,
      p_enabled: !!enabled,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    return data
  }
  for (const c of db.globalStarostaCodes || []) {
    if (c.id === codeId && c.active !== false) {
      c.canFreeRooms = !!enabled
      saveRaw(db)
      return { id: codeId, canFreeRooms: !!enabled }
    }
  }
  for (const g of db.groups) {
    const c = (g.starostaCodes || []).find((x) => x.id === codeId && x.active !== false)
    if (c) {
      c.canFreeRooms = !!enabled
      saveRaw(db)
      return { id: codeId, canFreeRooms: !!enabled }
    }
  }
  throw new Error('Код не найден')
}

/**
 * Выдать/забрать право на сравнение групп.
 *
 * Отдельно от свободных аудиторий: это разные права, и человеку можно дать
 * любое из них по отдельности. Если сервер ещё не знает такой функции —
 * подсказываем, какой файл выполнить, вместо непонятной ошибки PostgREST.
 */
export async function setCodeCompareGroups(codeId, enabled) {
  const session = getSession()
  if (!session || session.role !== 'admin') throw new Error('Только админ')
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc('rasp_set_code_compare_groups', {
      p_token: session.token,
      p_code_id: codeId,
      p_enabled: !!enabled,
    })
    if (error) {
      const msg = rpcErrorMessage(error)
      if (/could not find|does not exist|schema cache/i.test(msg)) {
        throw new Error('На сервере ещё нет права на сравнение — выполни supabase/compare_groups_access.sql')
      }
      throw new Error(msg)
    }
    return data
  }
  for (const c of db.globalStarostaCodes || []) {
    if (c.id === codeId && c.active !== false) {
      c.canCompareGroups = !!enabled
      saveRaw(db)
      return { id: codeId, canCompareGroups: !!enabled }
    }
  }
  for (const g of db.groups) {
    const c = (g.starostaCodes || []).find((x) => x.id === codeId && x.active !== false)
    if (c) {
      c.canCompareGroups = !!enabled
      saveRaw(db)
      return { id: codeId, canCompareGroups: !!enabled }
    }
  }
  throw new Error('Код не найден')
}

/**
 * Выдать/забрать право «сравнить сессию».
 * Отдельный флаг от canCompareGroups: это другая кнопка и другой экран.
 */
export async function setCodeCompareSession(codeId, enabled) {
  const session = getSession()
  if (!session || session.role !== 'admin') throw new Error('Только админ')
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc('rasp_set_code_compare_session', {
      p_token: session.token,
      p_code_id: codeId,
      p_enabled: !!enabled,
    })
    if (error) {
      const msg = rpcErrorMessage(error)
      if (/could not find|does not exist|schema cache/i.test(msg)) {
        throw new Error('На сервере ещё нет права на сравнение сессий — выполни supabase/v170_group_admin.sql')
      }
      throw new Error(msg)
    }
    return data
  }
  for (const c of db.globalStarostaCodes || []) {
    if (c.id === codeId && c.active !== false) {
      c.canCompareSession = !!enabled
      saveRaw(db)
      return { id: codeId, canCompareSession: !!enabled }
    }
  }
  for (const g of db.groups) {
    const c = (g.starostaCodes || []).find((x) => x.id === codeId && x.active !== false)
    if (c) {
      c.canCompareSession = !!enabled
      saveRaw(db)
      return { id: codeId, canCompareSession: !!enabled }
    }
  }
  throw new Error('Код не найден')
}

export async function banStarostaCode(codeId, reason = '') {
  const session = getSession()
  if (!session || session.role !== 'admin') throw new Error('Только админ')
  const note = sanitizeText(reason, 200)
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc('rasp_ban_code', {
      p_token: session.token,
      p_code_id: codeId,
      p_reason: note || null,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    return data
  }
  for (const c of db.globalStarostaCodes || []) {
    if (c.id === codeId && c.active !== false) {
      c.banned = true
      c.banReason = note
      saveRaw(db)
      return { id: codeId, banned: true, reason: note }
    }
  }
  for (const g of db.groups) {
    const c = (g.starostaCodes || []).find((x) => x.id === codeId && x.active !== false)
    if (c) {
      c.banned = true
      c.banReason = note
      saveRaw(db)
      return { id: codeId, banned: true, reason: note }
    }
  }
  throw new Error('Код не найден')
}

export async function unbanStarostaCode(codeId) {
  const session = getSession()
  if (!session || session.role !== 'admin') throw new Error('Только админ')
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc('rasp_unban_code', {
      p_token: session.token,
      p_code_id: codeId,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    return data
  }
  for (const c of db.globalStarostaCodes || []) {
    if (c.id === codeId) {
      c.banned = false
      c.banReason = ''
      saveRaw(db)
      return { id: codeId, banned: false }
    }
  }
  for (const g of db.groups) {
    const c = (g.starostaCodes || []).find((x) => x.id === codeId)
    if (c) {
      c.banned = false
      c.banReason = ''
      saveRaw(db)
      return { id: codeId, banned: false }
    }
  }
  throw new Error('Код не найден')
}

export async function setStarostaRoleTitle(codeId, roleTitle = '') {
  const session = getSession()
  if (!session) throw new Error('Сначала войди')
  const canSet =
    session.role === 'admin' ||
    session.role === 'curator' ||
    session.role === 'starosta'
  if (!canSet) throw new Error('Подпись меняет староста группы, куратор или админ')
  const title = sanitizeText(roleTitle, 32)
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc('rasp_set_starosta_role_title', {
      p_token: session.token,
      p_code_id: codeId,
      p_role_title: title,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    return data
  }
  for (const c of db.globalStarostaCodes || []) {
    if (c.id === codeId && c.active !== false) {
      c.roleTitle = title
      pushAudit({ action: 'starosta_role_title', detail: `all · ${title || 'Староста'}`, by: 'admin' })
      saveRaw(db)
      return { id: codeId, roleTitle: title, groupId: ALL_GROUPS_ID, allGroups: true }
    }
  }
  for (const g of db.groups) {
    const c = (g.starostaCodes || []).find((x) => x.id === codeId && x.active !== false)
    if (c) {
      c.roleTitle = title
      pushAudit({ action: 'starosta_role_title', groupId: g.id, detail: title || 'Староста', by: 'admin' })
      saveRaw(db)
      return { id: codeId, roleTitle: title, groupId: g.id }
    }
  }
  throw new Error('Код не найден')
}

export async function revokeStarostaCode(codeId) {
  const session = getSession()
  if (!session) throw new Error('Сначала войди')
  const canRevoke =
    session.role === 'admin' ||
    session.role === 'curator' ||
    session.role === 'starosta'
  if (!canRevoke) throw new Error('Коды отзывает староста группы, куратор или админ')
  if (session.role !== 'admin' && session.codeId && codeId === session.codeId) {
    throw new Error('Нельзя отозвать свой собственный код')
  }
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { error } = await supabase.rpc('rasp_revoke_starosta_code', {
      p_token: session.token,
      p_code_id: codeId,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    return
  }
  for (const c of db.globalStarostaCodes || []) {
    if (c.id === codeId) {
      c.active = false
      pushAudit({ action: 'starosta_code_revoke', detail: `all · ${codeId}`, by: 'admin' })
      saveRaw(db)
      return
    }
  }
  for (const g of db.groups) {
    const c = (g.starostaCodes || []).find((x) => x.id === codeId)
    if (c) {
      c.active = false
      pushAudit({ action: 'starosta_code_revoke', groupId: g.id, detail: codeId, by: 'admin' })
      saveRaw(db)
      return
    }
  }
  throw new Error('Код не найден')
}

export async function renameStarostaLabel(codeId, label) {
  const session = getSession()
  if (!session) throw new Error('Сначала войди')
  const canRename =
    session.role === 'admin' ||
    session.role === 'curator' ||
    session.role === 'starosta'
  if (!canRename) throw new Error('Переименовывает староста группы, куратор или админ')
  const note = sanitizeText(label, 64)
  if (!note) throw new Error('Укажи имя человека')
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc('rasp_rename_starosta_label', {
      p_token: session.token,
      p_code_id: codeId,
      p_label: note,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    await refreshMutable()
    await notifyPeers('label_rename')
    return data
  }
  for (const c of db.globalStarostaCodes || []) {
    if (c.id === codeId && c.active !== false) {
      c.label = note
      for (const h of db.homework || []) {
        if (h.authorCodeId === codeId) h.authorLabel = note
      }
      pushAudit({ action: 'starosta_label_rename', detail: `all · ${note}`, by: 'admin' })
      saveRaw(db)
      return { id: codeId, label: note, groupId: ALL_GROUPS_ID, allGroups: true }
    }
  }
  for (const g of db.groups) {
    const c = (g.starostaCodes || []).find((x) => x.id === codeId && x.active !== false)
    if (c) {
      c.label = note
      for (const h of db.homework || []) {
        if (h.authorCodeId === codeId) h.authorLabel = note
      }
      pushAudit({ action: 'starosta_label_rename', groupId: g.id, detail: note, by: 'admin' })
      saveRaw(db)
      return { id: codeId, label: note, groupId: g.id }
    }
  }
  throw new Error('Код не найден')
}

export async function setAdminDisplayName(name) {
  const session = getSession()
  if (!session || session.role !== 'admin') throw new Error('Только админ')
  const note = sanitizeText(name, 64)
  if (!note) throw new Error('Укажи имя')
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc('rasp_set_admin_display_name', {
      p_token: session.token,
      p_name: note,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    const next = { ...session, label: note }
    writeSession(next)
    await refreshMutable()
    await notifyPeers('admin_name')
    return next
  }
  for (const h of db.homework || []) {
    if (h.authorCodeId === 'admin' || /^(admin|админ)$/i.test(String(h.authorLabel || '').trim())) {
      h.authorLabel = note
    }
  }
  const next = { ...session, label: note }
  writeSession(next)
  pushAudit({ action: 'admin_display_name', detail: note, by: 'admin' })
  saveRaw(db)
  return next
}

/** Админ: указать автора конкретного ДЗ (по code_id или admin). */
export async function setHomeworkAuthor(hwId, codeId) {
  const session = getSession()
  if (!session || session.role !== 'admin') throw new Error('Только админ')
  if (!hwId) throw new Error('Нет ДЗ')
  const cid = codeId == null || codeId === '' ? 'admin' : String(codeId)
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { data, error } = await supabase.rpc('rasp_set_homework_author', {
      p_token: session.token,
      p_hw_id: hwId,
      p_code_id: cid,
    })
    if (error) {
      const msg = rpcErrorMessage(error)
      if (/could not find|does not exist|PGRST202/i.test(msg)) {
        throw new Error('Нужно выполнить SQL undo_tyushkin_claim.sql в Supabase')
      }
      throw new Error(msg)
    }
    await refreshMutable()
    await notifyPeers('homework_author')
    return data
  }
  const h = (db.homework || []).find((x) => x.id === hwId)
  if (!h) throw new Error('ДЗ не найдено')
  if (cid === 'admin') {
    h.authorCodeId = 'admin'
    h.authorLabel = (session.label || '').trim() || 'Никитос'
  } else {
    let found = null
    for (const g of db.groups) {
      const c = (g.starostaCodes || []).find((x) => x.id === cid && x.active !== false)
      if (c) {
        found = c
        break
      }
    }
    if (!found) throw new Error('Код не найден')
    h.authorCodeId = cid
    h.authorLabel = (found.label || '').trim() || 'Староста'
  }
  saveRaw(db)
  return { id: hwId, label: h.authorLabel, codeId: h.authorCodeId }
}

export async function resetStarostaCode(groupId, newCode) {
  return addStarostaCode(groupId, newCode, 'сброс')
}

export async function resetSemester(groupId) {
  const session = getSession()
  if (!session || session.role !== 'admin') throw new Error('Только админ')
  if (supabaseConfigured) {
    if (!session.token) throw new Error('Нет связи с общей базой — обнови страницу и войди снова')
    const { error } = await supabase.rpc('rasp_reset_semester', {
      p_token: session.token,
      p_group_id: groupId,
    })
    if (error) throw new Error(rpcErrorMessage(error))
    db = await loadFromSupabase()
    return
  }
  db.lessons = db.lessons.filter((l) => l.groupId !== groupId)
  db.overrides = db.overrides.filter((o) => o.groupId !== groupId)
  db.homework = db.homework.filter((h) => h.groupId !== groupId)
  pushAudit({ action: 'semester_reset', groupId, by: 'admin' })
  saveRaw(db)
}

export function getAudit(limit = 50) {
  const session = getSession()
  if (!session || session.role !== 'admin') return []
  return db.audit.slice(0, limit)
}

const VISITOR_KEY = 'rasp_vid_v1'

export function getVisitorId() {
  try {
    let id = localStorage.getItem(VISITOR_KEY)
    if (!id || id.length < 8) {
      id = `v_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
      localStorage.setItem(VISITOR_KEY, id)
    }
    return id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
  } catch {
    return `v_tmp_${Date.now().toString(36)}`
  }
}

const visitTracker = createVisitTracker({
  rpc: (name, args) => supabase.rpc(name, args),
  visitorId: getVisitorId,
})

/** Once per browser tab per day; no personal account information. */
export function trackVisit(groupId = null) {
  if (!supabaseConfigured || !supabase) return
  return visitTracker.trackVisit(groupId)
}

/** A group change updates the visit's anonymous group without another hit. */
export function trackGroupSelection(groupId) {
  if (!groupId || !supabaseConfigured || !supabase) return
  return visitTracker.trackGroupSelection(groupId)
}

const CLEANUP_LOCAL_KEY = 'rasp_cleanup_ping_v1'

/** Раз в сутки тихо чистит ДЗ/замены старше 8 недель (сервер сам пропускает, если уже чистил). */
export async function maybeAutoCleanup() {
  if (!supabaseConfigured || !supabase) return null
  try {
    const now = Date.now()
    const prev = Number(localStorage.getItem(CLEANUP_LOCAL_KEY) || 0)
    if (prev && now - prev < 12 * 60 * 60 * 1000) return null
    localStorage.setItem(CLEANUP_LOCAL_KEY, String(now))
    const { data, error } = await withTimeout(supabase.rpc('rasp_auto_cleanup'), 20000, 'очистки')
    if (error) return null
    let payload = data
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload)
      } catch {
        /* keep */
      }
    }
    if (Array.isArray(payload)) payload = payload[0]
    return payload && typeof payload === 'object' ? payload : null
  } catch {
    return null
  }
}

/** Админ: принудительная очистка старше N недель (мин. 8). */
export async function cleanupOldData(weeks = 8) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token || session.role !== 'admin') throw new Error('Нужен вход админа')
  const { data, error } = await withTimeout(
    supabase.rpc('rasp_cleanup_old_data', {
      p_token: session.token,
      p_weeks: Math.max(8, Number(weeks) || 8),
    }),
    30000,
    'очистки',
  )
  if (error) throw new Error(rpcErrorMessage(error))
  let payload = data
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload)
    } catch {
      /* keep */
    }
  }
  if (Array.isArray(payload)) payload = payload[0]
  return payload
}

/** Только для админа */
export async function fetchSiteStats() {
  if (!supabaseConfigured || !supabase) return null
  const s = getSession()
  if (!s || s.role !== 'admin' || !s.token) return null
  const { data, error } = await supabase.rpc('rasp_site_stats', { p_token: s.token })
  if (error) throw new Error(rpcErrorMessage(error))
  let payload = data
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload)
    } catch {
      /* keep */
    }
  }
  return payload && typeof payload === 'object' ? payload : null
}

function parseRpcJson(data) {
  let payload = data
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload)
    } catch {
      /* keep */
    }
  }
  if (Array.isArray(payload)) payload = payload[0]
  return payload
}

/** Журнал действий с сервера (только админ) */
export async function fetchAuditLog(limit = 80) {
  if (!supabaseConfigured || !supabase) return []
  const s = getSession()
  if (!s || s.role !== 'admin' || !s.token) return []
  const { data, error } = await supabase.rpc('rasp_list_audit', {
    p_token: s.token,
    p_limit: limit,
  })
  if (error) throw new Error(rpcErrorMessage(error))
  let rows = data
  if (typeof rows === 'string') {
    try {
      rows = JSON.parse(rows)
    } catch {
      rows = []
    }
  }
  if (!Array.isArray(rows)) return []
  return rows.map((a) => ({
    id: a.id,
    at: a.at,
    action: a.action || '',
    groupId: a.groupId || a.group_id || '',
    detail: a.detail || '',
    byRole: a.byRole || a.by_role || '',
    ip: a.ip || '',
    visitorId: a.visitorId || a.visitor_id || '',
    suspicious: !!(a.suspicious),
    // Поля ниже появляются после миграции v160: без неё журнал продолжит
    // работать, просто без автора и без кнопки отката.
    actor: a.actor || '',
    canUndo: !!a.canUndo,
    undoneAt: a.undoneAt || '',
    undoneBy: a.undoneBy || '',
    undo: Array.isArray(a.undo) ? a.undo : [],
  }))
}

/**
 * Откатить действие админа по записи журнала.
 *
 * Сервер сам проверяет, что сессия админская, что действие ещё не
 * откатывали и что для него есть снимок состояния. Здесь остаётся только
 * показать понятную ошибку, если миграция не выполнена.
 */
export async function undoAudit(auditId) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет подключения к серверу')
  const s = getSession()
  if (!s || s.role !== 'admin' || !s.token) throw new Error('Нужен вход админа')
  const { data, error } = await supabase.rpc('rasp_undo_audit', {
    p_token: s.token,
    p_audit_id: Number(auditId),
  })
  if (error) {
    const msg = rpcErrorMessage(error)
    if (/could not find the function|does not exist/i.test(msg)) {
      throw new Error('Откат не включён на сервере. Выполни supabase/v160_audit_undo.sql в Supabase → SQL Editor.')
    }
    throw new Error(msg)
  }
  return parseRpcJson(data)
}

export function getSemesterLabel() {
  return db.semesterLabel || ''
}

/* ── Новости колледжа ────────────────────────────────────────────── */

function mapNewsRow(n) {
  return {
    id: n.id,
    groupId: n.groupId || n.groupid || null,
    title: n.title || '',
    body: n.body || '',
    attachments: normalizeAttachments(n.attachments),
    author: n.author || '',
    pinned: !!(n.pinned),
    sortOrder: Number(n.sortOrder ?? n.sortorder ?? 0) || 0,
    faculties: Array.isArray(n.faculties) ? n.faculties : [],
    createdAt: n.createdAt || n.createdat || '',
  }
}

/** Новости для группы: общие + её собственные. Закреплённые, затем ручной порядок, затем свежие. */
export function getNews(groupId = null) {
  // Событие без факультетов видно всем; с факультетами — только своим.
  const myFaculty = (() => {
    const g = getGroup(groupId) || (db.groups || []).find((x) => x.id === groupId)
    return String(g?.faculty || '').trim()
  })()
  const list = (db.news || []).filter((n) => {
    if (n.groupId && n.groupId !== groupId) return false
    const f = Array.isArray(n.faculties) ? n.faculties.filter(Boolean) : []
    if (!f.length) return true
    return myFaculty ? f.includes(myFaculty) : false
  })
  return list.slice().sort((a, b) => {
    if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1
    if ((b.sortOrder || 0) !== (a.sortOrder || 0)) return (b.sortOrder || 0) - (a.sortOrder || 0)
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  })
}

export async function refreshNews(groupId = null) {
  if (!supabaseConfigured || !supabase) return getNews(groupId)
  const { data, error } = await supabase.rpc('rasp_news', {
    p_group_id: groupId || null,
    p_limit: 40,
  })
  if (error) throw new Error(rpcErrorMessage(error))
  let rows = data
  if (typeof rows === 'string') {
    try {
      rows = JSON.parse(rows)
    } catch {
      rows = []
    }
  }
  if (!Array.isArray(rows)) rows = []
  db.news = rows.map(mapNewsRow)
  saveOfflineSnap(db)
  return getNews(groupId)
}

/** Публикация. p_group_id = null — для всех групп. */
export async function addNews({
  groupId = null,
  title,
  body = '',
  attachments = [],
  pinned = false,
  faculties = [],
}) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token) throw new Error('Нужен вход')
  const { data, error } = await supabase.rpc('rasp_add_news', {
    p_token: session.token,
    p_group_id: groupId || null,
    p_title: title,
    p_body: body,
    p_attachments: attachments.map((a) => ({ url: a.url, name: a.name || 'файл', mime: a.mime || '' })),
    p_pinned: !!pinned,
    p_faculties: Array.isArray(faculties) ? faculties : [],
  })
  if (error) throw new Error(rpcErrorMessage(error))
  await refreshNews(groupId)
  await notifyPeers('news')
  return data
}

/**
 * Правка уже опубликованного события: заголовок, текст, вложения, факультеты,
 * закрепление и «для всех групп». Обложка — первое фото в списке.
 */
export async function updateNews({
  id,
  groupId = null,
  title,
  body = '',
  attachments = [],
  pinned = false,
  faculties = [],
}) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token) throw new Error('Нужен вход')
  if (!id) throw new Error('Не выбрано событие')
  const { data, error } = await supabase.rpc('rasp_update_news', {
    p_token: session.token,
    p_id: id,
    p_group_id: groupId || null,
    p_title: title,
    p_body: body,
    p_attachments: attachments.map((a) => ({ url: a.url, name: a.name || 'файл', mime: a.mime || '' })),
    p_pinned: !!pinned,
    p_faculties: Array.isArray(faculties) ? faculties : [],
  })
  if (error) throw new Error(rpcErrorMessage(error))
  await refreshNews(groupId)
  await notifyPeers('news')
  return data
}

export async function deleteNews(id) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token) throw new Error('Нужен вход')
  const { error } = await supabase.rpc('rasp_delete_news', {
    p_token: session.token,
    p_id: id,
  })
  if (error) throw new Error(rpcErrorMessage(error))
  db.news = (db.news || []).filter((n) => n.id !== id)
  saveOfflineSnap(db)
  await notifyPeers('news')
}

/** Сдвинуть новость в списке: dir = -1 — выше, 1 — ниже. */
export async function moveNews(id, dir, groupId = null) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token) throw new Error('Нужен вход')
  const { data, error } = await supabase.rpc('rasp_move_news', {
    p_token: session.token,
    p_id: id,
    p_dir: dir === 1 ? -1 : 1,
  })
  if (error) throw new Error(rpcErrorMessage(error))
  await refreshNews(groupId)
  await notifyPeers('news')
  return data
}

/* ── Доп. образование и кружки ──────────────────────────────────── */

function mapProgramRow(p) {
  return {
    id: p.id,
    kind: p.kind || 'dpo',
    groupId: p.groupId || p.groupid || null,
    title: p.title || '',
    subtitle: p.subtitle || '',
    body: p.body || '',
    attachments: normalizeAttachments(p.attachments),
    details: Array.isArray(p.details)
      ? p.details.filter((d) => d && (d.label || d.value))
      : [],
    price: p.price || '',
    duration: p.duration || '',
    contact: p.contact || '',
    videoUrl: p.videoUrl || p.videourl || '',
    pinned: !!p.pinned,
    sortOrder: Number(p.sortOrder ?? p.sortorder ?? 0) || 0,
    author: p.author || '',
    createdAt: p.createdAt || p.createdat || '',
  }
}

function sortPrograms(list) {
  return list.slice().sort((a, b) => {
    if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1
    if ((b.sortOrder || 0) !== (a.sortOrder || 0)) return (b.sortOrder || 0) - (a.sortOrder || 0)
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  })
}

/** Программы раздела: 'dpo' — доп. образование, 'club' — кружки и секции. */
export function getPrograms(kind, groupId = null) {
  const list = (db?.programs || []).filter((p) => {
    if (kind && p.kind !== kind) return false
    if (p.groupId && groupId && p.groupId !== groupId) return false
    return true
  })
  return sortPrograms(list)
}

export async function refreshPrograms(kind = null, groupId = null) {
  if (!supabaseConfigured || !supabase) return getPrograms(kind, groupId)
  const { data, error } = await supabase.rpc('rasp_programs', {
    p_kind: kind || null,
    p_group_id: groupId || null,
  })
  if (error) throw new Error(rpcErrorMessage(error))
  let rows = data
  if (typeof rows === 'string') {
    try {
      rows = JSON.parse(rows)
    } catch {
      rows = []
    }
  }
  if (!Array.isArray(rows)) rows = []
  const fresh = rows.map(mapProgramRow)
  // Сервер уже отфильтровал по разделу и группе — кэш раздела заменяем целиком.
  const rest = (db.programs || []).filter((p) => (kind ? p.kind !== kind : false))
  db.programs = [...rest, ...fresh]
  saveOfflineSnap(db)
  return getPrograms(kind, groupId)
}

export async function saveProgram({
  id = null,
  kind,
  groupId = null,
  title,
  subtitle = '',
  body = '',
  attachments = [],
  details = [],
  price = '',
  duration = '',
  contact = '',
  videoUrl = '',
  pinned = false,
} = {}) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token) throw new Error('Нужен вход')
  const { data, error } = await supabase.rpc('rasp_program_save', {
    p_token: session.token,
    p_id: id,
    p_kind: kind,
    p_group_id: groupId || null,
    p_title: title,
    p_subtitle: subtitle,
    p_body: body,
    p_attachments: (attachments || []).map((a) => ({
      url: a.url,
      name: a.name || 'файл',
      mime: a.mime || '',
    })),
    p_details: (details || []).filter((d) => (d.label || '').trim() || (d.value || '').trim()),
    p_price: price,
    p_duration: duration,
    p_contact: contact,
    p_video_url: videoUrl,
    p_pinned: !!pinned,
  })
  if (error) throw new Error(rpcErrorMessage(error))
  await refreshPrograms(kind, groupId)
  await notifyPeers('programs')
  return data
}

export async function deleteProgram(id) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token) throw new Error('Нужен вход')
  const { error } = await supabase.rpc('rasp_program_delete', {
    p_token: session.token,
    p_id: id,
  })
  if (error) throw new Error(rpcErrorMessage(error))
  db.programs = (db.programs || []).filter((p) => p.id !== id)
  saveOfflineSnap(db)
  await notifyPeers('programs')
}

/** Сдвинуть программу в списке: dir = -1 — выше, 1 — ниже. */
export async function moveProgram(id, dir, kind = null, groupId = null) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token) throw new Error('Нужен вход')
  const { data, error } = await supabase.rpc('rasp_program_move', {
    p_token: session.token,
    p_id: id,
    // На сервере порядок обратный (как у новостей): выше = меньше sort_order.
    p_dir: dir === 1 ? -1 : 1,
  })
  if (error) throw new Error(rpcErrorMessage(error))
  await refreshPrograms(kind, groupId)
  await notifyPeers('programs')
  return data
}

export function isSiteEnabled() {
  // До инициализации не показываем заглушку.
  if (!db) return true
  return db.siteEnabled !== false
}

export function getClosedMessage() {
  return (
    (db && db.closedMessage) ||
    'Сайт временно закрыт. Зайдите позже.'
  )
}

/** Подтянуть флаг «сайт включён» и настройки без полной перезагрузки данных. */
export async function refreshSiteGate({strict = false} = {}) {
  if (!supabaseConfigured || !supabase) return isSiteEnabled()
  try {
    const { data, error } = await withTimeout(supabase.rpc('rasp_public_meta'), 8000, 'статуса сайта')
    if (error && strict) throw error
    if (error) {
      // Сеть моргнула — НЕ переключаем статус (иначе мигает «сайт выключен»).
      return isSiteEnabled()
    }
    const meta = parseMetaPayload(data)
    if (!db) return true
    // Меняем флаг только при явном boolean с сервера.
    if (meta && typeof meta.siteEnabled === 'boolean') db.siteEnabled = meta.siteEnabled
    else if (meta && typeof meta.siteenabled === 'boolean') db.siteEnabled = meta.siteenabled
    if (meta?.closedMessage || meta?.closedmessage) {
      db.closedMessage = meta.closedMessage || meta.closedmessage
    }
    if (meta?.semesterLabel) db.semesterLabel = meta.semesterLabel
    Object.assign(db, settingsFromMeta(meta, db))
    saveOfflineSnap(db)
    return db.siteEnabled !== false
  } catch (error) {
    if (strict) throw error
    return isSiteEnabled()
  }
}

export async function setSiteEnabled(enabled, message = null) {
  if (!supabaseConfigured || !supabase) throw new Error('Нет связи с сервером')
  const session = getSession()
  if (!session?.token || session.role !== 'admin') throw new Error('Нужен вход админа')
  const { data, error } = await withTimeout(
    supabase.rpc('rasp_set_site_enabled', {
      p_token: session.token,
      p_enabled: !!enabled,
      p_message: message || null,
    }),
    15000,
    'переключения сайта',
  )
  if (error) throw new Error(rpcErrorMessage(error))
  let payload = data
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload)
    } catch {
      /* keep */
    }
  }
  if (Array.isArray(payload)) payload = payload[0]
  if (db) {
    db.siteEnabled = !!enabled
    if (payload?.closedMessage || payload?.closedmessage) {
      db.closedMessage = payload.closedMessage || payload.closedmessage
    }
    saveOfflineSnap(db)
  }
  return payload
}

export function resolveLesson(lesson, override) {
  if (!override) {
    return {
      ...lesson,
      effectiveSubject: lesson.subject,
      effectiveRoom: lesson.room,
      cancelled: false,
      overrideType: null,
    }
  }
  if (override.type === 'cancelled') {
    return {
      ...lesson,
      effectiveSubject: lesson.subject,
      effectiveRoom: lesson.room,
      cancelled: true,
      overrideType: 'cancelled',
      note: override.note,
    }
  }
  if (override.type === 'room_only') {
    return {
      ...lesson,
      effectiveSubject: lesson.subject,
      effectiveRoom: override.newRoom || lesson.room,
      cancelled: false,
      overrideType: 'room_only',
      oldRoom: lesson.room,
    }
  }
  if (override.type === 'subject') {
    return {
      ...lesson,
      effectiveSubject: override.newSubject || lesson.subject,
      effectiveRoom: lesson.room,
      cancelled: false,
      overrideType: 'subject',
      oldSubject: lesson.subject,
    }
  }
  return {
    ...lesson,
    effectiveSubject: override.newSubject || lesson.subject,
    effectiveRoom: override.newRoom || lesson.room,
    cancelled: false,
    overrideType: 'subject_and_room',
    oldSubject: lesson.subject,
    oldRoom: lesson.room,
  }
}

export { CODE_SALT }
