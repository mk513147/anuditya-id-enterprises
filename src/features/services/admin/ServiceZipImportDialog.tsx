import { useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, FileArchive, Loader2, RotateCcw, Trash2, XCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { NativeSelect } from '@/components/ui/native-select'
import { SERVICE_CATEGORIES } from '@/data/serviceCategories'
import { formatBytes } from '@/lib/format'
import type { ZipImage, ZipSkipped } from '@/lib/zipImport'
import { serviceRepository } from '@/services'
import { describeError, isRepositoryError } from '@/services/errors'
import type { ID, ServiceCategory } from '@/types'
import { SERVICE_ICONS } from '@/validations/service'
import { serviceKeys } from '../adminHooks'
import { draftServiceInput, numberedTitle, titleFromFileName } from './serviceZipImport'

type RowStatus = 'ready' | 'working' | 'done' | 'failed'
interface Row extends ZipImage {
  key: string
  preview: string
  status: RowStatus
  message?: string
  /** Set once the service exists, so a retry only uploads the image (never a second service). */
  serviceId?: ID
  title: string
}

/**
 * Administrator: create draft services from an image ZIP (one service per image, created disabled). The archive is read
 * in the browser by lib/zipImport (limits, unsafe paths, bombs, encrypted archives, real image checks); every image is
 * then uploaded separately and checked again by the database.
 */
export function ServiceZipImportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const inputRef = useRef<HTMLInputElement>(null)
  const abort = useRef<AbortController | null>(null)
  const [archive, setArchive] = useState<File | null>(null)
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [skipped, setSkipped] = useState<ZipSkipped[]>([])
  const [error, setError] = useState<string | null>(null)
  const [category, setCategory] = useState<ServiceCategory>('id-cards')
  const [icon, setIcon] = useState('id-card')
  const [running, setRunning] = useState(false)
  const latest = useRef<Row[]>([])
  useEffect(() => {
    latest.current = rows
  }, [rows])
  useEffect(() => () => latest.current.forEach((r) => URL.revokeObjectURL(r.preview)), [])

  const reset = () => {
    abort.current?.abort()
    rows.forEach((r) => URL.revokeObjectURL(r.preview))
    setRows([])
    setSkipped([])
    setArchive(null)
    setReading(null)
    setError(null)
  }
  const close = () => {
    if (running) return
    reset()
    onClose()
  }

  const choose = async (file: File | undefined) => {
    if (inputRef.current) inputRef.current.value = ''
    if (!file) return
    reset()
    setArchive(file)
    const ctrl = new AbortController()
    abort.current = ctrl
    setReading({ done: 0, total: 0 })
    try {
      const { readImageZip } = await import('@/lib/zipImport')
      const result = await readImageZip(file, { signal: ctrl.signal, onProgress: (p) => !ctrl.signal.aborted && setReading(p) })
      if (ctrl.signal.aborted) return
      setRows(result.images.map((img, i) => ({ ...img, key: `${i}:${img.name}`, preview: URL.createObjectURL(img.file), status: 'ready', title: titleFromFileName(img.name) })))
      setSkipped(result.skipped)
      if (result.images.length === 0) setError('No usable images were found in this archive.')
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e instanceof Error && e.name === 'ZipImportError' ? e.message : 'The archive could not be read.')
      setArchive(null)
    } finally {
      setReading(null)
      abort.current = null
    }
  }

  const removeRow = (key: string) => {
    const row = rows.find((r) => r.key === key)
    if (row) URL.revokeObjectURL(row.preview)
    setRows(rows.filter((r) => r.key !== key))
  }
  const patch = (key: string, p: Partial<Row>) => setRows((all) => all.map((r) => (r.key === key ? { ...r, ...p } : r)))

  /** One image: create its draft service (once), then upload the image. Sequential, so names and order stay predictable. */
  const importOne = async (row: Row, signal: AbortSignal) => {
    patch(row.key, { status: 'working', message: undefined })
    let serviceId = row.serviceId
    try {
      if (!serviceId) {
        for (let n = 1; ; n++) {
          try {
            const created = await serviceRepository.create(draftServiceInput(numberedTitle(row.title, n), category, icon))
            serviceId = created.id
            patch(row.key, { serviceId, title: created.title })
            break
          } catch (e) {
            if (!isRepositoryError(e, 'duplicate_title') || n >= 20) throw e
          }
        }
      }
      if (signal.aborted) throw new DOMException('Stopped', 'AbortError')
      await serviceRepository.setUploadedImage(serviceId, row.file)
      patch(row.key, { status: 'done' })
    } catch (e) {
      const stopped = e instanceof DOMException && e.name === 'AbortError'
      patch(row.key, { status: 'failed', serviceId, message: stopped ? 'Stopped before the image was uploaded.' : describeError(e, 'Could not be imported.') })
    }
  }

  const run = async () => {
    if (running) return
    const ctrl = new AbortController()
    abort.current = ctrl
    setRunning(true)
    try {
      for (const row of latest.current.filter((r) => r.status === 'ready' || r.status === 'failed')) {
        if (ctrl.signal.aborted) break
        await importOne(row, ctrl.signal)
      }
    } finally {
      setRunning(false)
      abort.current = null
      await qc.invalidateQueries({ queryKey: serviceKeys.all })
      const done = latest.current.filter((r) => r.status === 'done').length
      const failed = latest.current.filter((r) => r.status === 'failed').length
      if (failed) toast.warning(`${done} imported, ${failed} not imported`, { description: 'Retry sends only the ones marked in the list.' })
      else if (done) toast.success(`${done} draft service${done === 1 ? '' : 's'} created`, { description: 'They are disabled until you complete and enable them.' })
    }
  }

  const count = (s: RowStatus) => rows.filter((r) => r.status === s).length
  const pending = count('ready') + count('failed')

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import services from a ZIP</DialogTitle>
          <DialogDescription>
            Each image becomes a new service, named after its file and created <strong>disabled</strong>, so nothing appears on the website until you add
            its details and enable it. ZIP up to 50 MB, at most 50 JPEG / PNG / WebP images of up to 5 MB each.
          </DialogDescription>
        </DialogHeader>

        <input ref={inputRef} id="svc-zip" type="file" accept=".zip,application/zip" className="sr-only" tabIndex={-1} aria-label="Choose a ZIP file" onChange={(e) => void choose(e.target.files?.[0])} />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" size="lg" disabled={running || !!reading} onClick={() => inputRef.current?.click()}>
            <FileArchive aria-hidden /> {archive ? 'Choose another ZIP' : 'Choose ZIP file'}
          </Button>
          {archive && <span className="min-w-0 text-sm text-ink [overflow-wrap:anywhere]"><strong>{archive.name}</strong> · {formatBytes(archive.size)}</span>}
        </div>

        {reading && (
          <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-3 text-sm">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Checking the images… {reading.total ? `${reading.done} of ${reading.total}` : ''}
            <Button type="button" variant="ghost" size="sm" className="h-9" onClick={() => abort.current?.abort()}>Cancel</Button>
          </div>
        )}
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-destructive">{error}</p>}

        {rows.length > 0 && (
          <>
            <div className="grid gap-x-4 sm:grid-cols-2">
              <label className="text-sm font-medium">Category for the new services
                <NativeSelect className="mt-1" value={category} disabled={running} onChange={(e) => setCategory(e.target.value as ServiceCategory)}>
                  {SERVICE_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                </NativeSelect>
              </label>
              <label className="text-sm font-medium">Icon
                <NativeSelect className="mt-1" value={icon} disabled={running} onChange={(e) => setIcon(e.target.value)}>
                  {SERVICE_ICONS.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
                </NativeSelect>
              </label>
            </div>
            <p aria-live="polite" className="text-sm text-ink">
              {rows.length} image{rows.length === 1 ? '' : 's'} · {count('done')} imported · {count('failed')} failed
            </p>
            <ul className="grid gap-2 sm:grid-cols-2" aria-label="Images to import">
              {rows.map((r) => (
                <li key={r.key} className="flex min-w-0 items-center gap-3 rounded-lg border bg-white p-2">
                  <img src={r.preview} alt="" className="size-14 shrink-0 rounded-md border object-cover" />
                  <span className="min-w-0 flex-1 text-sm">
                    <span className="block truncate font-semibold text-navy-900" title={r.name}>{r.name}</span>
                    <span className="block truncate text-xs text-muted-ink" title={r.title}>Service: {r.title} · {formatBytes(r.file.size)}</span>
                    <span className={`flex items-center gap-1 text-xs font-medium ${r.status === 'failed' ? 'text-destructive' : r.status === 'done' ? 'text-emerald-700' : 'text-muted-ink'}`}>
                      {r.status === 'working' && <Loader2 className="size-3 animate-spin" aria-hidden />}
                      {r.status === 'done' && <CheckCircle2 className="size-3" aria-hidden />}
                      {r.status === 'failed' && <XCircle className="size-3" aria-hidden />}
                      {{ ready: 'Waiting', working: 'Importing…', done: 'Imported (disabled)', failed: `Failed${r.message ? `: ${r.message}` : ''}` }[r.status]}
                    </span>
                  </span>
                  {(r.status === 'ready' || (r.status === 'failed' && !r.serviceId)) && !running && (
                    <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0" aria-label={`Remove ${r.name}`} onClick={() => removeRow(r.key)}>
                      <Trash2 />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {skipped.length > 0 && (
          <details className="rounded-lg border p-2 text-sm">
            <summary className="cursor-pointer font-medium">{skipped.length} file{skipped.length === 1 ? '' : 's'} not imported</summary>
            <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-xs text-muted-ink">
              {skipped.map((s, i) => <li key={i} className="[overflow-wrap:anywhere]">{s.name}: {s.reason}</li>)}
            </ul>
          </details>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          {running ? (
            <Button type="button" variant="outline" size="lg" onClick={() => abort.current?.abort()}>Stop after the current image</Button>
          ) : (
            <>
              <Button type="button" variant="outline" size="lg" onClick={close}>{count('done') ? 'Close' : 'Cancel'}</Button>
              <Button type="button" size="lg" disabled={pending === 0 || !!reading} onClick={() => void run()}>
                {count('failed') && !count('ready') ? <RotateCcw aria-hidden /> : <FileArchive aria-hidden />}
                {count('failed') && !count('ready') ? `Retry ${count('failed')} failed` : `Create ${pending} draft service${pending === 1 ? '' : 's'}`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
