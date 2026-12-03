// Tests for the orphaned-upload cleanup. Everything runs locally: the rules are pure, and the script runs against a fake
// Storage / PostgREST server on 127.0.0.1. No hosted project is contacted.
import { spawn } from 'node:child_process'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { BUCKETS, ageHours, classify, isPublicKey, projectRef } from './lib/orphans.mjs'

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'orphan-uploads.mjs')
const SECRET = 'sb_secret_TEST_cleanup_key'
const NOW = Date.parse('2026-12-03T12:00:00Z')
const U = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const old = new Date(NOW - 100 * 3600_000).toISOString()
const fresh = new Date(Date.now() - 2 * 3600_000).toISOString()
const ancient = new Date(Date.now() - 200 * 3600_000).toISOString()

describe('rules', () => {
  const refs = new Set([`submissions/${U(1)}.jpg`])
  const objects = [
    { name: `submissions/${U(1)}.jpg`, createdAt: old }, // referenced (e.g. a PENDING student)
    { name: `submissions/${U(2)}.jpg`, createdAt: old }, // orphan
    { name: `submissions/${U(3)}.png`, createdAt: new Date(NOW - 5 * 3600_000).toISOString() }, // too recent
    { name: 'submissions/notes.txt', createdAt: old }, // not a gateway path
    { name: `submissions/${U(4)}.webp`, createdAt: old }, // wrong type for this bucket
    { name: `submissions/${U(5)}.jpg` }, // no date
  ]

  it('only old, unreferenced objects with an exact gateway path are candidates; everything else is kept with a reason', () => {
    const r = classify('student-photos', objects, refs, { now: NOW, minAgeHours: 72 })
    expect(r.candidates).toEqual([`submissions/${U(2)}.jpg`])
    expect(r.kept).toEqual({ referenced: 1, recent: 1, unrecognised: 2, undated: 1 })
  })

  it('covers every private bucket the gateway writes to, with its referencing columns', () => {
    expect(Object.keys(BUCKETS).sort()).toEqual(['content-images', 'school-images', 'school-uploads', 'student-photos'])
    expect(BUCKETS['content-images'].references.map((r) => r.table).sort()).toEqual(['feedback', 'services'])
    const ok = (b, p) => classify(b, [{ name: p, createdAt: old }], new Set(), { now: NOW, minAgeHours: 72 }).candidates.length === 1
    expect(ok('school-images', `submissions/${U(1)}/${'a'.repeat(64)}.png`)).toBe(true)
    expect(ok('school-images', `schools/${U(1)}/${U(2)}.webp`)).toBe(true)
    expect(ok('content-images', `feedback/${U(1)}/${U(1)}.jpg`)).toBe(true)
    expect(ok('school-uploads', `incoming/${U(1)}.xlsx`)).toBe(true)
    expect(ok('school-uploads', `incoming/../${U(1)}.xlsx`)).toBe(false)
  })

  it('the age threshold defaults to 72 h and can never go below 24 h', () => {
    expect(ageHours(undefined)).toBe(72)
    expect(ageHours('48')).toBe(48)
    for (const bad of ['1', '23', '-5', 'abc']) expect(() => ageHours(bad)).toThrow()
  })

  it('refuses public keys and recognises the project', () => {
    expect(isPublicKey('sb_publishable_x')).toBe(true)
    expect(isPublicKey(SECRET)).toBe(false)
    const jwt = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.sig`
    expect(isPublicKey(jwt('anon'))).toBe(true)
    expect(isPublicKey(jwt('service_role'))).toBe(false)
    expect(projectRef('https://abcd1234.supabase.co')).toBe('abcd1234')
    expect(projectRef('http://127.0.0.1:5000')).toBe('local')
  })
})

// ------------------------------------------------------------------------------------------- the script, end to end
function fakeProject({ referenceAfterListing } = {}) {
  const objects = {
    'student-photos': [
      { name: `submissions/${U(1)}.jpg`, created_at: ancient }, // pending student's photo → kept
      { name: `submissions/${U(2)}.jpg`, created_at: ancient }, // orphan → candidate
      { name: `submissions/${U(3)}.jpg`, created_at: fresh }, // recent → kept
    ],
    'school-uploads': [{ name: `incoming/${U(9)}.csv`, created_at: ancient }],
    'school-images': [],
    'content-images': [{ name: `feedback/${U(7)}/${U(7)}.png`, created_at: ancient }],
  }
  const refs = { students: [`submissions/${U(1)}.jpg`], uploaded_files: [`incoming/${U(9)}.csv`], school_images: [], services: [], feedback: [] }
  const deleted = []
  let listings = 0
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const send = (s, b) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)) }
      if (req.headers.apikey !== SECRET || req.headers.authorization) return send(401, { message: 'bad key handling' })
      const u = new URL(req.url, 'http://x')
      const list = u.pathname.match(/^\/storage\/v1\/object\/list\/([\w-]+)$/)
      if (list) {
        listings++
        const { prefix } = JSON.parse(raw)
        const bucket = list[1]
        const inside = objects[bucket].filter((o) => o.name.startsWith(`${prefix}/`)).map((o) => o.name.slice(prefix.length + 1))
        const entries = [...new Set(inside.map((n) => (n.includes('/') ? n.split('/')[0] : null)).filter(Boolean))].map((f) => ({ name: f, id: null }))
        const files = objects[bucket].filter((o) => o.name.startsWith(`${prefix}/`) && !o.name.slice(prefix.length + 1).includes('/')).map((o) => ({ name: o.name.slice(prefix.length + 1), id: o.name, created_at: o.created_at }))
        return send(200, [...entries, ...files])
      }
      const del = u.pathname.match(/^\/storage\/v1\/object\/([\w-]+)$/)
      if (del && req.method === 'DELETE') {
        const { prefixes } = JSON.parse(raw)
        for (const p of prefixes) { deleted.push(`${del[1]}/${p}`); objects[del[1]] = objects[del[1]].filter((o) => o.name !== p) }
        return send(200, prefixes.map((name) => ({ name })))
      }
      const rest = u.pathname.match(/^\/rest\/v1\/(\w+)$/)
      if (rest) {
        const table = rest[1]
        const column = u.searchParams.get('select')
        let values = refs[table] ?? []
        // Race: a record referencing the orphan is created after the listing; the re-check before deleting must see it.
        if (referenceAfterListing && table === 'students' && u.searchParams.get(column)?.startsWith('in.')) values = [...values, referenceAfterListing]
        const filter = u.searchParams.get(column) ?? ''
        if (filter.startsWith('in.')) values = values.filter((v) => filter.includes(`"${v}"`))
        return send(200, values.map((v) => ({ [column]: v })))
      }
      send(404, { message: 'not found' })
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, deleted, url: `http://127.0.0.1:${server.address().port}`, listings: () => listings })))
}
function run(env, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, '--allow-http-localhost', ...args], { env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, ...env } })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    child.on('close', (code) => resolve({ code, out }))
  })
}

describe('the cleanup script against a fake project', () => {
  let current
  afterEach(() => current?.server.close())

  it('dry run (the default) lists the orphans and deletes nothing; the key is never printed', async () => {
    current = await fakeProject()
    const r = await run({ SUPABASE_URL: current.url, SUPABASE_SECRET_KEY: SECRET }, ['--json'])
    expect(r.code).toBe(0)
    const report = JSON.parse(r.out)
    expect(report.mode).toBe('dry-run')
    expect(report.buckets['student-photos']).toMatchObject({ listed: 3, candidates: 1, deleted: 0, kept: { referenced: 1, recent: 1 } })
    expect(report.buckets['content-images'].candidates).toBe(1)
    expect(report.buckets['school-uploads'].candidates).toBe(0)
    expect(current.deleted).toEqual([])
    expect(r.out).not.toContain(SECRET)
  })

  it('--execute needs the matching project ref, then deletes only the orphans; a second run is a no-op (idempotent)', async () => {
    current = await fakeProject()
    const env = { SUPABASE_URL: current.url, SUPABASE_SECRET_KEY: SECRET }
    const refused = await run(env, ['--execute'])
    expect(refused.code).toBe(2)
    expect(refused.out).toMatch(/project-ref/)
    expect((await run(env, ['--execute', '--project-ref=someotherproject'])).code).toBe(2)
    expect(current.deleted).toEqual([])
    const r = await run(env, ['--execute', '--project-ref=local', '--json'])
    expect(r.code).toBe(0)
    expect(current.deleted.sort()).toEqual([`content-images/feedback/${U(7)}/${U(7)}.png`, `student-photos/submissions/${U(2)}.jpg`])
    const again = await run(env, ['--execute', '--project-ref=local', '--json'])
    expect(Object.values(JSON.parse(again.out).buckets).every((b) => b.deleted === 0 && b.candidates === 0)).toBe(true)
    expect(current.deleted).toHaveLength(2)
  })

  it('a record created after the listing protects its file (re-check right before deleting)', async () => {
    current = await fakeProject({ referenceAfterListing: `submissions/${U(2)}.jpg` })
    const r = await run({ SUPABASE_URL: current.url, SUPABASE_SECRET_KEY: SECRET }, ['--execute', '--project-ref=local', '--bucket=student-photos', '--json'])
    expect(JSON.parse(r.out).buckets['student-photos']).toMatchObject({ candidates: 1, deleted: 0, protectedOnRecheck: 1 })
    expect(current.deleted).toEqual([])
  })

  it('refuses public keys, a too-short age threshold, unknown buckets, and plain http to a real host', async () => {
    current = await fakeProject()
    for (const [env, args, msg] of [
      [{ SUPABASE_URL: current.url, SUPABASE_SECRET_KEY: 'sb_publishable_x' }, [], /public/],
      [{ SUPABASE_URL: current.url, SUPABASE_SECRET_KEY: SECRET }, ['--min-age-hours=1'], /at least 24/],
      [{ SUPABASE_URL: current.url, SUPABASE_SECRET_KEY: SECRET }, ['--bucket=avatars'], /unknown bucket/],
      [{ SUPABASE_URL: 'http://example.invalid', SUPABASE_SECRET_KEY: SECRET }, [], /https/],
      [{ SUPABASE_URL: current.url }, [], /SUPABASE_SECRET_KEY/],
    ]) {
      const r = await run(env, args)
      expect(r.code, String(msg)).toBe(2)
      expect(r.out).toMatch(msg)
    }
    expect(current.deleted).toEqual([])
  })
})
