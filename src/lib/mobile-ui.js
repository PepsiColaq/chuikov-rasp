import {
  createElement, GraduationCap, House, CalendarDays, BookOpen, ClipboardList, UserRound, Search,
  Clock3, ChartNoAxesColumn, Users, ArrowRightLeft, LifeBuoy, Trophy, MapPin, Sun, Moon,
  ChevronDown, ChevronLeft, ChevronRight, ArrowUpRight, Share2, CalendarCheck, Check,
  BookMarked, CircleCheck, CalendarMinus, Camera, Info, Snowflake, Bell, ShieldCheck, Settings2,
} from 'lucide'

const icons = {
  schedule: CalendarDays, grades: BookOpen, hw: ClipboardList, scores: ChartNoAxesColumn,
  teachers: Search, group: Users, overrides: ArrowRightLeft, dpo: GraduationCap,
  club: Trophy, support: LifeBuoy, more: UserRound, home: House, room: MapPin,
  clock: Clock3, sun: Sun, moon: Moon, down: ChevronDown, prev: ChevronLeft, next: ChevronRight,
  open: ArrowUpRight, share: Share2, today: CalendarCheck, done: Check,
  book: BookMarked, complete: CircleCheck, missed: CalendarMinus, camera: Camera, info: Info, snowflake: Snowflake, bell: Bell, access: ShieldCheck, settings: Settings2,
}

/** Тот же порог, что и у мобильной таблицы стилей. */
export function mobileLayout() {
  return window.matchMedia('(max-width: 1023px), (hover: none), (pointer: coarse)').matches
}

/** Декоративная пиктограмма рядом с текстом или внутри кнопки с aria-label. */
export function icon(name, size = 20) {
  return createElement(icons[name], {
    width: size, height: size, class: 'app-icon', 'stroke-width': 1.85, 'aria-hidden': 'true',
  })
}

// В расписании из таблицы предметы часто целиком набраны прописными.
// Меняем только подпись. Названия в расписании, поиске и журнале остаются ключами.
export function subjectLabel(value) {
  const title = String(value || '').trim()
  if (!title || title !== title.toUpperCase()) return title
  return title.replace(/[А-ЯЁ]+/gu, (word, index) => {
    if (/^(РФ|МДК|ПМ|ОП|УП|ПП|МВД|ОВД|МЧС|ФСБ|ГИБДД|УК|КПК|УПК|ПДД|ОБЖ|БЖД|ОБЗР|ЭВМ|ГТО|ИКТ|ПОУ|СМИ|ДТП|СССР|США|ЕГЭ|СПО)$/.test(word)) return word
    if (word === 'КОАП') return 'КоАП'
    return index === 0 ? word[0] + word.slice(1).toLowerCase() : word.toLowerCase()
  })
}
