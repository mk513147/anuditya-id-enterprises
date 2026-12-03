import { exportDate } from '@/lib/download'
import { forEachLimit } from '@/lib/concurrency'
import { isUnsafeNameChar } from '@/lib/fileNames'
import { sniffImage } from '@/validations/imageSignature'

/**
 * Builds a ZIP of images (and, for the Files page, school data files) under their ORIGINAL file names (as uploaded), for
 * the administrator. Items may be placed in folders (e.g. "Data files", "School images/<school>").
 *
 * - Names are kept exactly (spaces, Unicode, ordinary punctuation), except what a file system cannot hold safely: path
 *   separators, control / bidirectional-override characters and the Windows-reserved characters < > : " | ? * are
 *   replaced with "_", trailing dots / spaces are trimmed. Every change is reported.
 * - An image's extension always matches its real type (checked from the bytes). A data file keeps the extension of its
 *   recorded type (.xlsx / .xls / .csv).
 * - Two different images with the same name: the first keeps it, later ones become "name (2).ext", "name (3).ext"…
 *   (case-insensitive, as on Windows and macOS). Nothing is ever overwritten. The mapping is reported and in README.txt.
 * - Downloads run a few at a time, can be cancelled, and stop at the size limit. Missing and failed images are reported.
 * - README.txt never contains links, storage paths or record ids.
 */
export const IMAGE_EXPORT_LIMITS = { maxImages: 200, maxBytes: 400 * 1024 * 1024, concurrency: 4 }

export type DataFileType = 'xlsx' | 'xls' | 'csv'

export interface ImageExportItem {
  /** Original file name as uploaded. */
  originalName: string
  /** Folder inside the ZIP (path segments separated by "/"; each is made safe). Default: the top level. */
  folder?: string
  /** Set for a school data file (not an image): its recorded type, which decides the extension. */
  dataType?: DataFileType
  /** Resolves the image bytes; null when the image no longer exists. */
  download: (signal?: AbortSignal) => Promise<Blob | null>
}

export interface ImageExportReport {
  included: { originalName: string; fileName: string }[]
  renamed: { originalName: string; fileName: string; reason: string }[]
  missing: string[]
  failed: { originalName: string; reason: string }[]
}

export class ImageExportTooLarge extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImageExportTooLarge'
  }
}

const EXT = { 'image/jpeg': ['jpg', 'jpeg'], 'image/png': ['png'], 'image/webp': ['webp'] } as const
const RESERVED = /[<>:"|?*/\\]/g

/** A safe ZIP entry name for an original file name and the image's real type. Pure; exported for tests. */
export function safeEntryName(originalName: string, mime: keyof typeof EXT): { name: string; reason?: string } {
  return safeName(originalName, EXT[mime], 'image')
}

/** A safe ZIP entry name for a school data file of the recorded type. */
export function safeDataFileName(originalName: string, type: DataFileType): { name: string; reason?: string } {
  return safeName(originalName, [type], 'file')
}

/** Joins folder names into a ZIP folder path; a "/" or "\\" INSIDE a name (e.g. a school name) never creates a sub-folder. */
export function folderPath(...names: string[]): string {
  return names.map((n) => n.replace(/[/\\]/g, '_')).join('/')
}

/** A folder path whose every segment is a safe name (separators inside a segment are replaced). */
export function safeFolder(folder: string): string {
  return folder
    .split('/')
    .map((seg) => [...seg.normalize('NFC')].map((ch) => (isUnsafeNameChar(ch) ? '_' : ch)).join('').replace(RESERVED, '_').replace(/[. ]+$/, '').trim().slice(0, 100))
    .filter((seg) => seg && !/^[._ ]*$/.test(seg))
    .join('/')
}

function safeName(originalName: string, exts: readonly string[], fallback: string): { name: string; reason?: string } {
  const reasons: string[] = []
  let name = originalName.normalize('NFC')
  const cleaned = [...name].map((ch) => (isUnsafeNameChar(ch) ? '_' : ch)).join('').replace(RESERVED, '_')
  if (cleaned !== name) reasons.push('characters a file system cannot store were replaced with _')
  name = cleaned.replace(/[. ]+$/, '')
  if (!name || /^[._ ]*$/.test(name)) {
    name = fallback
    reasons.push('the original name was empty or unusable')
  }
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  if (!exts.includes(ext)) {
    name = `${name}.${exts[0]}`
    reasons.push(`the extension was set to .${exts[0]} to match the ${fallback === 'image' ? 'image' : 'file type'}`)
  }
  if (name.length > 200) {
    const e = name.slice(name.lastIndexOf('.'))
    name = name.slice(0, 200 - e.length) + e
    reasons.push('the name was shortened to 200 characters')
  }
  return { name, reason: reasons.length ? reasons.join('; ') : undefined }
}

/** Gives every name a unique (case-insensitive) spelling: the first keeps it, later ones get " (2)", " (3)"… */
function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name.toLowerCase())) return name
  const dot = name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})${ext}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
}

export function exportReadme(title: string, report: ImageExportReport, now: Date): string {
  const lines = [
    title,
    `Created: ${exportDate(now)}`,
    '',
    'File names are the original names the files had when they were uploaded.',
    `Files included: ${report.included.length}`,
  ]
  if (report.renamed.length) {
    lines.push('', 'Names that had to be adjusted (original name -> name in this ZIP):')
    for (const r of report.renamed) lines.push(`  ${r.originalName} -> ${r.fileName}   (${r.reason})`)
  }
  if (report.missing.length || report.failed.length) {
    lines.push('', 'Not included:')
    for (const m of report.missing) lines.push(`  ${m}: no stored copy exists`)
    for (const f of report.failed) lines.push(`  ${f.originalName}: ${f.reason}`)
  }
  return lines.join('\r\n') + '\r\n'
}

export async function buildImageZip(
  items: ImageExportItem[],
  {
    title,
    signal,
    onProgress = () => {},
    now = new Date(),
    limits = IMAGE_EXPORT_LIMITS,
  }: { title: string; signal?: AbortSignal; onProgress?: (p: { stage: 'images' | 'archive'; done: number; total: number }) => void; now?: Date; limits?: typeof IMAGE_EXPORT_LIMITS },
): Promise<{ blob: Blob; report: ImageExportReport }> {
  if (items.length === 0) throw new ImageExportTooLarge('There is nothing stored to download for this selection.')
  if (items.length > limits.maxImages) throw new ImageExportTooLarge(`At most ${limits.maxImages} files can be downloaded at once. Narrow the selection.`)
  const { default: JSZip } = await import('jszip')
  const results: ({ kind: 'ok'; bytes: Uint8Array; mime?: keyof typeof EXT } | { kind: 'missing' } | { kind: 'failed'; reason: string } | undefined)[] = new Array(items.length)
  let bytesSoFar = 0
  let tooLarge = false
  let done = 0
  const inner = new AbortController()
  const stop = () => inner.abort()
  signal?.addEventListener('abort', stop)
  onProgress({ stage: 'images', done, total: items.length })
  try {
    await forEachLimit(items, limits.concurrency, async (item, i) => {
      try {
        const blob = await item.download(inner.signal)
        if (!blob) {
          results[i] = { kind: 'missing' }
        } else {
          bytesSoFar += blob.size
          if (bytesSoFar > limits.maxBytes) {
            tooLarge = true
            inner.abort() // stop the remaining downloads at once
            return
          }
          const bytes = new Uint8Array(await blob.arrayBuffer())
          if (item.dataType) {
            results[i] = { kind: 'ok', bytes }
          } else {
            const type = sniffImage(bytes.subarray(0, 16))
            results[i] = type ? { kind: 'ok', bytes, mime: type.mime } : { kind: 'failed', reason: 'the stored file is not a JPEG, PNG or WebP image' }
          }
        }
      } catch {
        if (!inner.signal.aborted) results[i] = { kind: 'failed', reason: 'it could not be downloaded' }
      }
      onProgress({ stage: 'images', done: ++done, total: items.length })
    }, inner.signal)
  } finally {
    signal?.removeEventListener('abort', stop)
  }
  if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError')
  if (tooLarge) throw new ImageExportTooLarge(`The files are larger than ${limits.maxBytes / (1024 * 1024)} MB in total. Narrow the selection and download in parts.`)

  const zip = new JSZip()
  const report: ImageExportReport = { included: [], renamed: [], missing: [], failed: [] }
  const taken = new Set<string>(['readme.txt'])
  items.forEach((item, i) => {
    const r = results[i]
    if (!r || r.kind === 'failed') return void report.failed.push({ originalName: item.originalName, reason: r?.reason ?? 'it could not be downloaded' })
    if (r.kind === 'missing') return void report.missing.push(item.originalName)
    const safe = item.dataType ? safeDataFileName(item.originalName, item.dataType) : safeEntryName(item.originalName, r.mime ?? 'image/jpeg')
    const folder = item.folder ? safeFolder(item.folder) : ''
    const prefix = folder ? `${folder}/` : ''
    const fileName = prefix + uniqueName(safe.name, new Set([...taken].filter((t) => t.startsWith(prefix.toLowerCase())).map((t) => t.slice(prefix.length))))
    taken.add(fileName.toLowerCase())
    const reason = [safe.reason, fileName !== safe.name ? 'another image already had this name' : undefined].filter(Boolean).join('; ')
    if (fileName !== item.originalName) report.renamed.push({ originalName: item.originalName, fileName, reason: reason || 'normalised' })
    report.included.push({ originalName: item.originalName, fileName })
    zip.file(fileName, r.bytes, { binary: true, compression: item.dataType ? 'DEFLATE' : 'STORE', createFolders: true })
  })
  if (report.included.length === 0) throw new ImageExportTooLarge('None of the files could be downloaded. Please try again.')
  zip.file('README.txt', exportReadme(title, report, now))
  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip', streamFiles: true }, (m: { percent: number }) => {
    if (!signal?.aborted) onProgress({ stage: 'archive', done: Math.round(m.percent), total: 100 })
  })
  if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError') // cancelled while writing: no file
  return { blob, report }
}
