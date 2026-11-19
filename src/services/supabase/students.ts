import { forEachLimit } from '@/lib/concurrency'
import { STUDENT_APPROVAL_STATUSES, type StudentEditInput } from '@/types'
import { inspectPhoto } from '@/validations/student'
import { RepositoryError } from '../errors'
import { STUDENT_EXPORT_LIMIT, type StudentListParams, type StudentRepository } from '../types'
import { ORDER_COLUMNS, STUDENT_WITH_SCHOOL, toAdminStudent, toOrder, toStudent, type OrderRow, type StudentRow } from './rows'
import { fetchSummary, fetchSummaryOrNull } from './summary'
import { fetchPage, guarded, ilikeAny, isUuid, localDayBounds, requireClient, requireId, searchTerm, toRepositoryError, unwrap, type Client } from './shared'

const PHOTO_BUCKET = 'student-photos'
/** How long a photo link shown on the student page stays valid. Short: it is a picture of a minor. */
export const PHOTO_URL_SECONDS = 300

/** The photo's stored name is random (never the original file name, never anything identifying); its type comes from the bytes. */
async function photoObjectName(file: File): Promise<{ path: string; contentType: string; data: Blob }> {
  const check = await inspectPhoto(file)
  if (!check.ok) throw new RepositoryError('invalid_input', check.message, undefined, { photo: check.message })
  return { path: `submissions/${crypto.randomUUID()}.${check.ext}`, contentType: check.mime, data: check.data }
}

/**
 * Photos uploaded in this page session whose submission is not confirmed yet, keyed by the File the visitor chose. A retry
 * with the same photo reuses the object (no second upload), and the database answers a repeat of the same submission with
 * its original reference number instead of creating a duplicate (F-24). Memory only, never browser storage.
 */
const pendingPhotos = new WeakMap<File, { path: string; contentType: string; data: Blob }>()

const SUBMIT_ERRORS = { invalid_photo: 'invalid_input', photo_not_uploaded: 'invalid_input' } as const

/** Validates the filters (before any request is made) and returns the timestamp bounds for the date range. */
function checkFilters({ approval = 'all', submittedFrom, submittedTo }: StudentListParams) {
  if (approval !== 'all' && !(STUDENT_APPROVAL_STATUSES as readonly string[]).includes(approval)) throw new RepositoryError('invalid_filter', 'That review status is not supported.')
  return localDayBounds(submittedFrom, submittedTo)
}

function applyFilters(c: Client, params: StudentListParams, count: boolean) {
  const { search, schoolId, className, section, status = 'active', approval = 'all' } = params
  const dates = checkFilters(params)
  let q = c.from('students').select(STUDENT_WITH_SCHOOL, count ? { count: 'exact' } : undefined)
  if (status === 'active') q = q.is('archived_at', null)
  if (status === 'archived') q = q.not('archived_at', 'is', null)
  if (approval !== 'all') q = q.eq('approval_status', approval)
  if (schoolId) q = q.eq('school_id', schoolId)
  if (className) q = q.eq('class_name', className)
  if (section) q = q.eq('section', section.trim().toUpperCase())
  if (dates.gte) q = q.gte('submitted_at', dates.gte)
  if (dates.lt) q = q.lt('submitted_at', dates.lt)
  const term = searchTerm(search)
  if (term) q = q.or(ilikeAny(['name', 'reference_no', 'admission_no', 'roll_no'], term))
  return q.order('submitted_at', { ascending: false }).order('reference_no', { ascending: false })
}

const toColumns = (input: StudentEditInput) => ({
  name: input.name.trim(),
  father_name: input.fatherName.trim(),
  mother_name: input.motherName.trim(),
  dob: input.dob,
  class_name: input.className,
  section: input.section.trim().toUpperCase(),
  roll_no: input.rollNo.trim(),
  admission_no: input.admissionNo.trim(),
  address: input.address.trim(),
  mobile: input.mobile.trim(),
  blood_group: input.bloodGroup || null,
  house_name: input.houseName?.trim() || null,
  house_colour: input.houseColour?.trim() || null,
  bus_route: input.busRoute?.trim() || null,
  bus_stoppage: input.busStoppage?.trim() || null,
})

export function createSupabaseStudentRepository(client: Client | null): StudentRepository {
  async function readOne(c: Client, id: string) {
    const row = unwrap(await guarded(() => Promise.resolve(c.from('students').select(STUDENT_WITH_SCHOOL).eq('id', id).maybeSingle()))) as StudentRow | null
    if (!row) throw new RepositoryError('not_found', 'Student not found.')
    return row
  }

  return {
    async submit(input) {
      const c = requireClient(client)
      // 1. The photo goes into the PRIVATE bucket under a random name. Anonymous visitors may only insert there; they can
      //    never read, list, overwrite or delete objects. 2. The database function checks the object really exists, has
      //    the allowed type/size and is unused, re-checks the school, and stores the record as 'pending'.
      let photo = pendingPhotos.get(input.photo)
      if (!photo) {
        photo = await photoObjectName(input.photo)
        const { path, contentType, data } = photo
        // The cleaned copy (metadata removed) is uploaded, never the original file.
        const upload = await guarded(() => c.storage.from(PHOTO_BUCKET).upload(path, data, { contentType, upsert: false, cacheControl: '0' }))
        if (upload.error) throw toRepositoryError(upload.error)
        pendingPhotos.set(input.photo, photo)
      }
      const path = photo.path
      const res = await guarded(() =>
          Promise.resolve(
            c.rpc('submit_student', {
              p_school_id: input.schoolId,
              p_name: input.name,
              p_father_name: input.fatherName,
              p_mother_name: input.motherName,
              p_dob: input.dob,
              p_class_name: input.className,
              p_section: input.section,
              p_roll_no: input.rollNo,
              p_admission_no: input.admissionNo,
              p_address: input.address,
              p_mobile: input.mobile,
              p_blood_group: input.bloodGroup || null,
              p_house_name: input.houseName || null,
              p_house_colour: input.houseColour || null,
              p_bus_route: input.busRoute || null,
              p_bus_stoppage: input.busStoppage || null,
              p_photo_path: path,
            }),
          ),
        )
      // The database refused this photo for these details (e.g. they were edited after a stored first attempt): the next
      // try uploads a fresh object rather than presenting this one again.
      if ((res.error as { message?: string } | null)?.message === 'invalid_photo') pendingPhotos.delete(input.photo)
      const rows = unwrap(res, { byMessage: SUBMIT_ERRORS, unique: 'invalid_input' }) as { reference_no: string; submitted_at: string; school_name: string }[]
      const r = rows[0]
      if (!r) throw new RepositoryError('unknown', 'The submission could not be confirmed. Please try again.')
      pendingPhotos.delete(input.photo)
      return { referenceNo: r.reference_no, submittedAt: r.submitted_at, schoolName: r.school_name }
    },

    async list(params = {}) {
      const c = requireClient(client)
      checkFilters(params)
      const query = () => applyFilters(c, params, true)
      const [page, summary] = await Promise.all([
        fetchPage<StudentRow>((from, to) => query().range(from, to), params.page, params.pageSize),
        fetchSummaryOrNull(c),
      ])
      return {
        ...page,
        items: page.items.map(toAdminStudent),
        counts: summary && {
          active: summary.students.notArchived,
          archived: summary.students.archived,
          pending: summary.students.pending,
          approved: summary.students.approved,
          rejected: summary.students.rejected,
        },
      }
    },

    async getDetail(id) {
      const c = requireClient(client)
      const studentId = requireId(id, 'student')
      const row = unwrap(
        await guarded(() => Promise.resolve(c.from('students').select(`${STUDENT_WITH_SCHOOL}, photo_path`).eq('id', studentId).maybeSingle())),
      ) as (StudentRow & { photo_path: string | null }) | null
      if (!row) throw new RepositoryError('not_found', 'Student not found.')
      const orders = unwrap(
        await guarded(() => Promise.resolve(c.from('orders').select(ORDER_COLUMNS).eq('school_id', row.school_id).order('order_date', { ascending: false }).limit(50))),
      ) as OrderRow[]
      const student = toAdminStudent(row)
      const photoPath = row.photo_path
      if (photoPath) {
        // A short-lived link, created on demand for the administrator only (the bucket stays private).
        const signed = await guarded(() => c.storage.from(PHOTO_BUCKET).createSignedUrl(photoPath, PHOTO_URL_SECONDS))
        if (!signed.error && signed.data?.signedUrl) student.photoUrl = signed.data.signedUrl
      }
      return { student, schoolOrders: orders.map(toOrder) }
    },

    async update(id, input) {
      const c = requireClient(client)
      const studentId = requireId(id, 'student')
      const res = await guarded(() => Promise.resolve(c.from('students').update(toColumns(input)).eq('id', studentId).select(STUDENT_WITH_SCHOOL).maybeSingle()))
      const row = unwrap(res, { unique: 'duplicate_admission_no' }) as StudentRow | null
      if (!row) throw new RepositoryError('not_found', 'Student not found.')
      return toStudent(row)
    },

    async setArchived(id, archived) {
      const c = requireClient(client)
      const studentId = requireId(id, 'student')
      const res = await guarded(() =>
        Promise.resolve(c.from('students').update({ archived_at: archived ? new Date().toISOString() : null }).eq('id', studentId).select(STUDENT_WITH_SCHOOL).maybeSingle()),
      )
      const row = unwrap(res, { unique: 'duplicate_admission_no' }) as StudentRow | null
      if (!row) throw new RepositoryError('not_found', 'Student not found.')
      return toStudent(row)
    },

    async getFilterOptions() {
      return { sections: (await fetchSummary(client)).studentSections }
    },

    async review(id, decision) {
      const c = requireClient(client)
      const studentId = requireId(id, 'student')
      if (!(STUDENT_APPROVAL_STATUSES as readonly string[]).includes(decision)) throw new RepositoryError('invalid_status', 'That is not a supported review decision.')
      unwrap(await guarded(() => Promise.resolve(c.rpc('admin_review_student', { p_student_id: studentId, p_decision: decision }))))
      return toStudent(await readOne(c, studentId))
    },

    async exportRows(params = {}) {
      const c = requireClient(client)
      checkFilters(params)
      const batch = 1000
      const want = STUDENT_EXPORT_LIMIT + 1 // one row past the cap tells us it was hit
      const byId = new Map<string, StudentRow>()
      let total: number | null = null
      // Never stop on a short page: the server may cap pages below `batch` (PostgREST max_rows), and a short page then does
      // NOT mean the end. Stop only at the exact count, an empty page, or the cap. Rows are de-duplicated by id because new
      // submissions can shift offsets while paging.
      for (let from = 0; byId.size < want; ) {
        const first = from === 0
        const res = await guarded(() => Promise.resolve(applyFilters(c, params, first).range(from, from + batch - 1)))
        if ((res.error as { code?: string } | null)?.code === 'PGRST103') break // offset past the end
        const data = unwrap(res) as StudentRow[]
        if (first) total = res.count ?? null
        if (data.length === 0) break
        for (const r of data) if (!byId.has(r.id)) byId.set(r.id, r)
        from += data.length
        if (total !== null && from >= Math.min(total, want)) break
      }
      const rows = [...byId.values()]
      return {
        rows: rows.slice(0, STUDENT_EXPORT_LIMIT).map(toAdminStudent),
        truncated: rows.length > STUDENT_EXPORT_LIMIT || (total !== null && total > STUDENT_EXPORT_LIMIT),
      }
    },

    async downloadPhotos(ids, { concurrency, signal, onPhoto }) {
      const c = requireClient(client)
      // 1. Which students have a photo, read in chunks (administrator only by RLS). Paths stay inside this function.
      const paths = new Map<string, string>()
      const valid = [...new Set(ids.filter(isUuid))]
      for (let i = 0; i < valid.length; i += 100) {
        const chunk = valid.slice(i, i + 100)
        const rows = unwrap(await guarded(() => Promise.resolve(c.from('students').select('id, photo_path').in('id', chunk)))) as { id: string; photo_path: string | null }[]
        for (const r of rows) if (r.photo_path) paths.set(r.id, r.photo_path)
      }
      // 2. Download each photo with the administrator's own session (the bucket's administrator read policy); no signed
      //    URL is created, so there is no link that could leak. Each result is tied to the id it was requested for.
      await forEachLimit(ids, concurrency, async (id) => {
        const path = paths.get(id)
        if (!path) return onPhoto(id, { status: 'missing' })
        try {
          const { data, error } = await c.storage.from(PHOTO_BUCKET).download(path)
          if (error || !data) {
            const notFound = /not.?found|404/i.test(`${(error as { statusCode?: string } | null)?.statusCode ?? ''} ${error?.message ?? ''}`)
            return onPhoto(id, { status: notFound ? 'missing' : 'failed' })
          }
          onPhoto(id, { status: 'ok', blob: data })
        } catch {
          onPhoto(id, { status: 'failed' })
        }
      }, signal)
    },
  }
}
