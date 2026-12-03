import type { ServiceCategory, ServiceInput } from '@/types'

/**
 * Creating services from an image ZIP. A service has one image, so each image becomes its own NEW service, created
 * DISABLED (a draft that is never public) with its name taken from the file name; the administrator then completes the
 * details and enables it. Pure helpers, kept apart from the dialog so they can be tested.
 */
export const DRAFT_TAGLINE = 'New service'
export const DRAFT_DESCRIPTION = 'Details to be added before this service is enabled.'

/** "School_ID-cards 2026.jpg" → "School ID cards 2026" (3–60 characters, as the service name rule requires). */
export function titleFromFileName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  const title = base.length >= 3 ? base : `Service ${base || 'image'}`.trim()
  return title.length > 60 ? title.slice(0, 60).trimEnd() : title
}

/** The n-th attempt's name when the plain one is taken: "Name (2)", "Name (3)"… within 60 characters. */
export function numberedTitle(title: string, n: number): string {
  if (n <= 1) return title
  const suffix = ` (${n})`
  return title.slice(0, 60 - suffix.length).trimEnd() + suffix
}

export function draftServiceInput(title: string, category: ServiceCategory, icon: string): ServiceInput {
  return { title, tagline: DRAFT_TAGLINE, category, description: DRAFT_DESCRIPTION, icon, enabled: false }
}
