import { nextFreeSlug } from '@/lib/slug'
import type { SchoolImage, SchoolImageStatus, SchoolInput } from '@/types'
import { normalizeContact } from '@/validations/fileSubmission'
import { inspectImage, schoolImageSubmissionSchema } from '@/validations/schoolImage'
import { parseInput } from '../validate'
import { RepositoryError } from '../errors'
import { SCHOOL_IMAGE_EXPORT_LIMIT, type SchoolRepository } from '../types'
import { SCHOOL_COLUMNS, toSchool, type SchoolRow } from './rows'
import { callGateway, requireTicket } from './gateway'
import { guarded, ilikeAny, isUuid, localDayBounds, requireClient, requireId, searchTerm, toRepositoryError, unwrap, type Client } from './shared'

const clean = (input: SchoolInput) => ({
  name: input.name.trim(),
  slug: input.slug.trim().toLowerCase(),
  code: input.code.trim().toUpperCase(),
  contact_person: input.contactPerson.trim(),
  phone: input.phone.trim(),
  email: input.email?.trim() || null,
  address: input.address?.trim() || null,
})

/**
 * A unique violation on schools is either the code or the slug. Which one is decided by asking the database (the error
 * text is never parsed or shown), and for a slug the next free one is suggested, as the mock does.
 */
async function duplicateError(c: Client, data: ReturnType<typeof clean>, exceptId?: string, error?: unknown): Promise<RepositoryError> {
  if ((error as { message?: string } | null)?.message === 'slug_reserved') {
    return new RepositoryError('duplicate_slug', `The link name "${data.slug}" was used by another school before. Links to it may already be shared with parents, so it cannot be reused.`)
  }
  const others = unwrap(await guarded(() => Promise.resolve(c.from('schools').select('id, slug, code')))) as { id: string; slug: string; code: string }[]
  const rest = others.filter((s) => s.id !== exceptId)
  if (rest.some((s) => s.code.toLowerCase() === data.code.toLowerCase())) {
    return new RepositoryError('duplicate_code', `School code ${data.code} is already used by another school.`)
  }
  return new RepositoryError('duplicate_slug', `The link name "${data.slug}" is already used by another school.`, nextFreeSlug(data.slug, rest.map((s) => s.slug)))
}

const IMAGE_BUCKET = 'school-images'
/** Preview links for the school-image grid: long enough to look at the page, short enough not to be worth keeping. */
export const IMAGE_URL_SECONDS = 300
/** storage_path is read only to create preview links; it is never returned to the UI. */
const IMAGE_COLUMNS =
  'id, school_id, storage_path, original_name, mime_type, size_bytes, alt_text, is_primary, display_order, created_at, ' +
  'review_status, source, submitted_contact_person, submitted_contact_details, submission_note, reviewed_at'
interface ImageRow {
  id: string
  school_id: string
  storage_path: string
  original_name: string
  mime_type: SchoolImage['mimeType']
  size_bytes: number
  alt_text: string | null
  is_primary: boolean
  display_order: number
  created_at: string
  review_status: SchoolImageStatus
  source: 'admin' | 'public'
  submitted_contact_person: string | null
  submitted_contact_details: string | null
  submission_note: string | null
  reviewed_at: string | null
}
const toImage = (r: ImageRow, url: string): SchoolImage => ({
  id: r.id,
  schoolId: r.school_id,
  originalName: r.original_name,
  mimeType: r.mime_type,
  sizeBytes: Number(r.size_bytes),
  altText: r.alt_text ?? undefined,
  isPrimary: r.is_primary,
  displayOrder: r.display_order,
  createdAt: r.created_at,
  url,
  reviewStatus: r.review_status,
  source: r.source,
  submission: r.submitted_contact_person && r.submitted_contact_details
    ? { contactPerson: r.submitted_contact_person, contactDetails: r.submitted_contact_details, note: r.submission_note ?? undefined }
    : undefined,
  reviewedAt: r.reviewed_at ?? undefined,
})

const IMAGE_ERRORS = {
  byMessage: { duplicate_image: 'duplicate_image', invalid_image: 'invalid_input', image_not_uploaded: 'unknown', not_approved: 'invalid_status', primary_image: 'invalid_status' },
  unique: 'duplicate_image',
} as const

async function checkedImage(file: File) {
  const check = await inspectImage(file)
  if (!check.ok) throw new RepositoryError('invalid_input', check.message, undefined, { file: check.message })
  return check
}

export function createSupabaseSchoolRepository(client: Client | null): SchoolRepository {
  return {
    async list({ search = '', status = 'all' } = {}) {
      const c = requireClient(client)
      let q = c.from('schools').select(SCHOOL_COLUMNS).order('name')
      if (status === 'active') q = q.eq('is_active', true)
      if (status === 'inactive') q = q.eq('is_active', false)
      const term = searchTerm(search)
      if (term) q = q.or(ilikeAny(['name', 'code'], term))
      const rows = unwrap(await guarded(() => Promise.resolve(q))) as SchoolRow[]
      return rows.map(toSchool)
    },

    async listActive() {
      const c = requireClient(client)
      const rows = unwrap(await guarded(() => Promise.resolve(c.rpc('list_active_schools')))) as { id: string; name: string }[]
      return rows.map((r) => ({ id: r.id, name: r.name }))
    },

    async getDetail(id) {
      const c = requireClient(client)
      const schoolId = requireId(id, 'school')
      const row = unwrap(await guarded(() => Promise.resolve(c.from('schools').select(SCHOOL_COLUMNS).eq('id', schoolId).maybeSingle()))) as SchoolRow | null
      if (!row) throw new RepositoryError('not_found', 'School not found.')
      const count = async (table: 'students' | 'orders' | 'uploaded_files') => {
        let q = c.from(table).select('id', { count: 'exact', head: true }).eq('school_id', schoolId)
        if (table === 'students') q = q.is('archived_at', null)
        const res = await guarded(() => Promise.resolve(q))
        if (res.error) throw toRepositoryError(res.error)
        return res.count ?? 0
      }
      const [studentCount, orderCount, fileCount] = await Promise.all([count('students'), count('orders'), count('uploaded_files')])
      return { school: toSchool(row), studentCount, orderCount, fileCount }
    },

    async resolveBySlug(slug) {
      const c = requireClient(client)
      const rows = unwrap(await guarded(() => Promise.resolve(c.rpc('resolve_school', { p_slug: slug })))) as
        { status: string; school_id: string | null; name: string | null; slug: string | null }[]
      const r = rows[0]
      if (r?.status === 'active' && r.school_id && r.name && r.slug) return { status: 'active', school: { id: r.school_id, name: r.name, slug: r.slug } }
      if (r?.status === 'inactive') return { status: 'inactive' }
      return { status: 'not_found' }
    },

    async create(input) {
      const c = requireClient(client)
      const data = clean(input)
      const res = await guarded(() => Promise.resolve(c.from('schools').insert(data).select(SCHOOL_COLUMNS).single()))
      if ((res.error as { code?: string } | null)?.code === '23505') throw await duplicateError(c, data, undefined, res.error)
      return toSchool(unwrap(res) as SchoolRow)
    },

    async update(id, input) {
      const c = requireClient(client)
      const schoolId = requireId(id, 'school')
      const data = clean(input)
      const res = await guarded(() => Promise.resolve(c.from('schools').update(data).eq('id', schoolId).select(SCHOOL_COLUMNS).maybeSingle()))
      if ((res.error as { code?: string } | null)?.code === '23505') throw await duplicateError(c, data, schoolId, res.error)
      const row = unwrap(res) as SchoolRow | null
      if (!row) throw new RepositoryError('not_found', 'School not found.')
      return toSchool(row)
    },

    async listImages(schoolId) {
      const c = requireClient(client)
      const id = requireId(schoolId, 'school')
      const rows = unwrap(
        await guarded(() =>
          Promise.resolve(
            c.from('school_images').select(IMAGE_COLUMNS).eq('school_id', id).order('is_primary', { ascending: false }).order('display_order').order('created_at'),
          ),
        ),
      ) as ImageRow[]
      if (rows.length === 0) return []
      // Short-lived preview links for the administrator (the bucket is private). Not stored anywhere else.
      const signed = await guarded(() => c.storage.from(IMAGE_BUCKET).createSignedUrls(rows.map((r) => r.storage_path), IMAGE_URL_SECONDS))
      if (signed.error) throw toRepositoryError(signed.error)
      const urls = new Map((signed.data ?? []).map((d) => [d.path, d.signedUrl]))
      return rows.map((r) => toImage(r, urls.get(r.storage_path) ?? ''))
    },

    async uploadImage(schoolId, file, { altText } = {}) {
      const c = requireClient(client)
      const id = requireId(schoolId, 'school')
      const check = await checkedImage(file)
      // The gateway validates and fully decodes the image on the server, stores it under a name it chooses, and registers it
      // with the administrator's own session (the database re-checks the administrator, the school, the stored type and
      // size, and the duplicate rule; the checksum is computed on the server). Removed again if registration fails.
      let r: { imageId?: string }
      try {
        r = await callGateway<{ imageId?: string }>(client, {
          action: 'admin-image', target: 'school', id, altText: altText?.trim() || '', file: new File([check.data], file.name, { type: check.type.mime }),
        })
      } catch (e) {
        throw e instanceof RepositoryError && e.fieldErrors ? new RepositoryError(e.code, e.message, undefined, { file: e.message }) : e
      }
      if (!r?.imageId) throw new RepositoryError('unknown', 'The image could not be confirmed. Please refresh the list.')
      const imageId = r.imageId
      const row = unwrap(await guarded(() => Promise.resolve(c.from('school_images').select(IMAGE_COLUMNS).eq('id', imageId).maybeSingle()))) as ImageRow | null
      if (!row) throw new RepositoryError('unknown', 'The image could not be confirmed. Please refresh the list.')
      const signed = await guarded(() => c.storage.from(IMAGE_BUCKET).createSignedUrl(row.storage_path, IMAGE_URL_SECONDS))
      return toImage(row, signed.data?.signedUrl ?? '')
    },

    async submitImage(input, file) {
      const v = parseInput(schoolImageSubmissionSchema, { ...input, note: input.note ?? '' }, 'Please check the form.')
      const ticket = requireTicket(input.ticket)
      const check = await checkedImage(file)
      // Through the gateway: ticket (one per batch), rate limits, school check, server-side validation and re-encoding.
      // The SERVER computes the checksum, skips an image the school already has, and stores the rest as pending review.
      const r = await callGateway<{ status?: string }>(client, {
        action: 'school-image', ticket, schoolId: v.schoolId, contactPerson: v.contactPerson, contactDetails: normalizeContact(v.contactDetails) ?? '',
        note: v.note || '', file: new File([check.data], file.name, { type: check.type.mime }),
      })
      if (r?.status !== 'submitted' && r?.status !== 'already_present') throw new RepositoryError('unknown', 'The image could not be confirmed. Please try again.')
      return r.status
    },

    async setPrimaryImage(imageId) {
      const c = requireClient(client)
      unwrap(await guarded(() => Promise.resolve(c.rpc('admin_set_primary_school_image', { p_image_id: requireId(imageId, 'image') }))), IMAGE_ERRORS)
    },

    async reviewImage(imageId, decision) {
      const c = requireClient(client)
      if (!['pending', 'approved', 'rejected'].includes(decision)) throw new RepositoryError('invalid_status', 'That is not a supported decision.')
      unwrap(await guarded(() => Promise.resolve(c.rpc('admin_review_school_image', { p_image_id: requireId(imageId, 'image'), p_decision: decision }))), IMAGE_ERRORS)
    },

    async listImagesForExport({ schoolId, from, to } = {}) {
      const dates = localDayBounds(from, to)
      const c = requireClient(client)
      if (schoolId === 'none') return [] // images always belong to a school
      let q = c.from('school_images').select('id, original_name, created_at, school:schools(name)')
      if (schoolId) q = q.eq('school_id', requireId(schoolId, 'school'))
      if (dates.gte) q = q.gte('created_at', dates.gte)
      if (dates.lt) q = q.lt('created_at', dates.lt)
      const rows = unwrap(await guarded(() => Promise.resolve(q.order('created_at', { ascending: false }).order('id').limit(SCHOOL_IMAGE_EXPORT_LIMIT + 1)))) as
        { id: string; original_name: string; school: { name: string } | null }[]
      return rows.map((r) => ({ id: r.id, originalName: r.original_name, schoolName: r.school?.name ?? 'Unknown school' }))
    },

    async downloadImage(imageId, signal) {
      const c = requireClient(client)
      const id = requireId(imageId, 'image')
      const row = unwrap(await guarded(() => Promise.resolve(c.from('school_images').select('storage_path').eq('id', id).maybeSingle()))) as { storage_path: string } | null
      if (!row) return null
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
      const res = await guarded(() => c.storage.from(IMAGE_BUCKET).download(row.storage_path))
      if (res.error) {
        const e = res.error as { statusCode?: string | number; message?: string }
        if (String(e.statusCode) === '404' || /not.?found/i.test(String(e.message ?? ''))) return null
        throw toRepositoryError(res.error)
      }
      return res.data ?? null
    },

    async pendingImageCounts() {
      const c = requireClient(client)
      const rows = unwrap(
        await guarded(() => Promise.resolve(c.from('school_images').select('school_id, school:schools(name)').eq('review_status', 'pending').limit(2000))),
      ) as { school_id: string; school: { name: string } | null }[]
      const by = new Map<string, { schoolId: string; schoolName: string; count: number }>()
      for (const r of rows) {
        const e = by.get(r.school_id) ?? { schoolId: r.school_id, schoolName: r.school?.name ?? 'Unknown school', count: 0 }
        e.count++
        by.set(r.school_id, e)
      }
      return [...by.values()].sort((a, b) => b.count - a.count || a.schoolName.localeCompare(b.schoolName))
    },

    async setActive(id, isActive) {
      const c = requireClient(client)
      if (!isUuid(id)) throw new RepositoryError('not_found', 'School not found.')
      const row = unwrap(await guarded(() => Promise.resolve(c.from('schools').update({ is_active: isActive }).eq('id', id).select(SCHOOL_COLUMNS).maybeSingle()))) as SchoolRow | null
      if (!row) throw new RepositoryError('not_found', 'School not found.')
      return toSchool(row)
    },
  }
}
