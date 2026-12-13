import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { studentPhotoBatchRepository } from '@/services'
import type { ID } from '@/types'

/** Student-photo ZIP uploads of one school (administrator). */
export const usePhotoBatches = (schoolId: ID) =>
  useQuery({ queryKey: ['photo-batches', 'school', schoolId], queryFn: () => studentPhotoBatchRepository.listBatches(schoolId), enabled: !!schoolId })

/** The photos of one batch, with preview links (they expire, so they are refetched when the batch is reopened). */
export const usePhotoBatchItems = (batchId: ID | null) =>
  useQuery({ queryKey: ['photo-batches', 'items', batchId], queryFn: () => studentPhotoBatchRepository.listItems(batchId as ID), enabled: !!batchId, staleTime: 0, gcTime: 0 })

/** Schools with student-photo uploads waiting for review (the reminder on the Schools page). */
export const usePendingPhotoBatchCounts = () =>
  useQuery({ queryKey: ['photo-batches', 'pending'], queryFn: () => studentPhotoBatchRepository.pendingBatchCounts(), staleTime: 0, retry: false })

function useRefresh() {
  const qc = useQueryClient()
  // Students' photos change on approval, so the student lists and details are refreshed too.
  return () => Promise.all([qc.invalidateQueries({ queryKey: ['photo-batches'] }), qc.invalidateQueries({ queryKey: ['students'] })])
}

export function useReviewPhotoBatch() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (v: { batchId: ID; decision: 'approved' | 'rejected' }) => studentPhotoBatchRepository.review(v.batchId, v.decision),
    onSuccess: refresh,
  })
}

export function useRemovePhotoBatchItem() {
  const refresh = useRefresh()
  return useMutation({ mutationFn: (itemId: ID) => studentPhotoBatchRepository.removeItem(itemId), onSuccess: refresh })
}
