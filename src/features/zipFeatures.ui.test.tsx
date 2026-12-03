import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { SchoolImageSubmissionForm } from '@/features/uploads/components/SchoolImageSubmissionForm'
import { ZipImagesButton } from '@/features/uploads/components/ZipImagesButton'
import { AdminFilesPage } from '@/pages/admin/AdminFilesPage'
import { AdminServicesPage } from '@/pages/admin/AdminServicesPage'
import { mockFileRepository as fileRepository } from '@/services/mock/files'
import { mockSchoolRepository as schoolRepository } from '@/services/mock/schools'

const wrap = (node: ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>)

describe('ZIP upload and download placement', () => {
  it('the public Submit School Images form offers "Add images from a ZIP file" (a .zip picker, keyboard-usable button)', () => {
    const button = renderToStaticMarkup(<ZipImagesButton onImages={() => undefined} />)
    expect(button).toMatch(/<input[^>]*type="file"[^>]*accept="\.zip,application\/zip,application\/x-zip-compressed"/)
    expect(button).toMatch(/<button[^>]*type="button"[^>]*>[\s\S]*Add images from a ZIP file/)
    expect(wrap(<SchoolImageSubmissionForm />)).toContain('Add images from a ZIP file')
  })

  it('Import ZIP is gone from the admin Services page; its image download stays', () => {
    const html = wrap(<AdminServicesPage />)
    expect(html).not.toContain('Import ZIP')
    expect(html).toContain('Download images (ZIP)')
  })

  it('the admin Files page has a Download ZIP button', () => {
    expect(wrap(<AdminFilesPage />)).toContain('Download ZIP')
  })

  it('demo data: data files have no stored copy (reported as missing in the ZIP), school images are listed for export', async () => {
    const page = await fileRepository.list({ pageSize: 1 })
    if (page.items[0]) expect(await fileRepository.downloadFile(page.items[0].id)).toBeNull()
    expect(Array.isArray(await schoolRepository.listImagesForExport({}))).toBe(true)
    expect(await schoolRepository.downloadImage('no-such-image')).toBeNull()
  })
})
