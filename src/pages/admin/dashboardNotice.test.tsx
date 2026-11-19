import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { UnregisteredUploadsNotice } from './AdminDashboardPage'

describe('unregistered uploads notice (F-08)', () => {
  it('shows the total and each bucket, and says nothing is deleted automatically', () => {
    const html = renderToStaticMarkup(<UnregisteredUploadsNotice counts={{ total: 4, studentPhotos: 1, schoolFiles: 0, schoolImages: 3 }} />)
    expect(html).toContain('4 uploads not linked to any record')
    expect(html).toContain('1 student photo · 0 school files · 3 school images')
    expect(html).toContain('nothing is deleted automatically')
  })

  it('an older database without per-bucket figures shows the total only (no invented split)', () => {
    const html = renderToStaticMarkup(<UnregisteredUploadsNotice counts={{ total: 1, studentPhotos: null, schoolFiles: null, schoolImages: null }} />)
    expect(html).toContain('1 upload not linked to any record</strong>.')
    expect(html).not.toMatch(/photo|school file|school image/)
  })
})
