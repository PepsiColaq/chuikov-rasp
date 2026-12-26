import { storageUrlCandidates } from './supabase.js'
import { el } from './security.js'
import { bindAvatarCandidates } from './transport.js'

export function avatarImage(url, attrs = {}, fallback = () => el('span', { text: '?' })) {
  const raw=String(url||'').trim()
  const candidates=storageUrlCandidates(raw)
  if(!candidates.length && /^\/(?!\/)/.test(raw))candidates.push(raw)
  if(!candidates.length)return fallback()
  const img=el('img',{...attrs,alt:'',referrerpolicy:'no-referrer'})
  return bindAvatarCandidates(img,candidates,fallback)
}
