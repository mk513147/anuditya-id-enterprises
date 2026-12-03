/**
 * Edge Function `submissions`: the only way to submit public forms and upload images (see handler.ts and
 * docs/submission-gateway.md). Configuration comes from Supabase secrets; when anything required is missing, every
 * request is refused (fail closed) and the names of the missing settings are logged, never their values.
 */
import { readConfig } from '../_shared/config.ts'
import { processImage } from '../_shared/image.ts'
import { createSupabaseBackend } from './backend.ts'
import { createHandler } from './handler.ts'
import { unavailableHandler } from './unavailable.ts'

const loaded = readConfig((name) => Deno.env.get(name))

const handler = loaded.ok
  ? createHandler({ config: loaded.config, backend: createSupabaseBackend(loaded.config), processImage })
  : null
if (!loaded.ok) console.error(JSON.stringify({ event: 'not_configured', missing: loaded.missing }))
else console.log(JSON.stringify({ event: 'configured', serverKey: loaded.config.keySource, ipSource: loaded.config.ipSource?.kind ?? 'none', ipDiagnostics: loaded.config.ipDiagnostics }))

const unavailable = unavailableHandler(Deno.env.get('ALLOWED_ORIGINS'))

Deno.serve((req) => (handler ? handler(req) : Promise.resolve(unavailable(req))))
