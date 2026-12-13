// Pure rules for the orphaned-upload cleanup (supabase/maintenance/orphan-uploads.mjs). No I/O here, so every rule is
// unit-tested. An object is a deletion CANDIDATE only when all of these hold:
//   1. its path matches the exact pattern the submission gateway / administrator uploads create in that bucket
//      (anything else — legacy, hand-made or unexpected objects — is reported and KEPT);
//   2. it is older than the age threshold (default 72 h, never less than 24 h), so an upload whose record is still being
//      written is never touched;
//   3. no database record references it (students, school files, school images, services, feedback — whatever their
//      status: pending, approved, rejected and archived records all keep their files; retention is a separate decision).

export const MIN_AGE_HOURS = 24
export const DEFAULT_AGE_HOURS = 72

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const IMG = '(?:jpg|png|webp)'

/** Where each bucket's references live, and the only object paths the cleanup may consider. */
export const BUCKETS = {
  'student-photos': {
    // batches/: photos from a school's ZIP (migration 20261024090001), referenced by the batch until reviewed and by
    // the student once approved.
    folders: ['submissions', 'batches'],
    patterns: [new RegExp(`^submissions/${UUID}\\.(?:jpg|png)$`), new RegExp(`^batches/${UUID}/${UUID}\\.(?:jpg|png)$`)],
    references: [{ table: 'students', column: 'photo_path' }, { table: 'student_photo_uploads', column: 'storage_path' }],
  },
  'school-uploads': {
    folders: ['incoming'],
    patterns: [new RegExp(`^incoming/${UUID}\\.(?:xlsx|xls|csv)$`)],
    references: [{ table: 'uploaded_files', column: 'storage_path', bucketColumn: 'storage_bucket' }],
  },
  'school-images': {
    folders: ['schools', 'submissions'],
    patterns: [new RegExp(`^schools/${UUID}/${UUID}\\.${IMG}$`), new RegExp(`^submissions/${UUID}/[0-9a-f]{64}\\.${IMG}$`)],
    references: [{ table: 'school_images', column: 'storage_path' }],
  },
  'content-images': {
    folders: ['services', 'feedback'],
    patterns: [new RegExp(`^services/${UUID}/${UUID}\\.${IMG}$`), new RegExp(`^feedback/${UUID}/${UUID}\\.${IMG}$`)],
    references: [{ table: 'services', column: 'image_path' }, { table: 'feedback', column: 'image_path' }],
  },
}

export function ageHours(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_AGE_HOURS
  const n = Number(value)
  if (!Number.isFinite(n) || n < MIN_AGE_HOURS) throw new Error(`--min-age-hours must be a number of at least ${MIN_AGE_HOURS}`)
  return n
}

/**
 * Splits listed objects into candidates and kept objects (with the reason each is kept).
 * objects: [{ name, createdAt }] (full path within the bucket); referenced: Set of paths.
 */
export function classify(bucket, objects, referenced, { now, minAgeHours }) {
  const rules = BUCKETS[bucket]
  if (!rules) throw new Error(`unknown bucket ${bucket}`)
  const cutoff = now - minAgeHours * 3600_000
  const out = { candidates: [], kept: { referenced: 0, recent: 0, unrecognised: 0, undated: 0 } }
  for (const o of objects) {
    if (!rules.patterns.some((p) => p.test(o.name))) { out.kept.unrecognised++; continue }
    if (referenced.has(o.name)) { out.kept.referenced++; continue }
    const created = Date.parse(o.createdAt ?? '')
    if (!Number.isFinite(created)) { out.kept.undated++; continue }
    if (created > cutoff) { out.kept.recent++; continue }
    out.candidates.push(o.name)
  }
  return out
}

/** The project ref of a hosted Supabase URL (https://<ref>.supabase.co), or 'local' for localhost. */
export function projectRef(url) {
  const u = new URL(url)
  if (['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return 'local'
  return u.hostname.split('.')[0]
}

/** True for keys that can only act as the public: they must never be used (the cleanup needs the server key). */
export function isPublicKey(key) {
  if (key.startsWith('sb_publishable_')) return true
  if (key.startsWith('eyJ')) {
    try {
      const role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8')).role
      return role !== 'service_role'
    } catch {
      return true
    }
  }
  return !key.startsWith('sb_secret_')
}
