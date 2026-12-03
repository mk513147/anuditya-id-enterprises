import { ImagePlus, Loader2, RefreshCw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Button } from '@/components/ui/button'
import { formatBytes } from '@/lib/format'
import { cn } from '@/lib/utils'
import { inspectImage, SCHOOL_IMAGE_ACCEPT, SCHOOL_IMAGE_MAX_BYTES } from '@/validations/schoolImage'

interface Props {
  id: string
  /** The chosen file (not uploaded yet), or null. */
  file: File | null
  /** Called with a file that passed the checks, or null when removed. */
  onChange: (file: File | null) => void
  /** An image already stored (shown while no new file is chosen). */
  current?: { url: string; name?: string; sizeBytes?: number }
  error?: string | null
  onError: (message: string | null) => void
  disabled?: boolean
  describedBy?: string
}

/**
 * One image: picker + drag-and-drop, the same content checks the repository runs (real JPEG / PNG / WebP bytes, decodable,
 * at most 5 MB), a preview of the cleaned copy (metadata removed), the original name and size, Replace and Remove.
 * Choosing a file uploads nothing; the form does that when it is saved.
 */
export function SingleImagePicker({ id, file, onChange, current, error, onError, disabled, describedBy }: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [dragging, setDragging] = useState(false)
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview)
  }, [preview])

  const choose = async (f: File | undefined) => {
    if (inputRef.current) inputRef.current.value = '' // the same file can be chosen again later
    if (!f || disabled) return
    setChecking(true)
    try {
      const check = await inspectImage(f)
      if (!check.ok) {
        onError(check.message)
        return
      }
      onError(null)
      setPreview(URL.createObjectURL(check.data))
      onChange(f)
    } finally {
      setChecking(false)
    }
  }
  const remove = () => {
    setPreview(null)
    onError(null)
    onChange(null)
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    void choose(e.dataTransfer.files[0])
  }

  const shown = file && preview ? { url: preview, name: file.name, sizeBytes: file.size, isNew: true } : current ? { ...current, isNew: false } : null
  return (
    <div>
      <input
        ref={inputRef}
        id={id}
        type="file"
        accept={SCHOOL_IMAGE_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-label="Choose an image file"
        onChange={(e) => void choose(e.target.files?.[0])}
      />
      {shown ? (
        <div className="flex min-w-0 items-center gap-3 rounded-xl border bg-white p-2">
          <img src={shown.url} alt="" className="size-16 shrink-0 rounded-lg border bg-surface object-cover" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="truncate font-semibold text-navy-900 [overflow-wrap:anywhere]" title={shown.name}>{shown.name ?? 'Uploaded image'}</p>
            <p className="text-xs text-muted-ink">
              {shown.sizeBytes !== undefined ? formatBytes(shown.sizeBytes) : ''}
              {shown.isNew ? ' · not uploaded yet (saved with the form)' : ' · current image'}
            </p>
          </div>
          <div className="flex shrink-0 flex-col gap-1 min-[420px]:flex-row">
            <Button type="button" variant="outline" size="sm" className="h-9" disabled={disabled || checking} onClick={() => inputRef.current?.click()} aria-label="Replace the image">
              <RefreshCw aria-hidden /> Replace
            </Button>
            <Button type="button" variant="ghost" size="sm" className="h-9" disabled={disabled || checking} onClick={remove} aria-label="Remove the image">
              <Trash2 className="text-destructive" aria-hidden /> Remove
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled || checking}
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={cn('flex w-full flex-col items-center gap-1 rounded-xl border-2 border-dashed px-4 py-5 text-center transition-colors disabled:opacity-60',
            dragging ? 'border-royal-500 bg-royal-100' : 'border-input bg-surface hover:border-royal-500 hover:bg-royal-50',
            error && !dragging && 'border-destructive/60 bg-red-50/50')}
        >
          {checking ? <Loader2 className="size-6 animate-spin text-royal-600" aria-hidden /> : <ImagePlus className="size-6 text-royal-600" aria-hidden />}
          <span className="font-semibold text-navy-900">{checking ? 'Checking the image…' : 'Choose an image or drop it here'}</span>
          <span className="text-xs text-muted-ink">JPEG, PNG or WebP · up to {SCHOOL_IMAGE_MAX_BYTES / (1024 * 1024)} MB</span>
        </button>
      )}
      {error && <p role="alert" className="pt-1.5 text-sm font-medium text-destructive">{error}</p>}
    </div>
  )
}
