import { ChevronDown, ChevronUp, Download, Loader2, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { AdminCard } from '@/components/admin/AdminPageHeader'
import { ConfirmDialog } from '@/components/admin/ConfirmDialog'
import { StatusBadge } from '@/components/admin/StatusBadge'
import { ErrorState, SkeletonBlock } from '@/components/shared/QueryState'
import { Button } from '@/components/ui/button'
import { downloadBlob, exportDate } from '@/lib/download'
import { formatBytes, formatDateTime } from '@/lib/format'
import { studentPhotoBatchRepository } from '@/services'
import { describeError } from '@/services/errors'
import type { StudentPhotoBatch, StudentPhotoBatchItem } from '@/services/types'
import type { ID } from '@/types'
import { useDeletePhotoBatch, usePhotoBatches, usePhotoBatchItems } from '../photoBatchHooks'

/** Previews shown at a time: more on request. */
const PAGE = 36
/** Photos whose names do not follow the 4-5 digit rule go into this folder of the downloaded ZIP. */
const OTHER_FOLDER = 'Other names'

const fileNameOf = (i: StudentPhotoBatchItem) => `${i.photoName}.${i.ext}`

function ItemCard({ item }: { item: StudentPhotoBatchItem }) {
  return (
    <li className="min-w-0 rounded-xl border bg-white p-2">
      {item.photoUrl ? (
        <img src={item.photoUrl} alt={`Photo ${item.photoName}`} className="aspect-[3/4] w-full rounded-md bg-surface object-cover" loading="lazy" decoding="async" />
      ) : (
        <div className="grid aspect-[3/4] w-full place-items-center rounded-md bg-surface px-1 text-center text-[11px] text-muted-ink">Preview unavailable</div>
      )}
      <p className={`mt-1.5 truncate text-sm font-semibold ${item.numbered ? 'font-mono text-navy-900' : 'text-gold-700'}`} title={fileNameOf(item)}>
        {fileNameOf(item)}
      </p>
      <p className="truncate text-[11px] text-muted-ink">{item.numbered ? formatBytes(item.sizeBytes) : `Other name · ${formatBytes(item.sizeBytes)}`}</p>
    </li>
  )
}

function BatchDetail({ batch, schoolName }: { batch: StudentPhotoBatch; schoolName: string }) {
  const { data, isPending, isError, refetch } = usePhotoBatchItems(batch.id)
  const remove = useDeletePhotoBatch()
  const [shown, setShown] = useState(PAGE)
  const [confirm, setConfirm] = useState(false)
  const [downloaded, setDownloaded] = useState(false)
  const [download, setDownload] = useState<{ done: number; total: number } | null>(null)
  const downloadAbort = useRef<AbortController | null>(null)

  const downloadZip = async (items: StudentPhotoBatchItem[]) => {
    const ctrl = new AbortController()
    downloadAbort.current = ctrl
    setDownload({ done: 0, total: items.length })
    try {
      const { buildImageZip, IMAGE_EXPORT_LIMITS } = await import('@/lib/imageZipExport')
      const { blob, report } = await buildImageZip(
        items.map((i) => ({
          originalName: fileNameOf(i),
          folder: i.numbered ? undefined : OTHER_FOLDER,
          download: (signal) => studentPhotoBatchRepository.downloadItem(i.id, signal),
        })),
        {
          title: `Student photos sent by ${batch.contactPerson} for ${schoolName} on ${formatDateTime(batch.createdAt)}`,
          signal: ctrl.signal,
          limits: { ...IMAGE_EXPORT_LIMITS, maxImages: 600, maxBytes: 1200 * 1024 * 1024 },
          onProgress: (p) => p.stage === 'images' && setDownload({ done: p.done, total: p.total }),
        },
      )
      downloadBlob(`student-photos_${schoolName.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'school'}_${exportDate(new Date(batch.createdAt))}.zip`, blob)
      const missing = report.missing.length + report.failed.length
      setDownloaded(missing === 0)
      toast.success(`${report.included.length} photo${report.included.length === 1 ? '' : 's'} downloaded`, {
        description: missing ? `${missing} could not be included (see README.txt in the ZIP). Keep this upload until you have them.` : 'Check the ZIP, then delete this upload to free storage.',
      })
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) toast.error('The ZIP could not be created', { description: e instanceof Error ? e.message : undefined })
    } finally {
      downloadAbort.current = null
      setDownload(null)
    }
  }

  const deleteBatch = () =>
    remove.mutate(batch.id, {
      onSuccess: () => {
        setConfirm(false)
        toast.success('Upload deleted', { description: 'Its photos were removed from storage.' })
      },
      onError: (e) => {
        setConfirm(false)
        toast.error('The upload could not be deleted', { description: describeError(e, 'Please try again.') })
      },
    })

  if (isPending) return <SkeletonBlock className="m-4 h-40" />
  if (isError) return <div className="p-4"><ErrorState message="The photos of this upload could not be loaded." onRetry={() => void refetch()} /></div>
  const items = data ?? []
  const others = items.filter((i) => !i.numbered).length

  return (
    <div className="border-t bg-surface/40 p-3 sm:p-4">
      {batch.note && <p className="mb-3 rounded-lg bg-white px-3 py-2 text-sm text-ink"><span className="font-medium">Note:</span> {batch.note}</p>}
      <div className="flex flex-wrap gap-2">
        {items.length > 0 && (
          download ? (
            <Button type="button" variant="outline" className="h-11" onClick={() => downloadAbort.current?.abort()}>
              <Loader2 className="animate-spin" aria-hidden /> Preparing ZIP… {download.done} of {download.total} · Cancel
            </Button>
          ) : (
            <Button type="button" className="h-11" onClick={() => void downloadZip(items)}>
              <Download aria-hidden /> Download {items.length} photo{items.length === 1 ? '' : 's'} as ZIP
            </Button>
          )
        )}
        <Button type="button" variant="outline" className="h-11 text-destructive" disabled={remove.isPending || !!download} onClick={() => setConfirm(true)}>
          <Trash2 aria-hidden /> Delete upload
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted-ink">
        The ZIP keeps the school&apos;s file names{others ? `; the ${others} photo${others === 1 ? '' : 's'} with other names ${others === 1 ? 'is' : 'are'} in the "${OTHER_FOLDER}" folder` : ''}.
        Delete the upload once you have the photos: it frees storage. Student records are not changed by these photos.
      </p>

      {items.length === 0 ? (
        <p className="mt-4 text-sm text-muted-ink">No photos are left in this upload.</p>
      ) : (
        <>
          <ul className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8" aria-label="Photos in this upload">
            {items.slice(0, shown).map((item) => <ItemCard key={item.id} item={item} />)}
          </ul>
          {items.length > shown && (
            <Button type="button" variant="outline" className="mt-3 h-11 w-full" onClick={() => setShown((n) => n + PAGE)}>
              Show more ({items.length - shown} more)
            </Button>
          )}
        </>
      )}

      <ConfirmDialog
        open={confirm}
        onOpenChange={(o) => !o && setConfirm(false)}
        title={`Delete this upload of ${items.length} photo${items.length === 1 ? '' : 's'}?`}
        description={downloaded ? 'The photos are removed from storage. Your downloaded ZIP is not affected. This cannot be undone.' : 'You have not downloaded these photos on this page yet. They are removed from storage for good. This cannot be undone.'}
        confirmLabel="Delete upload"
        destructive
        loading={remove.isPending}
        onConfirm={deleteBatch}
      />
    </div>
  )
}

/** Student photos that schools sent as a ZIP (public "Submit Student Photos"): downloaded here as a ZIP, then deleted. */
export function StudentPhotoBatchesPanel({ schoolId, schoolName }: { schoolId: ID; schoolName: string }) {
  const { data, isPending, isError, refetch } = usePhotoBatches(schoolId)
  const [open, setOpen] = useState<ID | null>(null)

  return (
    <AdminCard title="Student photos sent as a ZIP" action={data?.length ? <StatusBadge tone="gold">{`${data.length} to download`}</StatusBadge> : undefined}>
      {isPending ? (
        <SkeletonBlock className="m-4 h-24" />
      ) : isError ? (
        <div className="p-4"><ErrorState message="The photo uploads could not be loaded." onRetry={() => void refetch()} /></div>
      ) : !data?.length ? (
        <p className="p-4 text-sm text-muted-ink sm:p-6">
          No photo uploads. Schools can send all their students&apos; photos in one ZIP on the File Upload page (named with 4-5 digit numbers); you download them here as a ZIP.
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
