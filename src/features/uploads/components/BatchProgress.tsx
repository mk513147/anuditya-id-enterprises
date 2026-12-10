import type { Ref } from 'react'
import type { QueueItem } from '@/features/schools/imageBatch'
import { batchProgress, formatTimeLeft, type BatchRun } from '../batchProgress'

interface Props {
  queue: QueueItem[]
  run: BatchRun
  /** Receives focus when the upload starts so keyboard / screen-reader users are not left on a disabled button. */
  ref?: Ref<HTMLDivElement>
  id?: string
}

/** Overall progress of a multi-image upload: "12 of 50 images · 24% · about 2 minutes left". */
export function BatchProgress({ queue, run, ref, id = 'batch-progress' }: Props) {
  const p = batchProgress(queue, run)
  const value = Math.round(p.percent)
  const labelId = `${id}-label`
  return (
    <div ref={ref} tabIndex={-1} className="mt-4 rounded-2xl border bg-white p-4 outline-none sm:p-5" data-testid="batch-progress">
      <div className="flex items-baseline justify-between gap-3">
        <p id={labelId} className="font-semibold text-navy-900">
          Uploading images: {p.finished} of {p.total}
        </p>
        <p className="font-display text-2xl font-extrabold tabular-nums text-royal-600" aria-hidden>
          {value}%
        </p>
      </div>
      <div
        role="progressbar"
        aria-labelledby={labelId}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        aria-valuetext={`${p.finished} of ${p.total} images, ${value} percent`}
        className="mt-3 h-3 overflow-hidden rounded-full bg-royal-100"
      >
        <div className="h-full rounded-full bg-gradient-to-r from-royal-600 to-royal-500 transition-[width] duration-300 ease-out" style={{ width: `${value}%` }} />
      </div>
      <p className="mt-3 text-sm text-muted-ink">
        {p.secondsLeft !== null ? `${formatTimeLeft(p.secondsLeft)}. ` : 'Estimating time left… '}
        {p.failed > 0 && <span className="font-medium text-destructive">{p.failed} failed (you can retry them afterwards). </span>}
        Please keep this page open until the upload finishes.
      </p>
    </div>
  )
}
