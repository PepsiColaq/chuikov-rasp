export async function deliver(batch, send) {
  const p_sent = [], p_gone = []
  const jobs = [...batch]
  async function run() {
    while (jobs.length) {
      const job = jobs.shift()
      try {
        const url = new URL(job.subscription.endpoint)
        if (url.protocol !== 'https:' || url.port || url.username || url.password ||
            !/^(?:fcm\.googleapis\.com|(?:[a-z0-9-]+\.)*(?:push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com))$/.test(url.hostname)) {
          p_gone.push(job.id)
          continue
        }
        await send(job.subscription, JSON.stringify(job.payload), {TTL: 3600, timeout: 8000, urgency: 'normal'})
        p_sent.push(job.id)
      } catch (error) {
        if ([404,410].includes(error.statusCode)) p_gone.push(job.id)
        else if ([400,413].includes(error.statusCode)) p_sent.push(job.id)
        // Other failures remain leased until the next retry. Never log endpoints.
      }
    }
  }
  await Promise.all(Array.from({length: 10}, run))
  return {p_sent,p_gone}
}