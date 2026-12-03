// Release compatibility check (read-only, local only): which frontend works with which set of migrations?
//
//   git archive HEAD src | tar -x -C <dir>/old        (the committed frontend, e.g. the one deployed today)
//   node supabase/verification/emulator/release-compatibility.mjs old=<dir>/old/src new=src [--rollback]
//   (needs @electric-sql/pglite: set PGLITE_ROOT, as for run-db-tests.mjs)
//
// For every frontend source tree and every migration level (1–16, 1–22, 1–23) it applies the migrations to a fresh
// in-memory emulator and checks what that frontend actually calls:
//   - every `.rpc('name', { p_… })`: the function exists with those parameter names, and the calling role may execute it
//     (`admin_*` as authenticated, everything else as anon);
//   - every `.from('table').select(…)` with a resolvable column list: the table and columns exist;
//   - every `.storage.from(bucket).upload(…)`: an INSERT policy for that bucket exists for the role that uploads;
//   - a call to the submission gateway (Edge Function): the database objects the gateway needs exist.
// With --rollback it also checks migrations 1–23 followed by supabase/rollback/20261022090001_submission_gateway.rollback.sql.
// It is static and conservative: it proves "this call can work / cannot work" at the database level. It does not run
// the frontend, and it says nothing about hosted settings.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SUPABASE = path.resolve(HERE, '../..')
const req = createRequire(path.join(process.env.PGLITE_ROOT ?? process.cwd(), 'noop.js'))
const { PGlite } = req('@electric-sql/pglite')
const { pgcrypto } = req('@electric-sql/pglite/contrib/pgcrypto')
const { pg_trgm } = req('@electric-sql/pglite/contrib/pg_trgm')

const ROLLBACK = process.argv.includes('--rollback')
const LEVELS = ROLLBACK ? [16, 22, 23, 'rollback'] : [16, 22, 23]
const trees = Object.fromEntries(process.argv.slice(2).filter((a) => !a.startsWith('--')).map((a) => a.split('=')))
if (!Object.keys(trees).length) {
  console.error('usage: node release-compatibility.mjs <label>=<src dir> [...]')
  process.exit(2)
}

// ------------------------------------------------------------------------------------------- frontend extraction
const listFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]))
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

function extract(srcDir) {
  const files = listFiles(path.join(srcDir, 'services', 'supabase')).filter((f) => /\.ts$/.test(f) && !/\.test\.ts$|fakeClient/.test(f))
  const code = files.map((f) => strip(fs.readFileSync(f, 'utf8'))).join('\n')
  // String constants (possibly concatenated) used as column lists.
  const consts = {}
  for (const m of code.matchAll(/(?:export )?const ([A-Z_]+)\s*=\s*((?:'[^']*'\s*\+?\s*)+)/g)) consts[m[1]] = [...m[2].matchAll(/'([^']*)'/g)].map((x) => x[1]).join('')
  const rpcs = [...code.matchAll(/\.rpc\(\s*'(\w+)'\s*(?:,\s*\{([\s\S]*?)\}\s*)?\)/g)].map((m) => ({ name: m[1], keys: m[2] ? [...m[2].matchAll(/(p_\w+)\s*:/g)].map((k) => k[1]) : [] }))
  const selects = []
  for (const m of code.matchAll(/\.from\('(\w+)'\)\.select\(\s*(`[^`]*`|'[^']*'|[A-Z_]+)/g)) {
    let cols = m[2]
    if (/^[A-Z_]+$/.test(cols)) cols = consts[cols]
    else if (cols.startsWith('`')) cols = cols.slice(1, -1).replace(/\$\{([A-Z_]+)\}/g, (_, c) => consts[c] ?? '')
    else cols = cols.slice(1, -1)
    if (cols === undefined) continue
    // Drop embedded relations "school:schools(name, code)" and aliases; keep plain column names.
    const plain = cols.replace(/\w+:\w+\([^)]*\)/g, '').split(',').map((c) => c.trim()).filter((c) => /^\w+$/.test(c))
    selects.push({ table: m[1], cols: plain })
  }
  const uploads = [...code.matchAll(/storage\.from\(\s*([A-Z_]+|'[^']+')\s*\)\.upload\(/g)].map((m) => (m[1].startsWith("'") ? m[1].slice(1, -1) : consts[m[1]] ?? m[1]))
  // Which buckets an upload goes to, from the module's bucket constants (e.g. PHOTO_BUCKET = 'student-photos').
  const usesGateway = /functions\.invoke\(/.test(code) || /callGateway\(/.test(code)
  return { rpcs: dedupe(rpcs, (r) => `${r.name}:${r.keys.join(',')}`), selects: dedupe(selects, (s) => `${s.table}:${s.cols.join(',')}`), uploads: [...new Set(uploads)], usesGateway }
}
const dedupe = (xs, key) => [...new Map(xs.map((x) => [key(x), x])).values()]

// ------------------------------------------------------------------------------------------- database levels
async function database(level) {
  const db = new PGlite({ extensions: { pgcrypto, pg_trgm } })
  await db.exec(fs.readFileSync(path.join(HERE, 'prelude.sql'), 'utf8'))
  const migrations = fs.readdirSync(path.join(SUPABASE, 'migrations')).filter((x) => x.endsWith('.sql')).sort().slice(0, level === 'rollback' ? 23 : level)
  for (const f of migrations) await db.exec(fs.readFileSync(path.join(SUPABASE, 'migrations', f), 'utf8'))
  if (level === 'rollback') await db.exec(fs.readFileSync(path.join(SUPABASE, 'rollback', '20261022090001_submission_gateway.rollback.sql'), 'utf8'))
  return db
}
const q = async (db, sql, params = []) => (await db.query(sql, params)).rows

async function checkTree(db, use) {
  const problems = []
  for (const r of use.rpcs) {
    const fns = await q(db, `select p.oid, coalesce(p.proargnames, '{}') as args,
        has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [r.name])
    const fit = fns.find((f) => r.keys.every((k) => f.args.includes(k)))
    const role = r.name.startsWith('admin_') ? 'auth' : 'anon'
    if (!fns.length) problems.push(`rpc ${r.name}: function missing`)
    else if (!fit) problems.push(`rpc ${r.name}(${r.keys.join(', ')}): no version with these parameters`)
    else if (!fit[role]) problems.push(`rpc ${r.name}: ${role === 'auth' ? 'authenticated' : 'anon'} has no EXECUTE`)
  }
  for (const s of use.selects) {
    const cols = (await q(db, `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1`, [s.table])).map((c) => c.column_name)
    if (!cols.length) { problems.push(`table ${s.table}: missing`); continue }
    const missing = s.cols.filter((c) => !cols.includes(c))
    if (missing.length) problems.push(`select ${s.table}: missing column(s) ${missing.join(', ')}`)
  }
  for (const bucket of use.uploads) {
    const pol = await q(db, `select count(*)::int as n from pg_policies where schemaname = 'storage' and tablename = 'objects' and cmd = 'INSERT'
        and (coalesce(with_check, '') like '%' || $1 || '%')`, [bucket])
    if (!pol[0].n) problems.push(`upload to ${bucket}: no INSERT policy (direct browser upload refused)`)
  }
  if (use.usesGateway) {
    const g = await q(db, `select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'gateway_rate_limit_hit' and has_function_privilege('service_role', p.oid, 'execute')`)
    if (!g[0].n) problems.push('submission gateway: public.gateway_rate_limit_hit missing (migration 23), so every gateway call fails closed')
  }
  return problems
}

const uses = Object.fromEntries(Object.entries(trees).map(([label, dir]) => [label, extract(dir)]))
for (const [label, u] of Object.entries(uses)) {
  console.log(`${label}: ${u.rpcs.length} rpc call shapes, ${u.selects.length} column lists, uploads to [${u.uploads.join(', ')}], gateway: ${u.usesGateway ? 'yes' : 'no'}`)
}
for (const level of LEVELS) {
  const db = await database(level)
  for (const [label, u] of Object.entries(uses)) {
    const problems = await checkTree(db, u)
    const levelName = level === 'rollback' ? '1–23 then the migration-23 rollback' : `1–${level}`
    console.log(`\n== ${label} frontend + migrations ${levelName}: ${problems.length ? `${problems.length} PROBLEM(S)` : 'no database-level problem found'}`)
    for (const p of problems) console.log(`   - ${p}`)
  }
  await db.close()
}
