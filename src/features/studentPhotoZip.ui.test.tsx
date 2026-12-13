import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { PendingPhotoBatchesBanner } from '@/features/schools/components/PendingPhotoBatchesBanner'
import { StudentPhotoBatchesPanel } from '@/features/schools/components/StudentPhotoBatchesPanel'
import { StudentPhotoZipForm } from '@/features/uploads/components/StudentPhotoZipForm'
import { FileUploadPage } from '@/pages/FileUploadPage'
import { QuoteProvider } from '@/features/quote/QuoteProvider'

const wrap = (node: ReactNode) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><MemoryRouter><QuoteProvider>{node}</QuoteProvider></MemoryRouter></QueryClientProvider>)

describe('student photos as a ZIP', () => {
  it('the File Upload page offers "Submit Student Photos (ZIP)" between the data file and the school images', () => {
    const html = wrap(<FileUploadPage />)
    const photos = html.indexOf('Submit Student Photos (ZIP)')
    expect(photos).toBeGreaterThan(html.indexOf('Submit School Data File'))
    expect(photos).toBeLessThan(html.indexOf('Submit School Images'))
  })

  it('the form explains the limits and the file names, and offers a keyboard-usable .zip picker', () => {
    const html = wrap(<StudentPhotoZipForm />)
    expect(html).toContain('up to 500 JPG or PNG photos, each at most 3 MB')
    expect(html).toContain('4 or 5 digit number, for example 0412.jpg')
    expect(html).toContain('you can choose to send them too')
    expect(html).not.toContain('admission number')
    expect(html).toMatch(/<input[^>]*type="file"[^>]*accept="\.zip,application\/zip,application\/x-zip-compressed"/)
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>[\s\S]*Choose ZIP file/)
    expect(html).toContain('made smaller on your device')
  })

  it('the admin school page panel and the Schools reminder render without data', () => {
    expect(wrap(<StudentPhotoBatchesPanel schoolId="s1" schoolName="Demo School" />)).toContain('Student photos sent as a ZIP')
    expect(wrap(<PendingPhotoBatchesBanner />)).toBe('')
  })
})
