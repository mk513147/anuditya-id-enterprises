import { Download } from 'lucide-react'
import { useState } from 'react'
import { AdminCard, AdminPageHeader } from '@/components/admin/AdminPageHeader'
import { DataTable } from '@/components/admin/DataTable'
import { ImageZipExportDialog } from '@/components/admin/ImageZipExportDialog'
import { Pagination } from '@/components/admin/Pagination'
import { StatCard } from '@/components/admin/StatCard'
import { EmptyState, ErrorState, SkeletonBlock } from '@/components/shared/QueryState'
import { Button } from '@/components/ui/button'
import { useSchools } from '@/features/schools/hooks'
import { useAdminFiles } from '@/features/uploads/adminHooks'
import { FileDetailDialog } from '@/features/uploads/admin/FileDetailDialog'
import { FileFilters } from '@/features/uploads/admin/FileFilters'
import { fileColumns, fileRowActions } from '@/features/uploads/admin/fileColumns'
import { fileStatGroups } from '@/features/uploads/admin/fileStats'
import { toFileListParams, useFileFilters } from '@/features/uploads/admin/useFileFilters'
import { usePageTitle } from '@/hooks/usePageTitle'
import { formatBytes } from '@/lib/format'
import { IMAGE_EXPORT_LIMITS, folderPath, type ImageExportItem } from '@/lib/imageZipExport'
import { dataSource, fileRepository, schoolRepository } from '@/services'
import { RepositoryError, describeError, isRepositoryError } from '@/services/errors'
import { SCHOOL_IMAGE_EXPORT_LIMIT } from '@/services/types'

const PAGE_SIZE = 10
/** At most this many data files in one ZIP (plus up to SCHOOL_IMAGE_EXPORT_LIMIT school images). */
const FILE_EXPORT_LIMIT = 300
const EXPORT_LIMITS = { ...IMAGE_EXPORT_LIMITS, maxImages: FILE_EXPORT_LIMIT + SCHOOL_IMAGE_EXPORT_LIMIT }

export function AdminFilesPage() {
  usePageTitle('Files – Admin')
  const { filters, update, clear, hasActiveFilters } = useFileFilters()
  const { data, error, isPending, isError, isFetching, refetch } = useAdminFiles(toFileListParams(filters, PAGE_SIZE))
  const { data: schools = [] } = useSchools({})
  const [openId, setOpenId] = useState<string | null>(null)
  const [zipExport, setZipExport] = useState(false)
  const stats = data?.counts ? fileStatGroups(data.counts) : undefined
  const columns = fileColumns((f) => setOpenId(f.id))

  /**
   * Everything the ZIP should hold: the data files matching the current filters (all pages), in "Data files", and the
   * school images of the same school (or all schools) and date range, in "School images/<school>". The administrator's
   * own session downloads each file; nothing gets a shareable link.
   */
  const exportItems = async (): Promise<ImageExportItem[]> => {
    const base = toFileListParams({ ...filters, page: 1 }, 100)
    const files = []
    for (let page = 1; ; page++) {
      const res = await fileRepository.list({ ...base, page, pageSize: 100 })
      files.push(...res.items)
      if (files.length > FILE_EXPORT_LIMIT) throw new RepositoryError('invalid_filter', `More than ${FILE_EXPORT_LIMIT} data files match. Narrow the filters (for example a school or a date range) and download in parts.`)
      if (page >= res.totalPages) break
    }
    const images = await schoolRepository.listImagesForExport({ schoolId: base.schoolId, from: base.from, to: base.to })
    if (images.length > SCHOOL_IMAGE_EXPORT_LIMIT) throw new RepositoryError('invalid_filter', `More than ${SCHOOL_IMAGE_EXPORT_LIMIT} school images match. Choose a school or a date range and download in parts.`)
    return [
      ...files.map((f) => ({ originalName: f.originalName, folder: 'Data files', dataType: f.type, download: (signal?: AbortSignal) => fileRepository.downloadFile(f.id, signal) })),
      ...images.map((i) => ({ originalName: i.originalName, folder: folderPath('School images', i.schoolName), download: (signal?: AbortSignal) => schoolRepository.downloadImage(i.id, signal) })),
    ]
  }

  return (
    <>
      <AdminPageHeader
        description={
          data ? (
            <span aria-live="polite">
              <strong className="text-ink" data-testid="total-count">{data.total}</strong> {data.total === 1 ? 'file matches' : 'files match'} the current view.{dataSource === 'mock' && ' Demo data keeps only the details of each upload, not the files themselves.'}
            </span>
          ) : (
            'Review the school data files that have been submitted.'
          )
        }
        actions={
          <Button size="lg" variant="outline" onClick={() => setZipExport(true)} disabled={!data}>
            <Download aria-hidden /> Download ZIP
          </Button>
        }
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard loading={isPending} label="Total files" value={stats?.total} icon="files" tone="blue" hint={stats ? `${formatBytes(stats.totalBytes)} · ${stats.excel} Excel, ${stats.csv} CSV` : undefined} />
        <StatCard loading={isPending} label="Waiting for review" value={stats?.pending} icon="timer" tone="orange" to="/admin/files?review=pending" />
        <StatCard loading={isPending} label="Corrections requested" value={stats?.corrections} icon="file-pen" tone="gold" to="/admin/files?review=corrections_required" />
        <StatCard loading={isPending} label="Approved" value={stats?.approved} icon="shield-check" tone="green" hint={stats ? `${stats.rejected} rejected` : undefined} />
      </div>

      <AdminCard>
        <FileFilters filters={filters} update={update} clear={clear} schools={schools} hasActiveFilters={hasActiveFilters} />

        {isError && isRepositoryError(error, 'invalid_filter') ? (
          <div className="p-6 sm:p-10">
            <EmptyState
              title="These filters cannot be applied"
              text={error.message}
              action={
                <Button variant="outline" onClick={clear}>
                  Clear all filters
                </Button>
              }
            />
          </div>
        ) : isError ? (
          <div className="p-6">
            <ErrorState message={describeError(error, 'Could not load files.')} onRetry={() => void refetch()} />
          </div>
        ) : isPending ? (
          <div className="space-y-3 p-4" aria-busy="true" aria-label="Loading files">
            {[0, 1, 2, 3, 4].map((i) => (
              <SkeletonBlock key={i} className="h-14" />
            ))}
          </div>
        ) : data.total === 0 ? (
          <div className="p-6 sm:p-10">
            {hasActiveFilters ? (
              <EmptyState
                title="No files match these filters"
                text="Try changing or removing a filter."
                action={
                  <Button variant="outline" onClick={clear}>
                    Clear all filters
                  </Button>
                }
              />
            ) : (
              <EmptyState title="No files yet" text="Files appear here after they are submitted on the public Submit School Data File page." />
            )}
          </div>
        ) : (
          <>
            <DataTable caption="Uploaded files" columns={columns} rows={data.items} rowKey={(f) => f.id} busy={isFetching} actions={fileRowActions((f) => setOpenId(f.id))} />
            <Pagination page={data.page} totalPages={data.totalPages} total={data.total} pageSize={data.pageSize} noun="files" onPageChange={(page) => update({ page })} />
          </>
        )}
      </AdminCard>

      <FileDetailDialog id={openId} onClose={() => setOpenId(null)} />
      <ImageZipExportDialog
        open={zipExport}
        onClose={() => setZipExport(false)}
        title="School files and images"
        scope={hasActiveFilters ? 'the current filters' : 'all schools'}
        fileBase="school-files"
        noun="file"
        limits={EXPORT_LIMITS}
        loadItems={exportItems}
        description={
          <>
            Downloads, as one ZIP file, the school data files matching {hasActiveFilters ? 'the current filters' : 'all files'} (folder “Data files”) and the
            school images of {filters.school && filters.school !== 'none' ? 'the selected school' : 'every school'}
            {filters.from || filters.to ? ' in the selected date range' : ''} (folders “School images/&lt;school&gt;”). Every file keeps the name it was
            uploaded with. Records without a stored copy are listed in README.txt.
          </>
        }
      />
    </>
  )
}
