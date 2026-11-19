import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import fs from 'node:fs'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FeedbackThanks } from '@/features/feedback/FeedbackThanks'
import { FeedbackForm } from '@/features/feedback/FeedbackForm'
import { dataSource } from '@/services'

const SRC = path.resolve(import.meta.dirname, '..')
const read = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf8')

describe('no simulated success (F-23, F-27)', () => {
  it('the quote dialog sends nothing, pretends nothing, and says so', () => {
    const src = read('features/quote/QuoteDialog.tsx')
    expect(src).not.toMatch(/delay\(|toast\.success|mock request|prepared'/)
    expect(src).toContain('not sent yet')
    expect(src).toContain('Nothing has been sent so far')
  })

  it('success screens no longer always say the submission is "temporary demo memory" (only demo mode does)', () => {
    for (const f of ['features/feedback/FeedbackThanks.tsx', 'features/students/components/StudentFormSuccess.tsx', 'features/uploads/components/UploadSuccess.tsx']) {
      expect(read(f), f).not.toMatch(/Prototype notice|demo memory|Demo notice/)
      expect(read(f), f).toContain('DemoSubmissionNotice')
    }
    expect(read('features/uploads/components/SchoolImageSubmissionForm.tsx')).toContain('<DemoSubmissionNotice')
    // The notice appears exactly when the site runs on demo data, and never on a live site.
    const html = renderToStaticMarkup(<FeedbackThanks onAnother={() => undefined} />)
    expect(html.includes('Demo mode — not sent.')).toBe(dataSource === 'mock')
    expect(html).not.toMatch(/temporary demo memory/)
  })
})

describe('consent and confirmation (F-23)', () => {
  it('the feedback form says what is published if the feedback is approved', () => {
    const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><FeedbackForm onSubmitted={() => undefined} /></QueryClientProvider>)
    expect(html).toMatch(/shown publicly on this website with the <strong>name<\/strong>/)
  })

  it('rejecting a school image or a student submission asks for confirmation first', () => {
    const panel = read('features/schools/components/SchoolImagesPanel.tsx')
    expect(panel).toContain('onClick={() => setRejecting(img)}')
    expect(panel).not.toMatch(/onClick=\{\(\) => void decide\(img, 'rejected'\)\}/)
    const student = read('pages/admin/AdminStudentDetailPage.tsx')
    expect(student).toContain('onClick={() => setConfirmReject(true)}')
    expect(student).not.toMatch(/onClick=\{\(\) => void decide\('rejected'\)\}/)
  })

  it('navigation moves focus to the main region on both layouts', () => {
    expect(read('components/shared/ScrollToTop.tsx')).toMatch(/getElementById\(mainId\)\?\.focus\(/)
    expect(read('layouts/AdminLayout.tsx')).toContain('<ScrollToTop mainId="admin-main" />')
    expect(read('layouts/PublicLayout.tsx')).toContain('<ScrollToTop />')
  })
})
