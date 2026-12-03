/**
 * Trusted server-side image validation for every uploaded image (audit finding SR-03).
 *
 *   bytes ─► size limits (refused before anything is parsed)
 *         ─► structure check (imageHeader.ts): format from the signature only, complete file, CRCs, dimensions from the
 *            header, not animated, not CMYK
 *         ─► dimension / pixel caps, BEFORE decoding (a small "decompression bomb" is never expanded)
 *         ─► rebuild from an allowlist (imageSanitize.ts): pixel data copied byte for byte; EXIF / GPS / XMP / IPTC /
 *            comments / text chunks / trailing data removed; a validated ICC profile and the orientation tag kept
 *         ─► the REBUILT bytes are structure-checked again and FULLY DECODED with a format-specific decoder
 *            (decoders/decode.ts); the decoded size must equal the header's
 *         ─► SHA-256 of exactly the bytes that will be stored, computed here.
 *
 * Nothing the client says (name, declared type, size, width, height, checksum) is used.
 *
 * Why no re-encoding: Supabase Edge Functions allow 2 s of CPU per request and 256 MB of memory (docs: functions/limits).
 * Decoding a phone photo already takes a large share of that; encoding it again (mozjpeg) costs several times more.
 * Rebuilding the container from an allowlist removes the same metadata and hidden trailing payloads, loses no quality,
 * and the full decode still proves the stored bytes are a genuine, complete image. Browsers shrink large photos before
 * upload (src/lib/imageResize.ts) so normal uploads stay well inside the caps; the caps themselves are enforced here.
 */
import { decodeDimensions, warmDecoders } from './decoders/decode.ts'
import { inspectStructure, type ImageFormat } from './imageHeader.ts'
import { sanitizeImage } from './imageSanitize.ts'

export const MAX_INPUT_BYTES = 5 * 1024 * 1024
/**
 * Longest side and total pixels accepted, sized from measurements (docs/submission-gateway.md, "Measured cost"). Memory
 * is the binding limit: each decoder keeps the WebAssembly memory its largest image needed (at 4.9 MP: JPEG 38 MB, WebP
 * 23 MB, PNG 28 MB), so after all three formats a worker holds ~90 MB plus one transient pixel copy (~19 MB) and the
 * runtime itself — well inside 256 MB. At 8 MP the same sum is ~140 MB + 30 MB, too close. CPU at this cap is ~0.25 s
 * locally (2 s allowed). Browsers shrink photos to fit (src/lib/imageResize.ts) before they are sent.
 */
export const MAX_SIDE = 4096
export const MAX_PIXELS = 5_000_000

export interface ImagePolicy {
  /** Formats this upload may be (student photos: JPEG / PNG only). */
  formats: readonly ImageFormat[]
  /** Largest stored result in bytes (the bucket limit). */
  maxOutputBytes: number
}

export type ImageFailure = 'too_large' | 'empty' | 'not_an_image' | 'format_not_allowed' | 'damaged' | 'animated' | 'unsupported' | 'too_many_pixels' | 'output_too_large'

export type ProcessedImage = {
  ok: true
  data: Uint8Array
  format: ImageFormat
  mime: 'image/jpeg' | 'image/png' | 'image/webp'
  ext: 'jpg' | 'png' | 'webp'
  width: number
  height: number
  sha256: string
}
export type ImageResult = ProcessedImage | { ok: false; reason: ImageFailure }

/** What the visitor or administrator is told (no internals). */
export const IMAGE_FAILURE_MESSAGE: Record<ImageFailure, string> = {
  too_large: 'The image is larger than 5 MB.',
  empty: 'The file is empty.',
  not_an_image: 'This file is not a JPG, PNG or WebP image.',
  format_not_allowed: 'This image type is not accepted here.',
  damaged: 'The image file is damaged or incomplete. Please choose another file.',
  animated: 'Animated images are not accepted. Please choose a still image.',
  unsupported: 'This image uses a format variant that is not supported (for example a CMYK print file). Please save it as a standard RGB JPG or PNG.',
  too_many_pixels: `The image is too large (more than ${MAX_SIDE} pixels on a side or ${MAX_PIXELS / 1_000_000} megapixels). Please resize it and try again.`,
  output_too_large: 'The image file is too large for this upload. Please choose a smaller image.',
}

const MIME = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const
const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp' } as const

/** Compiles the decoders ahead of the first request (optional; they also compile on first use). */
export const warmImagePipeline = warmDecoders

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as unknown as ArrayBuffer)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Validates and cleans one image. Never throws for bad input: returns `{ ok: false, reason }`. */
export async function processImage(input: Uint8Array, policy: ImagePolicy): Promise<ImageResult> {
  if (input.length === 0) return { ok: false, reason: 'empty' }
  if (input.length > MAX_INPUT_BYTES) return { ok: false, reason: 'too_large' }
  const s = inspectStructure(input)
  if (!s.ok) return { ok: false, reason: s.reason === 'no_dimensions' ? 'damaged' : s.reason }
  if (!policy.formats.includes(s.format)) return { ok: false, reason: 'format_not_allowed' }
  if (s.width > MAX_SIDE || s.height > MAX_SIDE || s.width * s.height > MAX_PIXELS) return { ok: false, reason: 'too_many_pixels' }

  const clean = await sanitizeImage(s.format, input)
  if (!clean.ok) return { ok: false, reason: clean.reason }
  // The bytes that will be stored are checked again: same format and size, complete.
  const again = inspectStructure(clean.data)
  if (!again.ok || again.format !== s.format || again.width !== s.width || again.height !== s.height) return { ok: false, reason: 'damaged' }
  // Full decode of the stored bytes: every pixel must decode, to exactly the declared size.
  const decoded = await decodeDimensions(s.format, clean.data)
  if (!decoded || decoded.width !== s.width || decoded.height !== s.height) return { ok: false, reason: 'damaged' }
  if (clean.data.length > policy.maxOutputBytes) return { ok: false, reason: 'output_too_large' }
  return { ok: true, data: clean.data, format: s.format, mime: MIME[s.format], ext: EXT[s.format], width: s.width, height: s.height, sha256: await sha256Hex(clean.data) }
}
