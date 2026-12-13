import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { studentPhotoBatchRepository } from '@/services'
import type { ID } from '@/types'

/** Student-photo ZIP uploads of one school (administrator). */
export const usePhotoBatches = (schoolId: ID) =>
  useQuery({ queryKey: ['photo-batches', 'school', schoolId], queryFn: () => studentPhotoBatchRepository.listBatches(schoolId), enabled: !!schoolId })

/** The photos of one batch, with preview links (they expire, so they are refetched when the batch is reopened). */
export const usePhotoBatchItems = (batchId: ID | null) =>
  useQuery({ queryKey: ['photo-batches', 'items', batchId], queryFn: () => studentPhotoBatchRepository.listItems(batchId as ID), enabled: !!batchId, staleTime: 0, gcTime: 0 })

/** Schools with student-photo ZIPs still stored (not yet downloaded and deleted): the reminder on the Schools page. */
export const usePhotoBatchCounts = () =>
  useQuery({ queryKey: ['photo-batches', 'counts'], queryFn: () => studentPhotoBatchRepository.batchCounts(), staleTime: 0, retry: false })

export function useDeletePhotoBatch() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (batchId: ID) => studentPhotoBatchRepository.deleteBatch(batchId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['photo-batches'] }),
  })
}
