import { el } from '../lib/security.js'
import '../styles-group-usage.css'

const periods = [
  { key: 'todayUnique', label: 'Сегодня' },
  { key: 'last7Unique', label: '7 дней' },
  { key: 'last30Unique', label: '30 дней' },
]

export function renderGroupUsage(stats) {
  // Older backends may have the original overall visit counters but no
  // group breakdown. Avoid showing misleading zeros until the migration.
  const source = stats?.groupUsage ?? stats?.groupusage
  const root = el('section', { className: 'stats-group-usage' })
  root.append(
    el('h3', { text: 'Посещения по группам' }),
    el('p', { className: 'muted', text: 'Последняя выбранная группа каждого браузера за период.' }),
  )
  const since=stats?.groupUsageSince||stats?.groupusagesince
  const start=since?new Date(since):null
  if(start&&!Number.isNaN(start.getTime()))root.append(el('p',{className:'muted',text:'Новый учёт с '+start.toLocaleString('ru-RU',{day:'numeric',month:'long',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'})}))
  if (!Array.isArray(source)) {
    root.append(el('p', { className: 'muted', text: 'Статистика по группам пока недоступна.' }))
    return root
  }

  let selected = 'last7Unique'
  const controls = el('div', { className: 'stats-group-periods', role: 'group', 'aria-label': 'Период статистики' })
  const summary = el('p', { className: 'stats-group-summary', 'aria-live': 'polite' })
  const list = el('div', { className: 'stats-group-list' })
  const fmt = new Intl.NumberFormat('ru-RU')
  const count = (row, key) => {
    const n = Number(row?.[key] ?? row?.[key.toLowerCase()] ?? 0)
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
  }
  const rows = source.map(row => ({
    ...row,
    groupName: String(row?.groupName ?? row?.groupname ?? 'Без выбранной группы'),
  }))

  function paint() {
    controls.querySelectorAll('button').forEach(button => {
      button.classList.toggle('is-on', button.dataset.period === selected)
      button.setAttribute('aria-pressed', String(button.dataset.period === selected))
    })
    const ranked = rows.map(row => ({ ...row, count: count(row, selected) }))
      .filter(row => row.count > 0)
      .sort((a, b) => b.count - a.count || a.groupName.localeCompare(b.groupName, 'ru'))
    const actualGroups = ranked.filter(row => row.groupId ?? row.groupid).length
    const total = ranked.reduce((sum, row) => sum + row.count, 0)
    summary.textContent = 'Групп: ' + fmt.format(actualGroups) + ' · Браузеров: ' + fmt.format(total)
    list.replaceChildren()
    if (!ranked.length) {
      list.append(el('p', { className: 'muted', text: 'За этот период данных нет.' }))
      return
    }
    const max = ranked[0].count
    for (const row of ranked) {
      const meter = el('div', { className: 'stats-group-meter', 'aria-hidden': 'true' },
        [el('span', { style: 'width:' + (row.count / max * 100).toFixed(2) + '%' })])
      list.append(el('div', { className: 'stats-group-row' }, [
        el('div', { className: 'stats-group-row-head' }, [
          el('span', { className: 'stats-group-name', text: row.groupName }),
          el('strong', { text: fmt.format(row.count) }),
        ]), meter,
      ]))
    }
  }
  controls.append(...periods.map(period => el('button', {
    type: 'button', className: 'stats-group-period',
    'data-period': period.key, 'aria-pressed': 'false',
    text: period.label,
    onClick: () => { selected = period.key; paint() },
  })))
  root.append(controls, summary, list)
  paint()
  return root
}
