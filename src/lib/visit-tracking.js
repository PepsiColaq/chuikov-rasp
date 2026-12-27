// Anonymous visit bookkeeping. The existing per-tab session counter stays separate
// from group switches. Serialisation prevents slow first-page requests overwriting
// a more recent selection. No account data is sent.
export function createVisitTracker({ rpc, visitorId, storage = () => globalThis.sessionStorage, now = () => new Date() }) {
  const TRACKED_SESSION_KEY = 'rasp_tracked_session'
  const TRACKED_GROUP_KEY = 'rasp_tracked_group_v1'
  const memory = new Map()
  let queue = Promise.resolve()
  const day = () => now().toISOString().slice(0, 10)
  const read = key => {
    try { return storage()?.getItem(key) ?? memory.get(key) ?? null }
    catch { return memory.get(key) ?? null }
  }
  const write = (key, value) => {
    memory.set(key, value)
    try { storage()?.setItem(key, value) } catch { /* private browser */ }
  }
  function enqueue(task) {
    queue = queue.then(task, task).catch(() => {})
    return queue
  }
  async function send(name, groupId) {
    const result = await rpc(name, { p_visitor_id: visitorId(), p_group_id: groupId || null })
    return !result?.error
  }
  async function setGroup(groupId, date) {
    if (!groupId || read(TRACKED_GROUP_KEY) === date + '|' + groupId) return
    if (await send('rasp_track_group_selection', groupId)) {
      write(TRACKED_GROUP_KEY, date + '|' + groupId)
      // Selection creates the first visit of the day if none was recorded yet.
      // If the boot visit is still pending, do not count it a second time.
      write(TRACKED_SESSION_KEY, date)
    }
  }
  return {
    trackVisit(groupId = null) {
      return enqueue(async () => {
        const date = day()
        const previous = read(TRACKED_SESSION_KEY)
        if (previous === date || previous === '1') {
          // Keep the old once-per-tab semantics when upgrading an existing tab.
          if (previous === '1') write(TRACKED_SESSION_KEY, date)
          await setGroup(groupId, date)
          return
        }
        if (await send('rasp_track_visit', groupId)) {
          write(TRACKED_SESSION_KEY, date)
          if (groupId) write(TRACKED_GROUP_KEY, date + '|' + groupId)
        }
      })
    },
    trackGroupSelection(groupId) {
      return enqueue(() => setGroup(groupId, day()))
    },
  }
}
