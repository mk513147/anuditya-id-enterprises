import { FILE_REVIEW_STATUSES, type FileReviewStatus, type UploadedFileType } from '@/types'
import { isAcceptedExtension } from '@/validations/upload'
import { RepositoryError } from '../errors'
import { checkSubmission } from '../fileSubmission'
import type { AdminFileDetail, FileRepository } from '../types'
import { FILE_COLUMNS, toAdminFile, type FileRow } from './rows'
import { fetchSummaryOrNull } from './summary'
import { attemptId, callGateway, endAttempt, requireTicket } from './gateway'
import { fetchPage, guarded, ilikeAny, localDayBounds, requireClient, requireId, searchTerm, toRepositoryError, unwrap, type Client } from './shared'

const BUCKET = 'school-uploads'
/** A download link is created on click and used straight away, so it only needs to live briefly. */
export const DOWNLOAD_URL_SECONDS = 60
const NOTES_MAX = 1000

const isReviewStatus = (v: unknown): v is FileReviewStatus => typeof v === 'string' && (FILE_REVIEW_STATUSES as readonly string[]).includes(v)

export function createSupabaseFileRepository(client: Client | null): FileRepository {
  async function readDetail(c: Client, id: string): Promise<AdminFileDetail> {
    const [fileRes, historyRes] = await Promise.all([
      guarded(() => Promise.resolve(c.from('uploaded_files').select(FILE_COLUMNS).eq('id', id).maybeSingle())),
      guarded(() => Promise.resolve(c.from('uploaded_file_reviews').select('review_status, review_notes, reviewed_at').eq('file_id', id).order('reviewed_at').order('id'))),
    ])
    const row = unwrap(fileRes) as FileRow | null
    if (!row) throw new RepositoryError('not_found', 'File not found.')
    const history = unwrap(historyRes) as { review_status: FileReviewStatus; review_notes: string | null; reviewed_at: string }[]
    return { ...toAdminFile(row), reviewHistory: history.map((h) => ({ status: h.review_status, notes: h.review_notes ?? undefined, at: h.reviewed_at })) }
  }

  return {
    async submit(input, { onProgress }) {
      // 1. Every field and the file (extension, size, first bytes) are checked here first, for quick feedback.
      const clean = await checkSubmission(input)
      const ticket = requireTicket(input.ticket)
      onProgress(5)
      // 2. The gateway checks the ticket, rate limits and the school, checks the file's content on the server, stores it
      //    in the PRIVATE bucket under a name it chooses, and registers it as 'pending'. The browser never writes to Storage.
      const requestId = attemptId(input.file, clean)
      try {
        const r = await callGateway<{ referenceNo?: string; originalName?: string; type?: UploadedFileType; sizeBytes?: number; uploadedAt?: string; schoolName?: string }>(client, {
          action: 'school-file', ticket, requestId, schoolId: clean.schoolId, contactPerson: clean.contactPerson, contactDetails: clean.contactDetails,
          category: clean.category, description: clean.description, instructions: clean.instructions ?? '', file: input.file,
        })
        if (!r?.referenceNo || !r.originalName || !r.type || !r.uploadedAt || !r.schoolName) throw new RepositoryError('unknown', 'The submission could not be confirmed. Please try again.')
        endAttempt(input.file)
        onProgress(100)
        return { referenceNo: r.referenceNo, originalName: r.originalName, type: r.type, sizeBytes: Number(r.sizeBytes), uploadedAt: r.uploadedAt, schoolName: r.schoolName }
      } catch (e) {
        endAttempt(input.file, e)
        throw e
      }
    },

    async list({ search, schoolId, type = 'all', reviewStatus = 'all', from, to, page, pageSize } = {}) {
      if (type !== 'all' && !isAcceptedExtension(type)) throw new RepositoryError('invalid_filter', 'That file type is not supported.')
      if (reviewStatus !== 'all' && !isReviewStatus(reviewStatus)) throw new RepositoryError('invalid_filter', 'That review status is not supported.')
      const dates = localDayBounds(from, to)
      const c = requireClient(client)
      const query = () => {
        let q = c.from('uploaded_files').select(FILE_COLUMNS, { count: 'exact' })
        if (type !== 'all') q = q.eq('file_type', type)
        if (reviewStatus !== 'all') q = q.eq('review_status', reviewStatus)
        if (schoolId === 'none') q = q.is('school_id', null)
        else if (schoolId) q = q.eq('school_id', schoolId)
        if (dates.gte) q = q.gte('uploaded_at', dates.gte)
        if (dates.lt) q = q.lt('uploaded_at', dates.lt)
        const term = searchTerm(search)
        if (term) q = q.or(ilikeAny(['original_name', 'reference_no', 'contact_person'], term))
        return q.order('uploaded_at', { ascending: false }).order('reference_no', { ascending: false })
      }
      const [result, summary] = await Promise.all([fetchPage<FileRow>((f, t) => query().range(f, t), page, pageSize), fetchSummaryOrNull(c)])
      return {
        ...result,
        items: result.items.map(toAdminFile),
        counts: summary && { total: summary.files.total, totalBytes: Number(summary.files.totalBytes), byType: summary.files.byType, byReview: summary.files.byReview },
      }
    },

    async getDetail(id) {
      const c = requireClient(client)
      return readDetail(c, requireId(id, 'file'))
    },

    async review(id, status, notes) {
      const c = requireClient(client)
      const fileId = requireId(id, 'file')
      if (!isReviewStatus(status)) throw new RepositoryError('invalid_status', 'That is not a supported review decision.')
      const cleanNotes = (notes ?? '').trim()
      if (cleanNotes.length > NOTES_MAX) {
        throw new RepositoryError('invalid_input', `Notes must be ${NOTES_MAX} characters or fewer.`, undefined, { notes: `Notes must be ${NOTES_MAX} characters or fewer.` })
      }
      unwrap(await guarded(() => Promise.resolve(c.rpc('admin_review_file', { p_file_id: fileId, p_status: status, p_notes: cleanNotes || null }))))
      return readDetail(c, fileId)
    },

    async downloadFile(id, signal) {
      const c = requireClient(client)
      const fileId = requireId(id, 'file')
      const row = unwrap(
        await guarded(() => Promise.resolve(c.from('uploaded_files').select('storage_state, storage_bucket, storage_path').eq('id', fileId).maybeSingle())),
      ) as { storage_state: string; storage_bucket: string | null; storage_path: string | null } | null
      if (!row) throw new RepositoryError('not_found', 'File not found.')
      if (row.storage_state !== 'stored' || row.storage_bucket !== BUCKET || !row.storage_path) return null
      const path = row.storage_path
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
      // Downloaded with the administrator's own session (the bucket's administrator read policy): no shareable link.
      const res = await guarded(() => c.storage.from(BUCKET).download(path))
      if (res.error) {
        const e = res.error as { statusCode?: string | number; message?: string }
        if (String(e.statusCode) === '404' || /not.?found/i.test(String(e.message ?? ''))) return null
        throw toRepositoryError(res.error)
      }
      return res.data ?? null
    },

    async getDownloadUrl(id) {
      const c = requireClient(client)
      const fileId = requireId(id, 'file')
      const row = unwrap(
        await guarded(() => Promise.resolve(c.from('uploaded_files').select('storage_state, storage_bucket, storage_path, original_name').eq('id', fileId).maybeSingle())),
      ) as { storage_state: string; storage_bucket: string | null; storage_path: string | null; original_name: string } | null
      if (!row) throw new RepositoryError('not_found', 'File not found.')
      if (row.storage_state !== 'stored' || row.storage_bucket !== BUCKET || !row.storage_path) {
        throw new RepositoryError('not_stored', 'Only the file details were recorded for this upload; there is no stored copy to download.')
      }
      const path = row.storage_path
      // `download` makes the link an attachment: the browser saves the file, it never opens it in the page.
      const signed = await guarded(() => c.storage.from(BUCKET).createSignedUrl(path, DOWNLOAD_URL_SECONDS, { download: row.original_name }))
      if (signed.error || !signed.data?.signedUrl) throw toRepositoryError(signed.error ?? {})
      return signed.data.signedUrl
    },
  }
}
