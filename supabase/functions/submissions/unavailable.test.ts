import { assertEquals } from '../_shared/testing.ts'
import { unavailableHandler } from './unavailable.ts'

const SITE = 'https://anudityaid.netlify.app'
const req = (method: string, origin?: string) => new Request('https://fn.local/submissions', { method, headers: origin ? { origin } : {} })

Deno.test('not configured: the own site gets CORS headers, so the browser shows the clear "unavailable" message', async () => {
  const h = unavailableHandler(`${SITE}, https://www.example.com`)
  const pre = h(req('OPTIONS', SITE))
  assertEquals([pre.status, pre.headers.get('access-control-allow-origin')], [204, SITE])
  const post = h(req('POST', SITE))
  assertEquals([post.status, post.headers.get('access-control-allow-origin'), (await post.json()).error], [503, SITE, 'not_configured'])
})

Deno.test('not configured: other sites, or a broken ALLOWED_ORIGINS, get no CORS headers; nothing is processed', async () => {
  const other = unavailableHandler(SITE)(req('POST', 'https://evil.example'))
  assertEquals([other.status, other.headers.get('access-control-allow-origin')], [503, null])
  const broken = unavailableHandler('*')(req('OPTIONS', SITE))
  assertEquals([broken.status, broken.headers.get('access-control-allow-origin')], [503, null])
  assertEquals((await unavailableHandler(undefined)(req('POST')).json()).message, 'Submissions are temporarily unavailable. Please try again later.')
})
