import type { QueueItem } from '@/features/schools/imageBatch'

const FINISHED: ReadonlySet<QueueItem['status']> = new Set(['done', 'duplicate', 'invalid', 'failed'])

/**
 * The files one batch run is sending, captured when it starts (the queue also holds files from earlier runs), and the
 * ones that have finished in this run. A retried file still shows its old "failed" status until its turn comes, so
 * "finished" is recorded from the run's own updates (recordUpdate), never read from the queue.
 */
export interface BatchRun {
  keys: ReadonlySet<string>
  startedAt: number
  /** Filled by recordUpdate during the run (mutable on purpose: every update also re-renders through the queue). */
  finished: Map<string, QueueItem['status']>
}

export const startBatchRun = (queue: QueueItem[], now = Date.now()): BatchRun => ({
  keys: new Set(queue.filter((i) => i.status === 'ready' || i.status === 'failed').map((i) => i.key)),
  startedAt: now,
  finished: new Map(),
})

/** Call from runBatch's onUpdate, before updating the queue. */
export function recordUpdate(run: BatchRun, key: string, status: QueueItem['status'] | undefined) {
  if (!status || !run.keys.has(key)) return
  if (FINISHED.has(status)) run.finished.set(key, status)
  else run.finished.delete(key)
}

export interface BatchProgressState {
  total: number
  finished: number
  failed: number
  /** 0–100, by bytes sent (a large photo counts for more than a small one). */
  percent: number
  /** Estimated seconds left; null until enough has been sent to estimate. */
  secondsLeft: number | null
}

/** Progress of a run, by bytes: each finished file counts fully, files still uploading count as not yet sent. */
export function batchProgress(queue: QueueItem[], run: BatchRun, now = Date.now()): BatchProgressState {
  let total = 0
  let finished = 0
  let failed = 0
  let totalBytes = 0
  let doneBytes = 0
  for (const item of queue) {
    if (!run.keys.has(item.key)) continue
    total++
    const size = Math.max(1, item.file.size)
    totalBytes += size
    const status = run.finished.get(item.key)
    if (status) {
      finished++
      doneBytes += size
      if (status === 'failed') failed++
    }
  }
  const percent = totalBytes ? Math.min(100, (doneBytes / totalBytes) * 100) : 0
  const elapsed = (now - run.startedAt) / 1000
  // Estimate only after a couple of files and a few seconds, so the first guess is not wildly off.
  const secondsLeft = finished >= 2 && elapsed >= 3 && doneBytes < totalBytes ? (elapsed * (totalBytes - doneBytes)) / doneBytes : null
  return { total, finished, failed, percent, secondsLeft }
}

export function formatTimeLeft(seconds: number): string {
  if (seconds < 50) return 'less than a minute left'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `about ${minutes} minute${minutes === 1 ? '' : 's'} left`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return `about ${hours} hour${hours === 1 ? '' : 's'}${rest ? ` ${rest} min` : ''} left`
}
