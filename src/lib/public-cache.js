// Strict allowlist. No credentials, account lookups or student records in keys.
export function publicCache(fetcher, ttl = 3500) {
  const entries = new Map()
  function request(input, init = {}) {
    const url = new URL(input.url || input)
    const method = (init.method || input.method || 'GET').toUpperCase()
    const name = url.pathname.split('/').pop()
    const table = method === 'GET' && /\/rest\/v1\/(homework|overrides|session_lessons|lessons|groups)$/.test(url.pathname)
    const rpc = method === 'POST' && /\/rpc\/(rasp_news|rasp_public_meta)$/.test(url.pathname)
    if (!table && !rpc) {
      if (method !== 'GET' && method !== 'HEAD' && name !== 'rasp_sync_probe') entries.clear()
      return fetcher(input, init)
    }
    const headers = new Headers(init.headers || input.headers)
    if (init.signal || input.signal || headers.has('range') || init.cache === 'no-store') return fetcher(input,init)
    const body = init.body || ''
    if (rpc) {
      try {
        const args = JSON.parse(body || '{}')
        if (typeof body !== 'string' || Object.keys(args).some(k => !['p_group_id','p_limit'].includes(k))) return fetcher(input,init)
      } catch { return fetcher(input,init) }
    }
    const key = JSON.stringify([method,url.href,body,headers.get('accept'),headers.get('prefer')])
    const old = entries.get(key)
    if (old && old.until > Date.now()) return old.pending.then(response => response.clone())
    const entry = { until: Date.now() + ttl }
    const drop = () => { if (entries.get(key) === entry) entries.delete(key) }
    entry.pending = fetcher(input, init).then(response => {
      if (!response.ok || response.headers.get('cache-control')?.includes('no-store')) drop()
      return response
    }, error => { drop(); throw error })
    entries.set(key, entry)
    setTimeout(drop,ttl)
    if (entries.size > 24) entries.delete(entries.keys().next().value)
    return entry.pending.then(response => response.clone())
  }
  request.clear = () => entries.clear()
  return request
}