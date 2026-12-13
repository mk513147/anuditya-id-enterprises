import { Check, ChevronDown, ChevronUp, Download, Loader2, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { AdminCard } from '@/components/admin/AdminPageHeader'
import { ConfirmDialog } from '@/components/admin/ConfirmDialog'
import { StatusBadge, type BadgeTone } from '@/components/admin/StatusBadge'
import { ErrorState, SkeletonBlock } from '@/components/shared/QueryState'
import { Button } from '@/components/ui/button'
import { downloadBlob, exportDate } from '@/lib/download'
import { formatBytes, formatDateTime } from '@/lib/format'
import { studentPhotoBatchRepository } from '@/services'
import { describeError } from '@/services/errors'
import type { StudentPhotoBatch, StudentPhotoBatchItem } from '@/services/types'
import type { ID } from '@/types'
import { usePhotoBatches, usePhotoBatchItems, useRemovePhotoBatchItem, useReviewPhotoBatch } from '../photoBatchHooks'

const STATUS: Record<StudentPhotoBatch['status'], { label: string; tone: BadgeTone }> = {
  pending: { label: 'Awaiting review', tone: 'gold' },
  approved: { label: 'Approved', tone: 'green' },
  rejected: { label: 'Rejected', tone: 'neutral' },
}
/** Photos shown at a time (each is a full photo, not a thumbnail): more on request. */
const PAGE = 24

function Photo({ url, label }: { url?: string; label: string }) {
  return (
    <figure className="min-w-0">
      {url ? (
        <img src={url} alt={label} className="aspect-[3/4] w-full rounded-md bg-surface object-cover" loading="lazy" decoding="async" />
      ) : (
        <div className="grid aspect-[3/4] w-full place-items-center rounded-md bg-surface px-1 text-center text-[11px] text-muted-ink">{label === 'Current photo' ? 'No current photo' : 'Preview unavailable'}</div>
      )}
      <figcaption className="mt-0.5 text-center text-[11px] text-muted-ink">{label === 'Current photo' ? 'Current' : 'New'}</figcaption>
    </figure>
  )
}

function ItemCard({ item, canRemove, onRemove, removing }: { item: StudentPhotoBatchItem; canRemove: boolean; onRemove: () => void; removing: boolean }) {
  return (
    <li className="rounded-xl border bg-white p-2.5">
      <div className="grid grid-cols-2 gap-2">
        <Photo url={item.appliedAt ? undefined : item.currentPhotoUrl} label="Current photo" />
        <Photo url={item.newPhotoUrl} label="New photo" />
      </div>
      <p className="mt-2 truncate text-sm font-semibold text-navy-900" title={item.studentName}>{item.studentName}</p>
      <p className="text-xs text-muted-ink">
        Adm. <span className="font-mono">{item.admissionNo}</span> · {item.className}{item.section ? ` ${item.section}` : ''}
      </p>
      <p className="truncate text-xs text-muted-ink" title={item.originalName}>{item.originalName} · {formatBytes(item.sizeBytes)}</p>
      {item.appliedAt && <p className="mt-1 text-xs font-medium text-emerald-700">Applied {formatDateTime(item.appliedAt)}</p>}
      {canRemove && (
        <Button type="button" variant="ghost" size="sm" className="mt-1 h-9 w-full text-destructive" disabled={removing} onClick={onRemove}>
          <X aria-hidden /> Remove from upload
        </Button>
      )}
    </li>
  )
}

function BatchDetail({ batch, schoolName }: { batch: StudentPhotoBatch; schoolName: string }) {
  const { data, isPending, isError, refetch } = usePhotoBatchItems(batch.id)
  const review = useReviewPhotoBatch()
  const remove = useRemovePhotoBatchItem()
  const [shown, setShown] = useState(PAGE)
  const [confirm, setConfirm] = useState<'approved' | 'rejected' | null>(null)
  const [download, setDownload] = useState<{ done: number; total: number } | null>(null)
  const downloadAbort = useRef<AbortController | null>(null)
  const pending = batch.status === 'pending'

  const decide = (decision: 'approved' | 'rejected') =>
    review.mutate(
      { batchId: batch.id, decision },
      {
        onSuccess: (r) => {
          setConfirm(null)
          if (decision === 'rejected') toast.success('Upload rejected', { description: 'No student photo was changed; the uploaded photos were removed.' })
          else toast.success(`${r.applied} student photo${r.applied === 1 ? '' : 's'} replaced`, { description: r.skipped ? `${r.skipped} skipped (the student was archived).` : undefined })
        },
        onError: (e) => {
          setConfirm(null)
          toast.error('The review could not be saved', { description: describeError(e, 'Please try again.') })
        },
      },
    )

  const downloadZip = async (items: StudentPhotoBatchItem[]) => {
    const ctrl = new AbortController()
    downloadAbort.current = ctrl
    setDownload({ done: 0, total: items.length })
    try {
      const { buildImageZip, IMAGE_EXPORT_LIMITS } = await import('@/lib/imageZipExport')
      const { blob, report } = await buildImageZip(
        items.map((i) => ({ originalName: i.originalName, download: (signal) => studentPhotoBatchRepository.downloadItem(i.id, signal) })),
        {
          title: `Student photos sent by ${batch.contactPerson} for ${schoolName} on ${formatDateTime(batch.createdAt)}`,
          signal: ctrl.signal,
          limits: { ...IMAGE_EXPORT_LIMITS, maxImages: 600, maxBytes: 1200 * 1024 * 1024 },
          onProgress: (p) => p.stage === 'images' && setDownload({ done: p.done, total: p.total }),
        },
      )
      downloadBlob(`student-photos_${schoolName.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'school'}_${exportDate(new Date(batch.createdAt))}.zip`, blob)
      const missing = report.missing.length + report.failed.length
      toast.success(`${report.included.length} photo${report.included.length === 1 ? '' : 's'} downloaded`, { description: missing ? `${missing} could not be included (see README.txt in the ZIP).` : undefined })
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) toast.error('The ZIP could not be created', { description: e instanceof Error ? e.message : undefined })
    } finally {
      downloadAbort.current = null
      setDownload(null)
    }
  }

  if (isPending) return <SkeletonBlock className="m-4 h-40" />
  if (isError) return <div className="p-4"><ErrorState message="The photos of this upload could not be loaded." onRetry={() => void refetch()} /></div>
  const items = data ?? []

  return (
    <div className="border-t bg-surface/40 p-3 sm:p-4">
      {batch.note && <p className="mb-3 rounded-lg bg-white px-3 py-2 text-sm text-ink"><span className="font-medium">Note:</span> {batch.note}</p>}
      <div className="flex flex-wrap gap-2">
        {pending && (
          <>
            <Button type="button" className="h-11" disabled={!items.length || review.isPending} onClick={() => setConfirm('approved')}>
              <Check aria-hidden /> Approve and replace {items.length} photo{items.length === 1 ? '' : 's'}
            </Button>
            <Button type="button" variant="outline" className="h-11 text-destructive" disabled={review.isPending} onClick={() => setConfirm('rejected')}>
              <X aria-hidden /> Reject upload
            </Button>
          </>
        )}
        {items.length > 0 && batch.status !== 'rejected' && (
          download ? (
            <Button type="button" variant="outline" className="h-11" onClick={() => downloadAbort.current?.abort()}>
              <Loader2 className="animate-spin" aria-hidden /> Preparing ZIP… {download.done} of {download.total} · Cancel
            </Button>
          ) : (
            <Button type="button" variant="outline" className="h-11" onClick={() => void downloadZip(items)}>
              <Download aria-hidden /> Download as ZIP
            </Button>
          )
        )}
      </div>
      {pending && (
        <p className="mt-2 text-xs text-muted-ink">
          Check each new photo against the student. Remove any wrong photo first; approving replaces the current photo of every student listed, and the replaced photos are deleted.
        </p>
      )}

      {items.length === 0 ? (
        <p className="mt-4 text-sm text-muted-ink">{batch.status === 'rejected' ? 'This upload was rejected; its photos were removed.' : 'No photos are left in this upload.'}</p>
      ) : (
        <>
          <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6" aria-label="Photos in this upload">
            {items.slice(0, shown).map((item) => (
              <ItemCard
                key={item.id}
                item={item}
                canRemove={pending}
                removing={remove.isPending && remove.variables === item.id}
                onRemove={() => remove.mutate(item.id, { onError: (e) => toast.error('The photo could not be removed', { description: describeError(e, 'Please try again.') }) })}
              />
            ))}
          </ul>
          {items.length > shown && (
            <Button type="button" variant="outline" className="mt-3 h-11 w-full" onClick={() => setShown((n) => n + PAGE)}>
              Show more ({items.length - shown} more)
            </Button>
          )}
        </>
      )}

      <ConfirmDialog
        open={confirm === 'approved'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Replace ${items.length} student photo${items.length === 1 ? '' : 's'}?`}
        description="Each student's current photo is replaced by the photo in this upload, and the replaced photos are deleted. This cannot be undone."
        confirmLabel="Approve and replace"
        loading={review.isPending}
        onConfirm={() => decide('approved')}
      />
      <ConfirmDialog
        open={confirm === 'rejected'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Reject this upload?"
        description="No student photo is changed. The photos in this upload are deleted."
        confirmLabel="Reject upload"
        destructive
        loading={review.isPending}
        onConfirm={() => decide('rejected')}
      />
    </div>
  )
}

/** Student photos that schools sent as a ZIP (public "Submit Student Photos"): reviewed here before they are used. */
export function StudentPhotoBatchesPanel({ schoolId, schoolName }: { schoolId: ID; schoolName: string }) {
  const { data, isPending, isError, refetch } = usePhotoBatches(schoolId)
  const [open, setOpen] = useState<ID | null>(null)
  const pending = data?.filter((b) => b.status === 'pending').length ?? 0

  return (
    <AdminCard title="Student photos sent as a ZIP" action={pending ? <StatusBadge tone="gold">{`${pending} awaiting review`}</StatusBadge> : undefined}>
      {isPending ? (
        <SkeletonBlock className="m-4 h-24" />
      ) : isError ? (
        <div className="p-4"><ErrorState message="The photo uploads could not be loaded." onRetry={() => void refetch()} /></div>
      ) : !data?.length ? (
        <p className="p-4 text-sm text-muted-ink sm:p-6">
          No photo uploads yet. Schools can send all their students&apos; photos in one ZIP on the File Upload page; each photo is matched to the student by its admission number.
        </p>
      ) : (
        <ul className="divide-y">
          {data.map((b) => {
            const expanded = open === b.id
            return (
              <li key={b.id}>
                <button
                  type="button"
                  className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-surface/60 sm:px-5"
                  aria-expanded={expanded}
                  onClick={() => setOpen(expanded ? null : b.id)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-navy-900">
                      {b.photoCount} photo{b.photoCount === 1 ? '' : 's'} · {formatDateTime(b.createdAt)}
                    </span>
                    <span className="block truncate text-xs text-muted-ink">
                      From {b.contactPerson} · {b.contactDetails}
                    </span>
                  </span>
                  <StatusBadge tone={STATUS[b.status].tone}>{STATUS[b.status].label}</StatusBadge>
                  {expanded ? <ChevronUp className="size-4 text-muted-ink" aria-hidden /> : <ChevronDown className="size-4 text-muted-ink" aria-hidden />}
                  <span className="sr-only">{expanded ? 'Hide photos' : 'Show photos'}</span>
                </button>
                {expanded && <BatchDetail batch={b} schoolName={schoolName} />}
              </li>
            )
          })}
        </ul>
      )}
    </AdminCard>
  )
}
