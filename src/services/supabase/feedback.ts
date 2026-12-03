import type { Feedback, FeedbackStatus } from '@/types'
import { RepositoryError } from '../errors'
import type { FeedbackRepository } from '../types'
import { FEEDBACK_COLUMNS, toFeedback, type FeedbackRow } from './rows'
import { fetchSummaryOrNull } from './summary'
import { checkedContentImage, downloadContentImage, signContentImages, toUploadedImage } from './contentImages'
import { attemptId, callGateway, endAttempt, requireTicket } from './gateway'
import { fetchPage, guarded, ilikeAny, isUuid, requireClient, requireId, searchTerm, unwrap, type Client } from './shared'

const STATUSES: FeedbackStatus[] = ['pending', 'approved', 'rejected']
const isStatus = (v: unknown): v is FeedbackStatus => typeof v === 'string' && (STATUSES as string[]).includes(v)

/** Rows → feedback with short-lived links for uploaded images (one signing request per list). */
async function withImages(c: Client, rows: FeedbackRow[]): Promise<Feedback[]> {
  const urls = await signContentImages(c, rows.map((r) => r.image_path))
  return rows.map((r) => {
    const f = toFeedback(r)
    const uploadedImage = toUploadedImage(r, urls)
    return uploadedImage ? { ...f, uploadedImage } : f
  })
}

export function createSupabaseFeedbackRepository(client: Client | null): FeedbackRepository {
  async function oneRow(c: Client, id: string) {
    const row = unwrap(await guarded(() => Promise.resolve(c.from('feedback').select(FEEDBACK_COLUMNS).eq('id', id).maybeSingle()))) as FeedbackRow | null
    if (!row) throw new RepositoryError('not_found', 'Feedback not found.')
    return row
  }
  const one = async (c: Client, id: string) => (await withImages(c, [await oneRow(c, id)]))[0]

  return {
    async listApproved() {
      const c = requireClient(client)
      const rows = unwrap(await guarded(() => Promise.resolve(c.rpc('list_approved_feedback', { p_limit: 100 })))) as FeedbackRow[]
      // Only approved rows are returned, and the Storage read policy only lets the public read their images. An old
      // visitor image link is never part of the public result (the function no longer returns it; dropped here too).
      return (await withImages(c, rows)).map(({ legacyImageLink: _legacy, ...f }) => f)
    },

    async submit(input) {
      const name = input.name.trim()
      const message = input.message.trim()
      if (!name || !message || !Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
        throw new RepositoryError('invalid_input', 'Please check your name, rating and message.')
      }
      const ticket = requireTicket(input.ticket)
      // A quick check in the browser (type, size, decodes; metadata removed). The gateway validates, decodes and cleans the
      // photo again on the server, stores it privately and registers it; only an uploaded photo is accepted, never a link.
      const photo = input.image ? await checkedContentImage(input.image) : null
      const details = { name, organization: input.organization?.trim() || '', rating: input.rating, message }
      const key = input.image ?? input
      const requestId = input.requestId && isUuid(input.requestId) ? input.requestId : attemptId(key, details)
      try {
        const r = await callGateway<{ id?: string }>(client, {
          action: 'feedback', ticket, requestId, ...details, rating: String(input.rating),
          photo: photo && input.image ? new File([photo.data], input.image.name, { type: photo.type.mime }) : null,
        })
        if (!r?.id) throw new RepositoryError('unknown', 'Your feedback could not be confirmed. Please try again.')
        endAttempt(key)
        return { id: r.id, status: 'pending' }
      } catch (e) {
        endAttempt(key, e)
        throw e
      }
    },

    async list({ search, status = 'all', rating = 'all', page, pageSize } = {}) {
      if (status !== 'all' && !isStatus(status)) throw new RepositoryError('invalid_filter', 'That moderation status is not supported.')
      if (rating !== 'all' && !([1, 2, 3, 4, 5] as unknown[]).includes(rating)) throw new RepositoryError('invalid_filter', 'The rating must be 1 to 5.')
      const c = requireClient(client)
      const query = () => {
        let q = c.from('feedback').select(FEEDBACK_COLUMNS, { count: 'exact' })
        if (status !== 'all') q = q.eq('status', status)
        if (rating !== 'all') q = q.eq('rating', rating)
        const term = searchTerm(search)
        if (term) q = q.or(ilikeAny(['name', 'message'], term))
        // The moderation queue: what needs a decision first (enum order pending, approved, rejected), then newest.
        return q.order('status').order('created_at', { ascending: false }).order('id')
      }
      const [result, summary] = await Promise.all([fetchPage<FeedbackRow>((f, t) => query().range(f, t), page, pageSize), fetchSummaryOrNull(c)])
      return { ...result, items: await withImages(c, result.items), counts: summary?.feedback ?? null }
    },

    async getDetail(id) {
      return one(requireClient(client), requireId(id, 'feedback'))
    },

    async setStatus(id, status) {
      const c = requireClient(client)
      const feedbackId = requireId(id, 'feedback')
      if (!isStatus(status)) throw new RepositoryError('invalid_status', 'That is not a supported moderation status.')
      if ((await oneRow(c, feedbackId)).status === status) throw new RepositoryError('no_change', `This feedback is already ${status}.`)
      const row = unwrap(await guarded(() => Promise.resolve(c.from('feedback').update({ status }).eq('id', feedbackId).select(FEEDBACK_COLUMNS).maybeSingle()))) as FeedbackRow | null
      if (!row) throw new RepositoryError('not_found', 'Feedback not found.')
      return (await withImages(c, [row]))[0]
    },

    async downloadUploadedImage(id, signal) {
      const c = requireClient(client)
      return downloadContentImage(c, (await oneRow(c, requireId(id, 'feedback'))).image_path ?? null, signal)
    },
  }
}
