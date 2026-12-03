import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { StudentPhoto } from './StudentPhoto'

const caption = (html: string) => html.match(/<figcaption[^>]*data-testid="photo-original-name"[^>]*>(.*?)<\/figcaption>/)?.[1] ?? ''
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

describe('admin student page: the photo\'s original file name', () => {
  it('shows the name exactly as uploaded, next to the photo', () => {
    const html = renderToStaticMarkup(<StudentPhoto studentName="Mohit Kumar" photoUrl="blob:x" originalName="Mohit Kumar.jpg" />)
    expect(text(caption(html))).toBe('Original filename Mohit Kumar.jpg')
    expect(html).toContain('alt="Photo of Mohit Kumar"')
  })

  it('keeps Unicode, capitals and the extension; a long name wraps and is clamped with the full name on hover', () => {
    const name = 'प्रिया सिंह - Class 6 B - Annual Photo Session 2026 (final, retouched).PNG'
    const html = renderToStaticMarkup(<StudentPhoto studentName="Priya" photoUrl="blob:x" originalName={name} />)
    expect(text(caption(html))).toBe(`Original filename ${name}`)
    expect(html).toContain(`title="${name}"`)
    expect(html).toMatch(/class="[^"]*line-clamp-2[^"]*\[overflow-wrap:anywhere\]/)
  })

  it('a name is text only: markup in it is escaped, never rendered, and it is never a link', () => {
    const html = renderToStaticMarkup(<StudentPhoto studentName="X" photoUrl="blob:x" originalName={'"><img src=x onerror=alert(1)>.jpg'} />)
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;.jpg')
    expect(caption(html)).not.toContain('<a ')
  })

  it('older records without a recorded name show "Filename unavailable"', () => {
    const html = renderToStaticMarkup(<StudentPhoto studentName="Old" photoUrl="blob:x" />)
    expect(text(caption(html))).toBe('Original filename Filename unavailable')
  })

  it('no photo: the placeholder, and no file-name caption', () => {
    const html = renderToStaticMarkup(<StudentPhoto studentName="None" originalName="ignored.jpg" />)
    expect(html).toContain('No photo on file')
    expect(html).not.toContain('photo-original-name')
  })
})
