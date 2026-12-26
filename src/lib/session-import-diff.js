// Read-only estimate against the current local snapshot. The server's
// replacement scope is the Cartesian product of imported groups and dates.
export function summarizeSessionImport(rows, existing, replace = true) {
  const incoming = Array.isArray(rows) ? rows : []
  const groups = new Set(incoming.map(r => r.groupId))
  const dates = new Set(incoming.map(r => r.date))
  const key = r => JSON.stringify([r.groupId,r.date,r.start])
  const scope = r => JSON.stringify([r.groupId,r.date])
  const signature = r => JSON.stringify([key(r),r.end || r.start,r.subject || '',r.teacher || '',r.room || '',r.kind || '',!!r.remote])
  const current = (existing || []).filter(r => groups.has(r.groupId) && dates.has(r.date))
  const inputScopes = new Set(incoming.map(scope))
  const groupStats = new Map()
  const stat = id => {
    if (!groupStats.has(id)) groupStats.set(id, {groupId:id,added:0,changed:0,removed:0,unchanged:0,duplicates:0})
    return groupStats.get(id)
  }
  const exact = new Map()
  for (const old of current) {
    const k=signature(old)
    if (!exact.has(k)) exact.set(k,[])
    exact.get(k).push(old)
  }
  const unmatched = []
  for (const row of incoming) {
    const group = stat(row.groupId), matches=exact.get(signature(row))
    if (matches?.length) {
      matches.pop()
      if (replace) group.unchanged++
      else { group.duplicates++; group.added++ }
    } else if (replace) unmatched.push(row)
    else group.added++
  }
  let outsideInput = 0
  if (replace) {
    const oldBySlot = new Map()
    for (const list of exact.values()) for (const row of list) {
      const k=key(row)
      if (!oldBySlot.has(k)) oldBySlot.set(k,[])
      oldBySlot.get(k).push(row)
    }
    for (const row of unmatched) {
      const old=oldBySlot.get(key(row)), group=stat(row.groupId)
      if (old?.length) { old.pop(); group.changed++ }
      else group.added++
    }
    for (const list of oldBySlot.values()) for (const row of list) {
      stat(row.groupId).removed++
      if (!inputScopes.has(scope(row))) outsideInput++
    }
  }
  const perGroup=[...groupStats.values()]
  const sum=k=>perGroup.reduce((n,row)=>n+row[k],0)
  return {added:sum('added'),changed:sum('changed'),removed:sum('removed'),unchanged:sum('unchanged'),duplicates:sum('duplicates'),outsideInput,perGroup,
    affectedGroups:perGroup.filter(g=>g.added||g.changed||g.removed).length}
}
