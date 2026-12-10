import { describe, expect, it } from 'vitest'
import type { QueueItem, QueueStatus } from '@/features/schools/imageBatch'
import { batchProgress, formatTimeLeft, recordUpdate, startBatchRun } from './batchProgress'

const item = (key: string, status: QueueStatus, size: number): QueueItem => ({ key, status, file: new File([new Uint8Array(size)], `${key}.jpg`) })

describe('batchProgress', () => {
  it('counts only the files the run started with, by bytes', () => {
    const queue = [item('a', 'ready', 100), item('b', 'failed', 300), item('c', 'done', 500), item('d', 'invalid', 50)]
    const run = startBatchRun(queue, 0)
    expect([...run.keys]).toEqual(['a', 'b']) // finished / invalid files from earlier runs are not part of this run
    // 'b' is a retry: it still shows "failed" from the earlier run but has not been sent yet in this one.
    recordUpdate(run, 'a', 'done')
    const p = batchProgress(queue, run, 1000)
    expect(p).toMatchObject({ total: 2, finished: 1, failed: 0, percent: 25, secondsLeft: null })
  })

  it('estimates time left once enough has been sent', () => {
    const queue = [item('a', 'ready', 100), item('b', 'ready', 100), item('c', 'ready', 200)]
    const run = startBatchRun(queue, 0)
    recordUpdate(run, 'a', 'done')
    recordUpdate(run, 'b', 'failed')
    recordUpdate(run, 'c', 'uploading')
    const p = batchProgress(queue, run, 10_000)
    expect(p).toMatchObject({ total: 3, finished: 2, failed: 1, percent: 50 })
    expect(p.secondsLeft).toBeCloseTo(10)
  })

  it('reports 100% and no estimate when everything has finished', () => {
    const queue = [item('a', 'ready', 10)]
    const run = startBatchRun(queue, 0)
    recordUpdate(run, 'a', 'duplicate')
    expect(batchProgress(queue, run, 5000)).toMatchObject({ finished: 1, percent: 100, secondsLeft: null })
  })
})

describe('formatTimeLeft', () => {
  it('uses plain wording', () => {
    expect(formatTimeLeft(20)).toBe('less than a minute left')
    expect(formatTimeLeft(60)).toBe('about 1 minute left')
    expect(formatTimeLeft(150)).toBe('about 3 minutes left')
    expect(formatTimeLeft(3900)).toBe('about 1 hour 5 min left')
  })
})
