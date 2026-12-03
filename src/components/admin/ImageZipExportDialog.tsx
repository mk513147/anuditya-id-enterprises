import { Download, Loader2 } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { downloadBlob, exportDate } from '@/lib/download'
import type { IMAGE_EXPORT_LIMITS, ImageExportItem, ImageExportReport } from '@/lib/imageZipExport'
import { describeError } from '@/services/errors'

interface Props {
  open: boolean
  onClose: () => void
  title: string
  /** What is being exported, in words (e.g. "the 12 services matching the current filters"). */
  scope: string
  /** Base of the downloaded file name, e.g. "service-images". */
  fileBase: string
  /** Loads the images to export (administrator only; the repositories enforce it). */
  loadItems: () => Promise<ImageExportItem[]>
  /** Replaces the default explanation (for exports that are not only images). */
  description?: ReactNode
  /** What the items are called in progress and result texts (default "image"). */
  noun?: string
  limits?: typeof IMAGE_EXPORT_LIMITS
}

type Phase =
  | { kind: 'ready' }
  | { kind: 'working'; text: string; percent: number }
  | { kind: 'done'; report: ImageExportReport }

/**
 * Downloads images as one ZIP under their original file names. Progress, Cancel (stops downloading; no file is saved
 * after Cancel), and a report of renamed, missing and failed images. The ZIP code is loaded only when used.
 */
export function ImageZipExportDialog({ open, onClose, title, scope, fileBase, loadItems, description, noun = 'image', limits }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: 'ready' })
  const [error, setError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)
  const busy = phase.kind === 'working'

  const close = () => {
    abort.current?.abort()
    setPhase({ kind: 'ready' })
    setError(null)
    onClose()
  }

  const start = async () => {
    if (busy) return
    const ctrl = new AbortController()
    abort.current = ctrl
    setError(null)
    setPhase({ kind: 'working', text: `Finding the ${noun}s…`, percent: 2 })
    try {
      const items = await loadItems()
      if (ctrl.signal.aborted) return
      const { buildImageZip } = await import('@/lib/imageZipExport')
      const { blob, report } = await buildImageZip(items, {
        title,
        limits,
        signal: ctrl.signal,
        onProgress: (p) => {
          if (ctrl.signal.aborted) return
          setPhase(p.stage === 'images'
            ? { kind: 'working', text: `Downloading ${noun}s… ${p.done} of ${p.total}`, percent: 5 + Math.round((p.done / Math.max(1, p.total)) * 80) }
            : { kind: 'working', text: 'Building the ZIP file…', percent: 85 + Math.round(p.done * 0.15) })
        },
      })
      if (ctrl.signal.aborted) return
      downloadBlob(`${fileBase}_${exportDate()}.zip`, blob)
      setPhase({ kind: 'done', report })
    } catch (e) {
      if (ctrl.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
        setPhase({ kind: 'ready' })
        return
      }
      setPhase({ kind: 'ready' })
      setError(e instanceof Error && e.name === 'ImageExportTooLarge' ? e.message : describeError(e, 'The ZIP file could not be created. Please try again.'))
    } finally {
      abort.current = null
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {description ?? (
              <>
                Downloads the uploaded images of {scope} as one ZIP file. Each image keeps the file name it had when it was uploaded; image links are not
                included (they are not stored here).
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        {phase.kind === 'working' && (
          <div role="status" aria-live="polite" className="space-y-2">
            <p className="text-sm text-ink">{phase.text}</p>
            <div className="h-2 overflow-hidden rounded-full bg-surface" aria-hidden>
              <div className="h-full bg-royal-600 transition-[width]" style={{ width: `${phase.percent}%` }} />
            </div>
          </div>
        )}
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-destructive">{error}</p>}
        {phase.kind === 'done' && (
          <div role="status" className="space-y-2 text-sm" data-testid="zip-export-result">
            <p className="font-semibold text-navy-900">Downloaded {phase.report.included.length} {noun}{phase.report.included.length === 1 ? '' : 's'}.</p>
            {phase.report.renamed.length > 0 && (
              <div>
                <p className="font-medium">Names adjusted so no file overwrites another:</p>
                <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-xs text-muted-ink">
                  {phase.report.renamed.map((r, i) => <li key={i} className="[overflow-wrap:anywhere]">{r.originalName} → <strong className="text-ink">{r.fileName}</strong></li>)}
                </ul>
              </div>
            )}
            {(phase.report.missing.length > 0 || phase.report.failed.length > 0) && (
              <div>
                <p className="font-medium text-destructive">Not included:</p>
                <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-xs text-muted-ink">
                  {phase.report.missing.map((m, i) => <li key={`m${i}`} className="[overflow-wrap:anywhere]">{m}: no stored copy</li>)}
                  {phase.report.failed.map((f, i) => <li key={`f${i}`} className="[overflow-wrap:anywhere]">{f.originalName}: {f.reason}</li>)}
                </ul>
              </div>
            )}
            <p className="text-xs text-muted-ink">The same list is in README.txt inside the ZIP.</p>
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          {busy ? (
            <Button type="button" variant="outline" size="lg" onClick={() => abort.current?.abort()}>Cancel download</Button>
          ) : (
            <>
              <Button type="button" variant="outline" size="lg" onClick={close}>{phase.kind === 'done' ? 'Close' : 'Cancel'}</Button>
              {phase.kind !== 'done' && (
                <Button type="button" size="lg" onClick={() => void start()}>
                  {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />} Download ZIP
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
