import { hasUnsafeNameChars } from '@/lib/fileNames'
import { inspectImage, type ImageCheck } from '@/validations/schoolImage'
import { RepositoryError } from './errors'

/**
 * The one check for service and feedback images, used by the live and the demo repositories alike: a safe original file
 * name, then the full image check (real JPEG / PNG / WebP bytes, decodable, at most 5 MB, metadata removed).
 */
/** Full image check plus the name rule; throws invalid_input with a message for the `image` field. */
export async function checkedContentImage(file: File): Promise<Extract<ImageCheck, { ok: true }>> {
  if (hasUnsafeNameChars(file.name) || file.name === '.' || file.name === '..') {
    throw new RepositoryError('invalid_input', 'Please rename this file (its name has unusual characters).', undefined, { image: 'Please rename this file (its name has unusual characters).' })
  }
  const check = await inspectImage(file)
  if (!check.ok) throw new RepositoryError('invalid_input', check.message, undefined, { image: check.message })
  return check
}

