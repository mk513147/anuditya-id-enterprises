#!/usr/bin/env node
// Orphaned-upload cleanup: removes Storage objects that no database record references (for example an upload whose
// submission the database then refused). See docs/maintenance-orphan-uploads.md.
//
//   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SECRET_KEY=<server key> node supabase/maintenance/orphan-uploads.mjs
//       [--min-age-hours=72] [--bucket=<name>] [--max-delete=500] [--json]          → DRY RUN (default): lists only
//       [--execute --project-ref=<ref>]                                             → deletes the candidates
//
// Safety:
//   - dry run unless --execute; --execute also needs --project-ref equal to the URL's project (wrong-project guard);
//   - only objects that match the exact gateway path patterns, are older than the threshold (>= 24 h, default 72 h) and
//     are referenced by NO record (whatever its status) are candidates; the references are checked AGAIN immediately
//     before each batch is deleted, so a record created meanwhile protects its file;
//   - idempotent: a second run finds nothing to do; deleting an object that is already gone is harmless;
//   - --max-delete caps one run (default 500); the server key comes from the environment only and is never printed.
// Do not run against production without the approvals in the staging checklist.
import { BUCKETS, ageHours, classify, isPublicKey, projectRef } from './lib/orphans.mjs'

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.length ? v.join('=') : true] }))
const fail = (msg, code = 2) => { console.error(`orphan-uploads: ${msg}`); process.exit(code) }

const url = (process.env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
const key = (process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim()
if (!url || !key) fail('set SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) in the environment')
let parsed
try { parsed = new URL(url) } catch { fail('SUPABASE_URL is not a URL') }
if (parsed.protocol !== 'https:' && !(args['allow-http-localhost'] && projectRef(url) === 'local')) fail('SUPABASE_URL must use https')
if (isPublicKey(key)) fail('the key is a public (publishable / anon) key; the cleanup needs the server key')
let minAgeHours
try { minAgeHours = ageHours(args['min-age-hours']) } catch (e) { fail(e.message) }
const maxDelete = args['max-delete'] === undefined ? 500 : Number(args['max-delete'])
if (!Number.isInteger(maxDelete) || maxDelete < 1) fail('--max-delete must be a positive whole number')
const execute = args.execute === true
if (execute && args['project-ref'] !== projectRef(url)) fail(`--execute needs --project-ref=${projectRef(url) === 'local' ? 'local' : '<the project ref in SUPABASE_URL>'} (wrong-project guard)`)
const buckets = args.bucket ? [args.bucket] : Object.keys(BUCKETS)
if (buckets.some((b) => !BUCKETS[b])) fail(`unknown bucket; known: ${Object.keys(BUCKETS).join(', ')}`)

const headers = { apikey: key, ...(key.startsWith('eyJ') ? { authorization: `Bearer ${key}` } : {}) }
async function http(path, init = {}) {
  const res = await fetch(`${url}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(30_000) })
  const text = await res.text()
  let body = null
  try { body = text ? JSON.parse(text) : null } catch { /* not JSON */ }
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path.split('?')[0]} → HTTP ${res.status}`)
  return body
}

/** Every object under a folder (recursively), with its creation time. */
async function listAll(bucket, folder) {
  const out = []
  for (let offset = 0; ; offset += 1000) {
    const page = await http(`/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefix: folder, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }),
    })
    for (const e of page ?? []) {
      const name = `${folder}/${e.name}`
      if (e.id === null || e.id === undefined) out.push(...(await listAll(bucket, name)))
      else out.push({ name, createdAt: e.created_at })
    }
    if (!page || page.length < 1000) return out
  }
}

/** The paths records reference in this bucket (all of them, or only among `only`). */
async function references(bucket, only) {
  const set = new Set()
  for (const ref of BUCKETS[bucket].references) {
    const filter = only
      ? `${ref.column}=in.${encodeURIComponent(`(${only.map((p) => `"${p}"`).join(',')})`)}`
      : `${ref.column}=not.is.null`
    const scope = ref.bucketColumn ? `&${ref.bucketColumn}=eq.${encodeURIComponent(bucket)}` : ''
    for (let offset = 0; ; offset += 1000) {
      const rows = await http(`/rest/v1/${ref.table}?select=${ref.column}&${filter}${scope}&order=${ref.column}&limit=1000&offset=${offset}`)
      for (const r of rows ?? []) if (r[ref.column]) set.add(r[ref.column])
      if (!rows || rows.length < 1000) break
    }
  }
  return set
}

const report = { mode: execute ? 'execute' : 'dry-run', minAgeHours, buckets: {} }
let budget = maxDelete
for (const bucket of buckets) {
  const objects = (await Promise.all(BUCKETS[bucket].folders.map((f) => listAll(bucket, f)))).flat()
  const { candidates, kept } = classify(bucket, objects, await references(bucket), { now: Date.now(), minAgeHours })
  const entry = { listed: objects.length, kept, candidates: candidates.length, deleted: 0, protectedOnRecheck: 0, notDeletedCap: 0, sample: candidates.slice(0, 20) }
  if (execute) {
    for (let i = 0; i < candidates.length; i += 100) {
      const batch = candidates.slice(i, i + 100).slice(0, Math.max(0, budget))
      if (!batch.length) { entry.notDeletedCap = candidates.length - i; break }
      const nowReferenced = await references(bucket, batch) // a record created since the listing protects its file
      const doomed = batch.filter((p) => !nowReferenced.has(p))
      entry.protectedOnRecheck += batch.length - doomed.length
      if (doomed.length) {
        await http(`/storage/v1/object/${encodeURIComponent(bucket)}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: doomed }) })
        entry.deleted += doomed.length
        budget -= doomed.length
      }
    }
  }
  report.buckets[bucket] = entry
}

if (args.json) console.log(JSON.stringify(report, null, 2))
else {
  console.log(`Orphaned uploads (${report.mode}; older than ${minAgeHours} h; project ${projectRef(url)})`)
  for (const [b, e] of Object.entries(report.buckets)) {
    console.log(`  ${b}: ${e.listed} listed, ${e.candidates} unreferenced and old enough` +
      (execute ? `, ${e.deleted} deleted, ${e.protectedOnRecheck} protected on re-check${e.notDeletedCap ? `, ${e.notDeletedCap} left (cap)` : ''}` : '') +
      ` | kept: ${e.kept.referenced} referenced, ${e.kept.recent} recent, ${e.kept.unrecognised} unrecognised path, ${e.kept.undated} undated`)
  }
  if (!execute) console.log('Dry run: nothing was deleted. Re-run with --execute --project-ref=<ref> after review.')
}
