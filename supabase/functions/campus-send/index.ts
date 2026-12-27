import webpush from 'npm:web-push@3.6.7'
import { deliver } from './delivery.mjs'

const secret = Deno.env.get('CAMPUS_CRON_SECRET')
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
async function rpc(name: string, args: object = {}) {
  const response = await fetch(Deno.env.get('SUPABASE_URL') + '/rest/v1/rpc/' + name, {
    method:'POST', headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify(args)
  })
  if (!response.ok) throw Error('Queue unavailable')
  return response.status === 204 ? null : response.json()
}
Deno.serve(async request => {
  if (request.method !== 'POST' || !secret || secret.length < 32 || request.headers.get('x-campus-secret') !== secret)
    return new Response(null,{status:403})
  try {
    webpush.setVapidDetails(Deno.env.get('VAPID_CONTACT')!,Deno.env.get('VAPID_PUBLIC_KEY')!,Deno.env.get('VAPID_PRIVATE_KEY')!)
    const start = Date.now()
    let processed = 0
    do {
      const jobs = await rpc('campus_claim')
      if (!jobs.length) break
      const result = await deliver(jobs, webpush.sendNotification.bind(webpush))
      await rpc('campus_finish',result)
      processed += result.p_sent.length + result.p_gone.length
      if (jobs.length < 50) break
    } while (Date.now() - start < 30000)
    return Response.json({processed})
  } catch { return new Response(null,{status:503}) }
})