/**
 * The submission gateway (Edge Function `submissions`). Every public submission and every image upload goes through
 * here; browsers can no longer call the submit functions or write to Storage directly (migration 20261022090001).
 *
 * Public form, in this order:
 *   1. a valid ticket for this form (issued by `session` after a server-side Turnstile check), bound to this client
 *   2. server-side rate limits (per client, per school, overall, per ticket); 429 with Retry-After when exceeded
 *   3. eligibility (the school is active)
 *   4. the gateway itself, with the service role, writes the object to a path it chooses (never one the client sent)
 *   5. the bytes are validated on the server (images: decoded, cleaned and re-encoded; spreadsheets: signature check)
 *   6. the database function registers it with the submission; it re-checks every field, the object and the path
 *   7. the record is stored as pending, and the object stays in a PRIVATE bucket until the administrator approves it.
 *
 * Administrator image uploads: a valid administrator session (checked against the profiles table), the same image
 * validation, then the administrator function is called with the administrator's own token (it checks is_admin()).
 */
import type { GatewayConfig, LimitName } from '../_shared/config.ts'
import { IMAGE_FAILURE_MESSAGE, type ImagePolicy, type ImageResult } from '../_shared/image.ts'
import { addressDiagnostics, clientAddress, clientKey, readTicket, sha256Short, signTicket, b64url, verifyTurnstile } from '../_shared/security.ts'
import { checkSpreadsheet, SPREADSHEET_MIME } from '../_shared/spreadsheet.ts'

export interface RpcError {
  message?: string
  code?: string
}
export interface Backend {
  /** One hit on a rate-limit bucket; true when still within the limit (public.gateway_rate_limit_hit). */
  rateLimitHit(bucket: string, limit: number, windowSeconds: number): Promise<boolean>
  schoolIsActive(schoolId: string): Promise<boolean>
  /** Service-role upload that never overwrites; 'exists' when the object is already there (an idempotent retry). */
  upload(bucket: string, path: string, data: Uint8Array, contentType: string, cacheControl: string): Promise<'stored' | 'exists'>
  /** Service-role removal of an object THIS request created and could not register, or one the database reported as no longer referenced. */
  remove(bucket: string, path: string): Promise<void>
  rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: RpcError | null }>
  /** The user id when the token is a valid session of the administrator (profiles.role = 'admin'), else null. */
  adminUserId(jwt: string): Promise<string | null>
  userRpc(jwt: string, name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: RpcError | null }>
  /** Removal with the administrator's own token (the Storage delete policy decides). */
  userRemove(jwt: string, bucket: string, path: string): Promise<void>
}

export interface HandlerDeps {
  config: GatewayConfig
  backend: Backend
  processImage: (bytes: Uint8Array, policy: ImagePolicy) => Promise<ImageResult>
  fetch?: typeof fetch
  now?: () => number
  log?: (event: Record<string, string | number>) => void
}

/** Largest request body accepted (a 10 MB spreadsheet plus the form fields). */
export const MAX_BODY_BYTES = 11 * 1024 * 1024
export const TICKET_SECONDS = 600
/** Uses per ticket: a form and its retries; a whole batch for school images; a whole ZIP (500 photos + retries) for student photos. */
export const SCOPES = { student: 3, feedback: 3, 'school-file': 3, 'school-image': 25, 'student-photos': 550 } as const
export type Scope = keyof typeof SCOPES
/** Ticket lifetime per scope (default TICKET_SECONDS): a 500-photo ZIP can take a while on a slow connection. */
const SCOPE_SECONDS: Partial<Record<Scope, number>> = { 'student-photos': 3600 }
/** Admission numbers as the students table allows them (migration 20261011150004). */
const ADMISSION_NO = /^[A-Za-z0-9/-]{1,20}$/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)

const STUDENT_PHOTO: ImagePolicy = { formats: ['jpeg', 'png'], maxOutputBytes: 2 * 1024 * 1024 }
const CONTENT_IMAGE: ImagePolicy = { formats: ['jpeg', 'png', 'webp'], maxOutputBytes: 5 * 1024 * 1024 }

class Refusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message)
  }
}
const refuse = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => new Refusal(status, code, message, extra)
const VERIFY_FAILED = () => refuse(403, 'verification_failed', 'The security check expired or was not completed. Please complete it again and resubmit.')

/**
 * The ORIGINAL file name as the uploader chose it, for display to the administrator: spaces, Unicode, capitalisation and
 * the extension are kept exactly. Only what a stored name may not contain is removed: any folder part, control and
 * direction-override characters, angle brackets. At most 255 characters (whole characters, never half of one). It is
 * display metadata only: never a storage path (the gateway chooses those) and never trusted as the file's type.
 */
export function safeName(raw: unknown, fallback: string): string {
  const base = String(raw ?? '').split(/[\\/]/).pop() ?? ''
  const cleaned = [...base]
    .filter((ch) => {
      const c = ch.codePointAt(0) ?? 0
      return c >= 0x20 && c !== 0x7f && !(c >= 0x80 && c <= 0x9f) && !(c >= 0x202a && c <= 0x202e) && !(c >= 0x2066 && c <= 0x2069) && ch !== '<' && ch !== '>'
    })
    .join('')
    .trim()
  const limited = [...cleaned].slice(0, 255).join('').trim()
  return limited && limited !== '.' && limited !== '..' ? limited : fallback
}

/** Replaces the extension with the one the content really has (the stored name never claims another type). */
const withExtension = (name: string, ext: string, allowed: string[]) => {
  const i = name.lastIndexOf('.')
  const stem = i > 0 && allowed.includes(name.slice(i + 1).toLowerCase()) ? name.slice(0, i) : name
  return `${stem.slice(0, 250)}.${ext}`
}

export function createHandler(deps: HandlerDeps): (req: Request) => Promise<Response> {
  const { config, backend } = deps
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((e) => console.log(JSON.stringify(e)))

  function headers(origin: string | null, extra: Record<string, string> = {}): Headers {
    const h = new Headers({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extra,
    })
    if (origin && config.allowedOrigins.includes(origin)) {
      h.set('access-control-allow-origin', origin)
      h.set('vary', 'Origin')
    }
    return h
  }
  const json = (origin: string | null, status: number, body: unknown, extra: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: headers(origin, extra) })

  async function limit(name: LimitName, bucket: string) {
    const { limit: max, windowSeconds } = config.limits[name]
    if (!(await backend.rateLimitHit(bucket, max, windowSeconds))) {
      const retry = windowSeconds - (Math.floor(now() / 1000) % windowSeconds)
      throw refuse(429, 'rate_limited', 'Too many submissions from here right now. Please wait a while and try again.', { retryAfter: retry })
    }
  }

  async function readBody(req: Request): Promise<FormData> {
    const declared = Number(req.headers.get('content-length') ?? '0')
    if (declared > MAX_BODY_BYTES) throw refuse(413, 'invalid_input', 'The upload is too large.')
    const type = req.headers.get('content-type') ?? ''
    if (!/^multipart\/form-data;/i.test(type)) throw refuse(400, 'invalid_input', 'Unsupported request.')
    if (!req.body) throw refuse(400, 'invalid_input', 'Unsupported request.')
    const reader = req.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw refuse(413, 'invalid_input', 'The upload is too large.')
      }
      chunks.push(value)
    }
    const body = new Uint8Array(size)
    let at = 0
    for (const c of chunks) { body.set(c, at); at += c.length }
    try {
      return await new Request('http://local/', { method: 'POST', headers: { 'content-type': type }, body }).formData()
    } catch {
      throw refuse(400, 'invalid_input', 'Unsupported request.')
    }
  }

  const text = (form: FormData, name: string, max = 2000): string => {
    const v = form.get(name)
    if (v === null) return ''
    if (typeof v !== 'string' || v.length > max) throw refuse(400, 'invalid_input', 'Some of the details are not valid. Please check them and try again.')
    return v
  }
  const file = (form: FormData, name: string): File | null => {
    const v = form.get(name)
    return v instanceof File && v.size > 0 ? v : null
  }

  async function image(f: File, policy: ImagePolicy, field: string): Promise<Extract<ImageResult, { ok: true }>> {
    const r = await deps.processImage(new Uint8Array(await f.arrayBuffer()), policy)
    if (!r.ok) {
      const message = r.reason === 'format_not_allowed' && policy === STUDENT_PHOTO ? 'The photo must be a JPG or PNG image.'
        : r.reason === 'output_too_large' && policy === STUDENT_PHOTO ? 'The photo is too large after processing (over 2 MB). Please choose a smaller photo.'
        : IMAGE_FAILURE_MESSAGE[r.reason]
      throw refuse(400, 'invalid_input', message, { field })
    }
    return r
  }

  /** Database refusals → safe answers (the database message is a fixed code word; details are never passed on). */
  function fromDatabase(error: RpcError, field?: string): Refusal {
    const m = error.message ?? ''
    if (m === 'school_unavailable') return refuse(422, 'school_unavailable', 'This school is not accepting submissions.')
    if (m === 'duplicate_image') return refuse(409, 'duplicate_image', 'This image has already been added to this school.')
    if (m === 'batch_closed') return refuse(409, 'invalid_input', 'This upload has already been reviewed by our team. Please start a new upload for any remaining photos.')
    if (m === 'not_authorized' || error.code === '42501') return refuse(403, 'permission_denied', 'You do not have permission to do that, or your session has expired. Please sign in again.')
    if (error.code === 'P0002' || m === 'not_found') return refuse(404, 'not_found', 'That record was not found.')
    if (['invalid_photo', 'invalid_file', 'invalid_image', 'invalid_input'].includes(m) || ['22023', '23514', '23502', '22P02', '22007', '22008', '22001', '23505'].includes(error.code ?? '')) {
      return refuse(400, 'invalid_input', 'Some of the details are not valid. Please check them and try again.', field && m.startsWith('invalid_') && m !== 'invalid_input' ? { field } : {})
    }
    return refuse(500, 'unknown', 'Something went wrong. Please try again.')
  }

  async function ticketFor(form: FormData, scope: Scope, key: string) {
    const t = await readTicket(config.ticketSecret, text(form, 'ticket', 8192), { scope, key, now: now() })
    if (!t.ok) throw VERIFY_FAILED()
    if (!(await backend.rateLimitHit(`ticket:${t.payload.n}`, t.payload.u, 604800))) throw VERIFY_FAILED()
  }

  async function eligibleSchool(schoolId: string) {
    if (!isUuid(schoolId) || !(await backend.schoolIsActive(schoolId))) throw refuse(422, 'school_unavailable', 'This school is not accepting submissions.')
  }

  // ---------------------------------------------------------------------------------------------- actions
  async function session(req: Request, form: FormData, key: string) {
    const scope = text(form, 'scope', 40)
    if (!(scope in SCOPES)) throw refuse(400, 'invalid_input', 'Unsupported request.')
    await limit('SESSION_IP', `session:ip:${key}`)
    const token = text(form, 'token', 2048)
    if (!token) throw VERIFY_FAILED()
    // A token is accepted once, even if Cloudflare were to answer again.
    if (!(await backend.rateLimitHit(`turnstile:${await sha256Short(token)}`, 1, 604800))) throw VERIFY_FAILED()
    const v = await verifyTurnstile(token, {
      secret: config.turnstileSecret, expectedAction: scope, hostnames: config.turnstileHostnames,
      remoteIp: clientAddress(req, config.ipSource), fetch: deps.fetch,
    })
    if (!v.ok) {
      log({ event: 'turnstile_refused', reason: v.reason, scope })
      if (v.reason === 'unavailable') throw refuse(503, 'verification_failed', 'The security check is unavailable right now. Please try again in a minute.')
      throw VERIFY_FAILED()
    }
    const expires = Math.floor(now() / 1000) + (SCOPE_SECONDS[scope as Scope] ?? TICKET_SECONDS)
    const ticket = await signTicket(config.ticketSecret, { s: scope, k: key, x: expires, n: b64url(crypto.getRandomValues(new Uint8Array(16))), u: SCOPES[scope as Scope] })
    return { ticket, expiresAt: new Date(expires * 1000).toISOString(), uses: SCOPES[scope as Scope] }
  }

  async function student(form: FormData, key: string) {
    await ticketFor(form, 'student', key)
    const schoolId = text(form, 'schoolId', 64)
    const requestId = text(form, 'requestId', 64)
    if (!isUuid(requestId)) throw refuse(400, 'invalid_input', 'Unsupported request.')
    await limit('STUDENT_IP', `student:ip:${key}`)
    await limit('STUDENT_SCHOOL', `student:school:${schoolId.slice(0, 64)}`)
    await limit('STUDENT_GLOBAL', 'student:global')
    await eligibleSchool(schoolId)
    const photo = file(form, 'photo')
    if (!photo) throw refuse(400, 'invalid_input', 'Please add a photo.', { field: 'photo' })
    const img = await image(photo, STUDENT_PHOTO, 'photo')
    // The object name comes from the request id (a retry of the same attempt finds its own object), never from the client.
    const path = `submissions/${requestId}.${img.ext}`
    await backend.upload('student-photos', path, img.data, img.mime, '0')
    const f = (n: string, max = 500) => text(form, n, max)
    const { data, error } = await backend.rpc('submit_student', {
      p_school_id: schoolId, p_name: f('name'), p_father_name: f('fatherName'), p_mother_name: f('motherName'), p_dob: f('dob', 20),
      p_class_name: f('className'), p_section: f('section'), p_roll_no: f('rollNo'), p_admission_no: f('admissionNo'), p_address: f('address', 1000),
      p_mobile: f('mobile'), p_blood_group: f('bloodGroup') || null, p_house_name: f('houseName') || null, p_house_colour: f('houseColour') || null,
      p_bus_route: f('busRoute') || null, p_bus_stoppage: f('busStoppage') || null, p_photo_path: path,
    })
    if (error) throw fromDatabase(error, 'photo')
    const r = (data as { reference_no: string; submitted_at: string; school_name: string }[] | null)?.[0]
    if (!r) throw refuse(500, 'unknown', 'The submission could not be confirmed. Please try again.')
    // The photo's original file name, for the administrator (migration 20261023090001). Best effort: the submission has
    // already succeeded, so a failure here (e.g. the migration not applied yet) is logged, never shown as an error.
    const named = await backend.rpc('gateway_record_student_photo_name', { p_photo_path: path, p_original_name: safeName(photo.name, `photo.${img.ext}`) }).catch(() => null)
    if (!named || named.error) log({ event: 'photo_name_not_recorded', action: 'student' })
    return { referenceNo: r.reference_no, submittedAt: r.submitted_at, schoolName: r.school_name }
  }

  async function feedback(form: FormData, key: string) {
    await ticketFor(form, 'feedback', key)
    const requestId = text(form, 'requestId', 64)
    if (!isUuid(requestId)) throw refuse(400, 'invalid_input', 'Unsupported request.')
    await limit('FEEDBACK_IP', `feedback:ip:${key}`)
    await limit('FEEDBACK_GLOBAL', 'feedback:global')
    const rating = Number(text(form, 'rating', 2))
    // Only an uploaded photo is accepted. An image link is not a field of this action at all (audit finding SR-04).
    const photo = file(form, 'photo')
    let path: string | null = null
    let name: string | null = null
    if (photo) {
      const img = await image(photo, CONTENT_IMAGE, 'image')
      path = `feedback/${requestId}/${requestId}.${img.ext}`
      name = safeName(photo.name, `photo.${img.ext}`)
      await backend.upload('content-images', path, img.data, img.mime, '0')
    }
    const { data, error } = await backend.rpc('submit_feedback', {
      p_name: text(form, 'name', 200), p_organization: text(form, 'organization', 200) || null, p_rating: Number.isInteger(rating) ? rating : null,
      p_message: text(form, 'message', 2000), p_request_id: requestId, p_image_path: path, p_image_name: name,
    })
    if (error) throw fromDatabase(error, 'image')
    const r = (data as { id: string }[] | null)?.[0]
    if (!r) throw refuse(500, 'unknown', 'Your feedback could not be confirmed. Please try again.')
    return { id: r.id, status: 'pending' }
  }

  async function schoolFile(form: FormData, key: string) {
    await ticketFor(form, 'school-file', key)
    const schoolId = text(form, 'schoolId', 64)
    const requestId = text(form, 'requestId', 64)
    if (!isUuid(requestId)) throw refuse(400, 'invalid_input', 'Unsupported request.')
    await limit('SCHOOL_FILE_IP', `school-file:ip:${key}`)
    await limit('SCHOOL_FILE_SCHOOL', `school-file:school:${schoolId.slice(0, 64)}`)
    await limit('SCHOOL_FILE_GLOBAL', 'school-file:global')
    await eligibleSchool(schoolId)
    const upload = file(form, 'file')
    if (!upload) throw refuse(400, 'invalid_input', 'Please select a file.', { field: 'file' })
    const bytes = new Uint8Array(await upload.arrayBuffer())
    const check = checkSpreadsheet(upload.name, bytes)
    if (!check.ok) throw refuse(400, 'invalid_input', check.message, { field: 'file' })
    const path = `incoming/${requestId}.${check.ext}`
    await backend.upload('school-uploads', path, bytes, SPREADSHEET_MIME[check.ext], '0')
    const { data, error } = await backend.rpc('submit_school_file', {
      p_school_id: schoolId, p_contact_person: text(form, 'contactPerson', 200), p_contact_details: text(form, 'contactDetails', 200),
      p_category: text(form, 'category', 40), p_description: text(form, 'description', 2000), p_storage_path: path,
      p_original_name: withExtension(safeName(upload.name, `file.${check.ext}`), check.ext, ['xlsx', 'xls', 'csv']), p_instructions: text(form, 'instructions', 2000) || null,
    })
    if (error) throw fromDatabase(error, 'file')
    const r = (data as { reference_no: string; original_name: string; file_type: string; size_bytes: number; uploaded_at: string; school_name: string }[] | null)?.[0]
    if (!r) throw refuse(500, 'unknown', 'The submission could not be confirmed. Please try again.')
    return { referenceNo: r.reference_no, originalName: r.original_name, type: r.file_type, sizeBytes: Number(r.size_bytes), uploadedAt: r.uploaded_at, schoolName: r.school_name }
  }

  async function schoolImage(form: FormData, key: string) {
    await ticketFor(form, 'school-image', key)
    const schoolId = text(form, 'schoolId', 64)
    await limit('SCHOOL_IMAGE_IP', `school-image:ip:${key}`)
    await limit('SCHOOL_IMAGE_SCHOOL', `school-image:school:${schoolId.slice(0, 64)}`)
    await limit('SCHOOL_IMAGE_GLOBAL', 'school-image:global')
    await eligibleSchool(schoolId)
    const upload = file(form, 'file')
    if (!upload) throw refuse(400, 'invalid_input', 'Please choose an image.', { field: 'file' })
    const img = await image(upload, CONTENT_IMAGE, 'file')
    // The checksum is computed here; the duplicate rule uses it (the browser's own checksum is never trusted).
    const present = await backend.rpc('school_image_already_present', { p_school_id: schoolId, p_sha256: img.sha256 })
    if (present.error) throw fromDatabase(present.error, 'file')
    if (present.data === true) return { status: 'already_present' }
    const path = `submissions/${schoolId}/${img.sha256}.${img.ext}`
    await backend.upload('school-images', path, img.data, img.mime, '3600')
    const { data, error } = await backend.rpc('submit_school_image', {
      p_school_id: schoolId, p_contact_person: text(form, 'contactPerson', 200), p_contact_details: text(form, 'contactDetails', 200),
      p_storage_path: path, p_original_name: safeName(upload.name, `image.${img.ext}`),
      p_sha256: img.sha256, p_note: text(form, 'note', 1000) || null,
    })
    if (error) throw fromDatabase(error, 'file')
    const status = (data as { status: string }[] | null)?.[0]?.status
    if (status !== 'submitted' && status !== 'already_present') throw refuse(500, 'unknown', 'The image could not be confirmed. Please try again.')
    return { status }
  }

  /**
   * One student photo from a school's ZIP (the browser reads the ZIP, names each photo after the student's admission
   * number, compresses it and sends it here). The photo is matched to the student in THIS school, validated and stored
   * under a path the gateway chooses; it is registered in the school's pending batch. Nothing changes on the student's
   * record until the administrator approves the batch. Answers 'not_matched' / 'ambiguous' (nothing stored) when no
   * single student of the school has that admission number.
   */
  async function studentPhoto(form: FormData, key: string) {
    await ticketFor(form, 'student-photos', key)
    const schoolId = text(form, 'schoolId', 64)
    const batchId = text(form, 'batchId', 64)
    if (!isUuid(batchId)) throw refuse(400, 'invalid_input', 'Unsupported request.')
    await limit('STUDENT_PHOTO_IP', `student-photo:ip:${key}`)
    await limit('STUDENT_PHOTO_SCHOOL', `student-photo:school:${schoolId.slice(0, 64)}`)
    await limit('STUDENT_PHOTO_GLOBAL', 'student-photo:global')
    await eligibleSchool(schoolId)
    const admissionNo = text(form, 'admissionNo', 40).trim()
    if (!ADMISSION_NO.test(admissionNo)) throw refuse(400, 'invalid_input', 'The file name must be the student\'s admission number.', { field: 'file' })
    // Matched BEFORE the photo is decoded: a photo for an unknown student costs no image processing and is never stored.
    const match = await backend.rpc('gateway_match_student', { p_school_id: schoolId, p_admission_no: admissionNo })
    if (match.error) throw fromDatabase(match.error, 'file')
    const m = (match.data as { status: string; student_id: string | null }[] | null)?.[0]
    if (m?.status === 'not_matched' || m?.status === 'ambiguous') return { status: m.status }
    if (m?.status !== 'matched' || !isUuid(m.student_id)) throw refuse(500, 'unknown', 'The photo could not be checked. Please try again.')
    const photo = file(form, 'file')
    if (!photo) throw refuse(400, 'invalid_input', 'Please choose a photo.', { field: 'file' })
    const img = await image(photo, STUDENT_PHOTO, 'file')
    // One object per student per batch: a retry finds its own object, a second photo for the same student is refused.
    const path = `batches/${batchId}/${m.student_id}.${img.ext}`
    const stored = await backend.upload('student-photos', path, img.data, img.mime, '0')
    const { data, error } = await backend.rpc('gateway_submit_student_photo', {
      p_batch_id: batchId, p_school_id: schoolId, p_contact_person: text(form, 'contactPerson', 200), p_contact_details: text(form, 'contactDetails', 200),
      p_note: text(form, 'note', 1000) || null, p_student_id: m.student_id, p_storage_path: path,
      p_original_name: withExtension(safeName(photo.name, `${admissionNo.replace(/\//g, '_')}.${img.ext}`), img.ext, ['jpg', 'jpeg', 'png']),
    })
    if (error) {
      if (stored === 'stored') await backend.remove('student-photos', path).catch(() => undefined) // created by this request, not registered
      throw fromDatabase(error, 'file')
    }
    const r = (data as { status: string; registered_path: string }[] | null)?.[0]
    if (r?.status !== 'submitted' && r?.status !== 'already_in_batch') throw refuse(500, 'unknown', 'The photo could not be confirmed. Please try again.')
    // The batch already holds a photo for this student under another name (e.g. .png then .jpg): ours is not used.
    if (stored === 'stored' && r.registered_path !== path) await backend.remove('student-photos', path).catch(() => undefined)
    return { status: r.status }
  }

  async function adminSession(req: Request): Promise<string> {
    const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
    const uid = jwt ? await backend.adminUserId(jwt) : null
    if (!uid) throw refuse(403, 'permission_denied', 'You do not have permission to do that, or your session has expired. Please sign in again.')
    await limit('ADMIN_IMAGE_USER', `admin:user:${uid}`)
    return jwt
  }

  /**
   * The administrator's decisions on a student-photo batch. The database function runs with the administrator's own token
   * (it checks is_admin() and returns only objects nothing references any more); the gateway then deletes those objects
   * with the service role. The browser never deletes storage objects itself.
   */
  async function adminPhotoBatch(req: Request, form: FormData) {
    const jwt = await adminSession(req)
    const op = text(form, 'op', 20)
    const id = text(form, 'id', 64)
    if (!isUuid(id)) throw refuse(400, 'invalid_input', 'Unsupported request.')
    const isPhoto = (p: unknown): p is string => typeof p === 'string' && /^(?:submissions\/[0-9a-f-]{36}|batches\/[0-9a-f-]{36}\/[0-9a-f-]{36})\.(?:jpg|png)$/.test(p)
    const removeAll = async (paths: string[]) => {
      for (const p of paths.filter(isPhoto)) await backend.remove('student-photos', p).catch(() => log({ event: 'photo_not_removed', action: 'admin-photo-batch' }))
    }
    const refused = (e: RpcError) =>
      e.message === 'no_change' ? refuse(409, 'no_change', 'This upload has already been reviewed.')
        : e.message === 'invalid_status' ? refuse(409, 'invalid_status', 'This upload has already been reviewed, so its photos can no longer be changed.')
          : fromDatabase(e)
    if (op === 'remove') {
      const res = await backend.userRpc(jwt, 'admin_remove_student_photo_upload', { p_upload_id: id })
      if (res.error) throw refused(res.error)
      await removeAll([res.data as string])
      return { ok: true }
    }
    const decision = text(form, 'decision', 20)
    if (op !== 'review' || (decision !== 'approved' && decision !== 'rejected')) throw refuse(400, 'invalid_input', 'Unsupported request.')
    const res = await backend.userRpc(jwt, 'admin_review_student_photo_batch', { p_batch_id: id, p_decision: decision })
    if (res.error) throw refused(res.error)
    const r = (res.data as { applied: number; skipped: number; removable_paths: string[] | null }[] | null)?.[0]
    if (!r) throw refuse(500, 'unknown', 'The review could not be confirmed. Please refresh the page.')
    await removeAll(r.removable_paths ?? [])
    return { applied: Number(r.applied), skipped: Number(r.skipped) }
  }

  async function adminImage(req: Request, form: FormData) {
    const jwt = await adminSession(req)
    const target = text(form, 'target', 20)
    const id = text(form, 'id', 64)
    if (!isUuid(id) || (target !== 'service' && target !== 'school')) throw refuse(400, 'invalid_input', 'Unsupported request.')
    const upload = file(form, 'file')
    if (!upload) throw refuse(400, 'invalid_input', 'Please choose an image.', { field: 'file' })
    const img = await image(upload, CONTENT_IMAGE, 'file')
    const name = safeName(upload.name, `image.${img.ext}`)
    const bucket = target === 'service' ? 'content-images' : 'school-images'
    const path = `${target === 'service' ? 'services' : 'schools'}/${id}/${crypto.randomUUID()}.${img.ext}`
    await backend.upload(bucket, path, img.data, img.mime, target === 'service' ? '0' : '3600')
    const res = target === 'service'
      ? await backend.userRpc(jwt, 'admin_set_service_image', { p_service_id: id, p_storage_path: path, p_original_name: name })
      : await backend.userRpc(jwt, 'admin_register_school_image', { p_school_id: id, p_storage_path: path, p_original_name: name, p_sha256: img.sha256, p_alt_text: text(form, 'altText', 400).trim() || null })
    if (res.error) {
      await backend.remove(bucket, path).catch(() => undefined) // not referenced by anything: created by this request
      throw fromDatabase(res.error, 'file')
    }
    if (target === 'service') {
      // The replaced image is removed with the administrator's own token: the delete policy refuses anything still used.
      const previous = (res.data as { previous_path: string | null }[] | null)?.[0]?.previous_path
      if (previous) await backend.userRemove(jwt, bucket, previous).catch(() => undefined)
      return { ok: true }
    }
    const imageId = (res.data as { image_id: string }[] | null)?.[0]?.image_id
    if (!imageId) throw refuse(500, 'unknown', 'The image could not be confirmed. Please refresh the list.')
    return { imageId }
  }

  // ---------------------------------------------------------------------------------------------- entry point
  return async function handle(req: Request): Promise<Response> {
    const origin = req.headers.get('origin')
    // Browsers always send Origin on these cross-origin requests; a request from another site is refused outright.
    if (origin && !config.allowedOrigins.includes(origin)) return json(null, 403, { error: 'permission_denied', message: 'Not allowed.' })
    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: headers(origin, {
          'access-control-allow-methods': 'POST, OPTIONS',
          'access-control-allow-headers': 'authorization, apikey, x-client-info, content-type',
          'access-control-max-age': '600',
        }),
      })
    }
    if (req.method !== 'POST') return json(origin, 405, { error: 'invalid_input', message: 'Unsupported request.' })
    let action = 'unknown'
    try {
      const form = await readBody(req)
      action = text(form, 'action', 40)
      if (action === 'ip-diagnostics' && config.ipDiagnostics) {
        // Staging only (GATEWAY_IP_DIAGNOSTICS=enabled): which address headers arrived, and what the gateway would use.
        // Shown to the caller only; nothing is stored or logged.
        return json(origin, 200, {
          headers: addressDiagnostics(req),
          configuredSource: config.ipSource,
          resolvedAddress: clientAddress(req, config.ipSource),
          serverKeySource: config.keySource,
        })
      }
      // Without a verified address source, nothing is accepted (only possible while diagnostics are enabled).
      if (!config.ipSource) throw refuse(503, 'not_configured', 'Submissions are temporarily unavailable. Please try again later.')
      if (clientAddress(req, config.ipSource) === 'unknown') log({ event: 'client_address_unavailable', action })
      const key = await clientKey(config.rateLimitSalt, req, config.ipSource)
      let result: unknown
      if (action === 'session') result = await session(req, form, key)
      else if (action === 'student') result = await student(form, key)
      else if (action === 'feedback') result = await feedback(form, key)
      else if (action === 'school-file') result = await schoolFile(form, key)
      else if (action === 'school-image') result = await schoolImage(form, key)
      else if (action === 'student-photo') result = await studentPhoto(form, key)
      else if (action === 'admin-image') result = await adminImage(req, form)
      else if (action === 'admin-photo-batch') result = await adminPhotoBatch(req, form)
      else throw refuse(400, 'invalid_input', 'Unsupported request.')
      return json(origin, 200, result)
    } catch (e) {
      if (e instanceof Refusal) {
        const retry = typeof e.extra.retryAfter === 'number' ? { 'retry-after': String(e.extra.retryAfter) } : undefined
        if (e.status >= 500 || e.status === 429) log({ event: 'refused', action, code: e.code, status: e.status })
        return json(origin, e.status, { error: e.code, message: e.message, ...(e.extra.field ? { field: e.extra.field } : {}) }, retry)
      }
      // Unexpected: log the kind only (no request data, no error text that could echo submitted values).
      log({ event: 'error', action, kind: e instanceof Error ? e.name : typeof e })
      return json(origin, 500, { error: 'unknown', message: 'Something went wrong. Please try again.' })
    }
  }
}
