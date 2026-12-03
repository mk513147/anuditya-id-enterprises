import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TurnstileWidget } from '@/components/shared/TurnstileWidget'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DataTable } from '@/components/admin/DataTable'
import { SingleImagePicker } from '@/components/shared/SingleImagePicker'
import { FeedbackForm } from '@/features/feedback/FeedbackForm'
import { TestimonialCard } from '@/features/feedback/TestimonialCard'
import { FeedbackDetails } from '@/features/feedback/admin/FeedbackDetailDialog'
import { feedbackColumns } from '@/features/feedback/admin/feedbackColumns'
import { ServiceCard } from '@/features/services/ServiceCard'
import { serviceColumns } from '@/features/services/admin/serviceColumns'
import { DRAFT_DESCRIPTION, draftServiceInput, numberedTitle, titleFromFileName } from '@/features/services/admin/serviceZipImport'
import { QuoteContext } from '@/features/quote/quoteContext'
import type { Feedback, Service } from '@/types'
import { feedbackSchema } from '@/validations/feedback'
import { serviceInputSchema } from '@/validations/service'

const service = (over: Partial<Service> = {}): Service => ({
  id: 's1', slug: 's1', title: 'ID Cards', tagline: 'Student', category: 'id-cards', description: 'Student identity cards.', icon: 'id-card', enabled: true, order: 1, ...over,
})
const feedback = (over: Partial<Feedback> = {}): Feedback => ({
  id: 'f1', name: 'Asha Teacher', rating: 5, message: 'Very good ID cards, thank you.', status: 'approved', createdAt: '2026-11-01T10:00:00Z', ...over,
})
const card = (s: Service) =>
  renderToStaticMarkup(<QuoteContext.Provider value={{ openQuote: () => undefined } as never}><ServiceCard service={s} /></QuoteContext.Provider>)
const imgSrcs = (html: string) => [...html.matchAll(/<img[^>]*src="([^"]*)"/g)].map((m) => m[1])
const UPLOADED = { url: 'https://signed.invalid/a', originalName: 'School Banner.jpg', mimeType: 'image/jpeg' as const, sizeBytes: 2048, uploadedAt: '2026-11-01T10:00:00Z' }

describe('public display: uploaded image, link, or nothing (backwards compatible)', () => {
  it('service card: the uploaded image wins; a link-only service still shows its link; no image shows the placeholder', () => {
    expect(imgSrcs(card(service({ image: 'https://example.invalid/old.jpg', uploadedImage: UPLOADED })))).toEqual(['https://signed.invalid/a'])
    const linkOnly = card(service({ image: 'https://example.invalid/old.jpg' }))
    expect(imgSrcs(linkOnly)).toEqual(['https://example.invalid/old.jpg'])
    expect(linkOnly).toMatch(/referrerpolicy="no-referrer"/i)
    expect(imgSrcs(card(service()))).toEqual([])
  })

  it('testimonial card: shows an approved UPLOADED photo only; an old external link is never rendered (SR-04)', () => {
    expect(imgSrcs(renderToStaticMarkup(<TestimonialCard feedback={feedback({ uploadedImage: UPLOADED })} />))).toEqual(['https://signed.invalid/a'])
    const legacy = renderToStaticMarkup(<TestimonialCard feedback={feedback({ legacyImageLink: 'https://tracker.invalid/b.jpg' })} />)
    expect(imgSrcs(legacy)).toEqual([])
    expect(legacy).not.toContain('tracker.invalid')
    expect(imgSrcs(renderToStaticMarkup(<TestimonialCard feedback={feedback()} />))).toEqual([])
  })
})

describe('admin lists and details', () => {
  it('service and feedback lists say where the image comes from', () => {
    const s = renderToStaticMarkup(<DataTable caption="S" columns={serviceColumns(() => undefined)} rows={[service({ uploadedImage: UPLOADED }), service({ id: 's2', image: 'https://x.invalid/a.jpg' }), service({ id: 's3' })]} rowKey={(r) => r.id} />)
    expect(s).toMatch(/Uploaded[\s\S]*Linked[\s\S]*Placeholder/)
    const f = renderToStaticMarkup(<DataTable caption="F" columns={feedbackColumns(() => undefined)} rows={[feedback({ uploadedImage: UPLOADED }), feedback({ id: 'f2', legacyImageLink: 'https://x.invalid/b.jpg' }), feedback({ id: 'f3' })]} rowKey={(r) => r.id} />)
    expect(f).toMatch(/Uploaded[\s\S]*Old link \(not shown\)[\s\S]*None/)
  })

  it('feedback details: uploaded photo with original name, size, download and its public visibility', () => {
    const pending = renderToStaticMarkup(<FeedbackDetails feedback={feedback({ status: 'pending', uploadedImage: UPLOADED })} />)
    expect(pending).toContain('School Banner.jpg')
    expect(pending).toContain('2 KB')
    expect(pending).toContain('Private: not shown on the website unless approved.')
    expect(pending).toMatch(/Download/)
    expect(renderToStaticMarkup(<FeedbackDetails feedback={feedback({ uploadedImage: UPLOADED })} />)).toContain('Shown on the website (approved).')
  })

  it('an old visitor image LINK is shown to the administrator as text only and never loaded (SR-04)', () => {
    const html = renderToStaticMarkup(<FeedbackDetails feedback={feedback({ status: 'pending', legacyImageLink: 'https://tracker.invalid/pixel.jpg' })} />)
    expect(imgSrcs(html)).toEqual([])
    expect(html).toContain('data-testid="legacy-image-link"')
    expect(html).not.toContain('Load preview')
    expect(renderToStaticMarkup(<FeedbackDetails feedback={feedback()} />)).not.toContain('data-testid="feedback-image"')
  })
})

describe('image picker and forms', () => {
  it('the picker is a labelled file input (JPEG / PNG / WebP) plus a keyboard-usable drop button; a current image shows name, size, Replace, Remove', () => {
    const empty = renderToStaticMarkup(<SingleImagePicker id="x" file={null} onChange={() => undefined} onError={() => undefined} />)
    expect(empty).toMatch(/<input[^>]*type="file"[^>]*accept=".jpg,.jpeg,.png,.webp,image\/jpeg,image\/png,image\/webp"/)
    expect(empty).toContain('aria-label="Choose an image file"')
    expect(empty).toMatch(/<button type="button"[^>]*>[\s\S]*Choose an image or drop it here/)
    expect(empty).toContain('up to 5 MB')
    const current = renderToStaticMarkup(<SingleImagePicker id="x" file={null} onChange={() => undefined} onError={() => undefined} current={{ url: 'https://signed.invalid/a', name: 'School Banner.jpg', sizeBytes: 2048 }} />)
    expect(current).toContain('School Banner.jpg')
    expect(current).toContain('aria-label="Replace the image"')
    expect(current).toContain('aria-label="Remove the image"')
  })

  it('the public feedback form offers only No photo / Upload photo (no image link, SR-04), with No photo selected first', () => {
    const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><FeedbackForm onSubmitted={() => undefined} /></QueryClientProvider>)
    expect(html).toMatch(/No photo[\s\S]*Upload photo/)
    expect(html).not.toMatch(/Image link|type="url"|fb-image-url/)
    const none = html.match(/<input type="radio"[^>]*name="fb-image-mode"[^>]*value="none"[^>]*>/)?.[0] ?? ''
    expect(none).toContain('checked=""')
    expect(html).not.toContain('type="file"') // nothing to upload unless the visitor chooses it
    // Demo data: no security check is shown (nothing is sent anywhere).
    expect(html).not.toContain('data-testid="turnstile"')
  })

  it('the feedback schema has no image-link field: a link sent anyway is dropped, never passed on', () => {
    const base = { name: 'Asha', organization: '', rating: 5, message: 'Very good work indeed.' }
    expect(feedbackSchema.safeParse({ ...base }).success).toBe(true)
    const parsed = feedbackSchema.safeParse({ ...base, imageUrl: 'https://example.invalid/a.jpg' })
    expect(parsed.success && JSON.stringify(parsed.data)).not.toContain('example.invalid')
  })
})

describe('the anti-abuse check (Turnstile) on public forms', () => {
  const noop = () => undefined
  it('live data without a site key: the form says submissions are unavailable (fails closed)', () => {
    const html = renderToStaticMarkup(<TurnstileWidget siteKey={undefined} action="feedback" onToken={noop} onError={noop} handleRef={{ current: null }} />)
    expect(html).toContain('data-testid="turnstile-not-configured"')
    expect(html).toContain('role="alert"')
  })

  it('with a site key: a container for the widget, and the check error when there is one; no secret anywhere', () => {
    const html = renderToStaticMarkup(<TurnstileWidget siteKey="1x00000000000000000000AA" action="feedback" onToken={noop} onError={noop} handleRef={{ current: null }} error="Please complete the security check above the button." />)
    expect(html).toContain('data-testid="turnstile"')
    expect(html).toContain('Please complete the security check above the button.')
    expect(html).not.toMatch(/secret/i)
  })
})

describe('services from a ZIP: drafts named after their files', () => {
  it('derives a valid service name from a file name', () => {
    expect(titleFromFileName('School_ID-cards 2026.jpg')).toBe('School ID cards 2026')
    expect(titleFromFileName('ab.png')).toBe('Service ab')
    expect(titleFromFileName('विद्यालय फोटो.webp')).toBe('विद्यालय फोटो')
    expect(titleFromFileName(`${'x'.repeat(80)}.jpg`)).toHaveLength(60)
    expect(numberedTitle('Banner', 1)).toBe('Banner')
    expect(numberedTitle('Banner', 2)).toBe('Banner (2)')
    expect(numberedTitle('x'.repeat(60), 3)).toHaveLength(60)
  })

  it('a draft is DISABLED (never public) and passes the normal service rules', () => {
    const draft = draftServiceInput(titleFromFileName('Annual Function.jpg'), 'school-materials', 'school')
    expect(draft).toMatchObject({ enabled: false, description: DRAFT_DESCRIPTION })
    expect(draft.image).toBeUndefined()
    expect(serviceInputSchema.safeParse(draft).success).toBe(true)
  })
})
