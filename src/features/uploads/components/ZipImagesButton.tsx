import { FileArchive, Loader2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { ZipSkipped } from '@/lib/zipImport'
import { SCHOOL_IMAGE_MAX_BATCH } from '@/validations/schoolImage'

/**
 * "Add images from a ZIP file" for the public Submit School Images form.
 *
 * The archive is read in the browser by the same safe reader the site uses everywhere (src/lib/zipImport.ts): no
 * encrypted archives, ZIP bombs or unsafe paths; every entry is CRC-checked and must pass the normal image checks. The
 * images then join the batch like chosen files, so each one is still validated again on the server and waits for the
 * administrator's review. The ZIP itself is never uploaded. Reader code loads only when a ZIP is chosen.
 */
export function ZipImagesButton({ onImages, disabled }: { onImages: (files: File[]) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [checked, setChecked] = useState<{ done: number; total: number } | null>(null)
  const [result, setResult] = useState<{ added: number; archive: string; skipped: ZipSkipped[] } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const read = async (file: File) => {
    setError(null)
    setResult(null)
    setBusy('Opening the ZIP file…')
    setChecked(null)
    try {
      const { readImageZip, ZIP_LIMITS } = await import('@/lib/zipImport')
      const { images, skipped } = await readImageZip(file, {
        limits: { ...ZIP_LIMITS, maxImages: SCHOOL_IMAGE_MAX_BATCH },
        onProgress: (p) => {
          setBusy(`Checking images… ${p.done} of ${p.total}`)
          setChecked(p)
        },
      })
      if (images.length) onImages(images.map((i) => i.file))
      setResult({ added: images.length, archive: file.name, skipped })
      if (!images.length) setError('No usable JPEG, PNG or WebP images were found in this ZIP file.')
    } catch (e) {
      setError(e instanceof Error && e.name === 'ZipImportError' ? e.message : 'This ZIP file could not be read. Please check it and try again.')
    } finally {
      setBusy(null)
      setChecked(null)
    }
  }

  return (
    <div className="mt-2">
      <input
        ref={input}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed"
        className="sr-only"
        tabIndex={-1}
        aria-label="Choose a ZIP file of school images"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = '' // the same archive can be chosen again
          if (f) void read(f)
        }}
      />
      <Button type="button" variant="outline" disabled={disabled || !!busy} onClick={() => input.current?.click()} aria-describedby="si-zip-hint">
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <FileArchive aria-hidden />}
        {busy ?? 'Add images from a ZIP file'}
      </Button>
      {busy && checked && checked.total > 0 && (
        <div
          role="progressbar"
          aria-label="Checking the images in the ZIP file"
          aria-valuemin={0}
          aria-valuemax={checked.total}
          aria-valuenow={checked.done}
          aria-valuetext={`${checked.done} of ${checked.total} images checked`}
          className="mt-2 h-2 max-w-sm overflow-hidden rounded-full bg-royal-100"
        >
          <div className="h-full rounded-full bg-royal-600 transition-[width] duration-200 ease-out" style={{ width: `${(checked.done / checked.total) * 100}%` }} />
        </div>
      )}
      <p id="si-zip-hint" className="mt-1 text-xs text-muted-ink">
        A .zip of up to {SCHOOL_IMAGE_MAX_BATCH} JPEG, PNG or WebP images (50 MB at most). Other files inside are skipped and listed. Each image is checked like a single upload.
      </p>
      {error && <p role="alert" className="mt-1 text-sm font-medium text-destructive">{error}</p>}
      {result && result.added > 0 && (
        <div role="status" className="mt-2 rounded-lg bg-surface px-3 py-2 text-sm" data-testid="zip-images-result">
          <p className="font-medium text-navy-900">
            Added {result.added} image{result.added === 1 ? '' : 's'} from <span className="[overflow-wrap:anywhere]">{result.archive}</span>.
          </p>
          {result.skipped.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-muted-ink">{result.skipped.length} file{result.skipped.length === 1 ? ' was' : 's were'} skipped</summary>
              <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto text-xs text-muted-ink">
                {result.skipped.map((s, i) => <li key={i} className="[overflow-wrap:anywhere]">{s.name}: {s.reason}</li>)}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  )
}
