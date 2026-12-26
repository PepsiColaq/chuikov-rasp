// Week strips represent teaching days, not the current calendar date.
// Their contents depend only on actual lessons and homework, never on selection.
export function stableWeekDays({ hasSaturday = false, hasSunday = false } = {}) {
  return [1, 2, 3, 4, 5, ...(hasSaturday ? [6] : []), ...(hasSunday ? [7] : [])]
}

// A calendar selection may fall on a hidden weekend. In a teaching-week view
// show the last visible day at or before it; keep the calendar selection intact.
export function visibleWeekDay(days, selected) {
  const day = Number(selected)
  return days.includes(day) ? day : [...days].reverse().find(d => d < day) || days[0] || 1
}
