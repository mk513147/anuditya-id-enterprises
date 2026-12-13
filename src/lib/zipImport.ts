import { hasUnsafeNameChars } from '@/lib/fileNames'
import { inspectImage } from '@/validations/schoolImage'

/**
 * Safe reading of an image ZIP in the browser (nothing is extracted to disk, nothing in the archive is executed or shown
 * before it has passed the image checks).
 *
 * The archive is never loaded into memory as a whole: only its directory, then one entry at a time, is read from the
 * file (Blob.slice), so a ZIP of 500 photos (up to about 1.5 GB) can be read on an ordinary computer or phone.
 *
 * The archive is read from its central directory, so every entry's flags, declared sizes and name are known BEFORE
 * anything is decompressed. Each entry is then inflated with the platform's DecompressionStream while the real bytes are
 * counted (declared sizes are never trusted), its CRC-32 is verified, and the result must pass the same image checks as a
 * single upload (real JPEG / PNG / WebP bytes, a decodable image, metadata removed).
 *
 * Refused outright: not a ZIP, ZIP64 / multi-disk, encrypted entries, more than `maxImages` images, a total or a ratio
 * that looks like a ZIP bomb. Reported and skipped: folders and system files, non-images, unsafe paths (absolute, `..`,
 * drive letters, control characters), duplicate file names, unsupported compression, oversize, corrupt or invalid images.
 */
export const ZIP_LIMITS = {
  maxArchiveBytes: 50 * 1024 * 1024,
  maxImages: 50,
  maxImageBytes: 5 * 1024 * 1024,
  maxTotalBytes: 200 * 1024 * 1024,
  maxEntries: 1000,
  /** Uncompressed / compressed. Photos barely compress; a much higher ratio is a decompression bomb. */
  maxRatio: 100,
}
export type ZipLimits = typeof ZIP_LIMITS

export interface ZipImage {
  /** The file name as it will be stored (the entry's base name, as written in the archive). */
  name: string
  /** The checked image, metadata removed. */
  file: File
  sha256: string
}
export interface ZipSkipped {
  name: string
  reason: string
}
export interface ZipReadResult {
  images: ZipImage[]
  skipped: ZipSkipped[]
}

/** The check every image must pass (and the cleaned / compressed bytes to keep). Default: the school-image check. */
export type ZipImageInspector = (file: File) => Promise<{ ok: true; data: Blob; mime: string; sha256: string } | { ok: false; message: string }>

const inspectSchoolImage: ZipImageInspector = async (file) => {
  const r = await inspectImage(file)
  return r.ok ? { ok: true, data: r.data, mime: r.type.mime, sha256: r.sha256 } : r
}

const megabytes = (bytes: number) => (bytes >= 1024 * 1024 * 1024 ? `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '')} GB` : `${Math.round(bytes / (1024 * 1024))} MB`)

async function readSlice(archive: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await archive.slice(start, end).arrayBuffer())
}

export class ZipImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ZipImportError'
  }
}

const IMAGE_EXT = /\.(jpe?g|png|webp)$/i
/** Windows-reserved characters; control and bidi characters are checked by hasUnsafeNameChars. */
const RESERVED_CHARS = /[<>:"|?*]/

// ---------------------------------------------------------------------------------------------------- CRC-32
const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

// ---------------------------------------------------------------------------------------------------- directory
interface Entry {
  rawName: string
  flags: number
  method: number
  crc: number
  compressedSize: number
  size: number
  localOffset: number
}

function decodeName(raw: Uint8Array, flags: number, extra: Uint8Array): string {
  // Info-ZIP Unicode Path extra field (0x7075): the UTF-8 name, used by archivers that do not set the UTF-8 flag.
  for (let i = 0; i + 4 <= extra.length; ) {
    const id = extra[i] | (extra[i + 1] << 8)
    const len = extra[i + 2] | (extra[i + 3] << 8)
    if (id === 0x7075 && len >= 5 && extra[i + 4] === 1 && i + 4 + len <= extra.length) {
      return new TextDecoder('utf-8').decode(extra.subarray(i + 9, i + 4 + len))
    }
    i += 4 + len
  }
  if (flags & 0x800) return new TextDecoder('utf-8').decode(raw)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw)
  } catch {
    return new TextDecoder('latin1').decode(raw) // legacy archives: close enough for a report; such names are rare
  }
}

async function readDirectory(archive: Blob, limits: ZipLimits): Promise<Entry[]> {
  // The end-of-directory record is in the last 22 bytes plus an optional comment of at most 65535 bytes.
  const tailStart = Math.max(0, archive.size - 22 - 65535)
  const tail = await readSlice(archive, tailStart, archive.size)
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new ZipImportError('This file is not a valid ZIP archive (or it is damaged).')
  const disk = tv.getUint16(eocd + 4, true)
  const cdDisk = tv.getUint16(eocd + 6, true)
  const count = tv.getUint16(eocd + 10, true)
  const cdSize = tv.getUint32(eocd + 12, true)
  const cdOffset = tv.getUint32(eocd + 16, true)
  if (disk !== 0 || cdDisk !== 0) throw new ZipImportError('Multi-part ZIP archives are not supported.')
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new ZipImportError('ZIP64 archives are not supported. Please create a standard ZIP.')
  if (count === 0) throw new ZipImportError('This ZIP archive is empty.')
  if (count > limits.maxEntries) throw new ZipImportError(`This ZIP archive has too many entries (${count}).`)
  if (cdOffset + cdSize > tailStart + eocd) throw new ZipImportError('This ZIP archive is damaged (its directory is out of range).')
  const b = await readSlice(archive, cdOffset, cdOffset + cdSize)
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const entries: Entry[] = []
  let p = 0
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) throw new ZipImportError('This ZIP archive is damaged (bad directory entry).')
    const nameLen = dv.getUint16(p + 28, true)
    const extraLen = dv.getUint16(p + 30, true)
    const commentLen = dv.getUint16(p + 32, true)
    if (p + 46 + nameLen + extraLen + commentLen > b.length) throw new ZipImportError('This ZIP archive is damaged (bad directory entry).')
    const flags = dv.getUint16(p + 8, true)
    const compressedSize = dv.getUint32(p + 20, true)
    const size = dv.getUint32(p + 24, true)
    const localOffset = dv.getUint32(p + 42, true)
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new ZipImportError('ZIP64 archives are not supported. Please create a standard ZIP.')
    entries.push({
      rawName: decodeName(b.subarray(p + 46, p + 46 + nameLen), flags, b.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen)),
      flags,
      method: dv.getUint16(p + 10, true),
      crc: dv.getUint32(p + 16, true),
      compressedSize,
      size,
      localOffset,
    })
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

/** Classifies an entry's path. Returns the base name to use, or a reason it is not imported. */
export function checkEntryPath(rawName: string): { name: string } | { ignore: string } | { reject: string } {
  const path = rawName.replace(/\\/g, '/')
  if (path.endsWith('/')) return { ignore: 'folder' }
  if (/^\//.test(path) || /^[a-zA-Z]:/.test(path)) return { reject: 'absolute path' }
  const parts = path.split('/')
  if (parts.some((s) => s === '..' || s === '.')) return { reject: 'path leaves the archive (../)' }
  if (parts.some((s) => s === '')) return { reject: 'invalid path' }
  if (parts.some((s) => RESERVED_CHARS.test(s) || hasUnsafeNameChars(s))) return { reject: 'unsafe characters in the name' }
  if (parts[0] === '__MACOSX' || parts.some((s) => s.startsWith('.'))) return { ignore: 'system file' }
  const name = parts[parts.length - 1]
  if (name.length > 255) return { reject: 'name too long' }
  return { name }
}

// ---------------------------------------------------------------------------------------------------- inflate
async function inflate(data: Uint8Array, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      if (signal?.aborted) throw new DOMException('Import cancelled', 'AbortError')
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > maxBytes) throw new ZipImportError('An entry expands far beyond its declared size. The archive was refused as unsafe.')
      chunks.push(value)
    }
  } finally {
    reader.cancel().catch(() => undefined)
  }
  const out = new Uint8Array(total)
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.length
  }
  return out
}

// ---------------------------------------------------------------------------------------------------- read
export async function readImageZip(
  archive: File,
  {
    signal,
    onProgress = () => {},
    limits = ZIP_LIMITS,
    inspect = inspectSchoolImage,
    imageExt = IMAGE_EXT,
    imageKinds = 'JPEG, PNG or WebP',
  }: {
    signal?: AbortSignal
    onProgress?: (p: { done: number; total: number }) => void
    limits?: ZipLimits
    inspect?: ZipImageInspector
    /** File names that count as images (others are skipped and listed). */
    imageExt?: RegExp
    /** For the "not an image" reason, e.g. 'JPG or PNG'. */
    imageKinds?: string
  } = {},
): Promise<ZipReadResult> {
  if (!/\.zip$/i.test(archive.name)) throw new ZipImportError('Please choose a .zip file.')
  if (archive.size === 0) throw new ZipImportError('This ZIP archive is empty.')
  if (archive.size > limits.maxArchiveBytes) throw new ZipImportError(`The archive is larger than ${megabytes(limits.maxArchiveBytes)}.`)
  const head = await readSlice(archive, 0, 4)
  if (!(head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05))) throw new ZipImportError('This file is not a valid ZIP archive.')
  const entries = await readDirectory(archive, limits)
  if (entries.some((e) => e.flags & 0x1)) throw new ZipImportError('This ZIP archive is encrypted (password protected). Please use an archive without a password.')

  const skipped: ZipSkipped[] = []
  const candidates: { entry: Entry; name: string }[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const path = checkEntryPath(entry.rawName)
    if ('ignore' in path) {
      if (path.ignore !== 'folder') skipped.push({ name: entry.rawName, reason: `Ignored (${path.ignore})` })
      continue
    }
    if ('reject' in path) {
      skipped.push({ name: entry.rawName, reason: `Not imported: ${path.reject}` })
      continue
    }
    if (!imageExt.test(path.name)) {
      skipped.push({ name: path.name, reason: `Not an image (only ${imageKinds})` })
      continue
    }
    // The same file name in different folders (e.g. class-a/photo.jpg and class-b/photo.jpg) is allowed: each image
    // becomes its own record with its own name. The exact same entry path twice is a malformed archive: skipped.
    if (seen.has(entry.rawName)) {
      skipped.push({ name: entry.rawName, reason: 'Listed twice in the archive (the first one is used)' })
      continue
    }
    seen.add(entry.rawName)
    if (entry.method !== 0 && entry.method !== 8) {
      skipped.push({ name: path.name, reason: 'Unsupported compression method' })
      continue
    }
    if (entry.size > limits.maxImageBytes) {
      skipped.push({ name: path.name, reason: `Larger than ${megabytes(limits.maxImageBytes)}` })
      continue
    }
    candidates.push({ entry, name: path.name })
  }
  if (candidates.length > limits.maxImages) throw new ZipImportError(`The archive has ${candidates.length} images; at most ${limits.maxImages} can be imported at once.`)
  const declaredTotal = candidates.reduce((n, c) => n + c.entry.size, 0)
  if (declaredTotal > limits.maxTotalBytes) throw new ZipImportError('The images in this archive are too large in total.')
  for (const { entry } of candidates) {
    if (entry.size / Math.max(1, entry.compressedSize) > limits.maxRatio) throw new ZipImportError('This archive is compressed suspiciously well (a possible "ZIP bomb") and was refused.')
  }

  const images: ZipImage[] = []
  const hashes = new Map<string, string>()
  let done = 0
  onProgress({ done, total: candidates.length })
  for (const { entry, name } of candidates) {
    if (signal?.aborted) throw new DOMException('Import cancelled', 'AbortError')
    try {
      const lo = entry.localOffset
      if (lo + 30 > archive.size) throw new Error('bad local header')
      const header = await readSlice(archive, lo, lo + 30)
      const hv = new DataView(header.buffer, header.byteOffset, header.byteLength)
      if (hv.getUint32(0, true) !== 0x04034b50) throw new Error('bad local header')
      const start = lo + 30 + hv.getUint16(26, true) + hv.getUint16(28, true)
      if (start + entry.compressedSize > archive.size) throw new Error('entry out of range')
      const raw = await readSlice(archive, start, start + entry.compressedSize)
      // Never more than the smaller of the declared size and the per-image limit (a lying header cannot expand further).
      const bytes = entry.method === 0 ? raw.slice() : await inflate(raw, Math.min(entry.size, limits.maxImageBytes), signal)
      if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw new Error('checksum mismatch')
      const check = await inspect(new File([bytes as BlobPart], name))
      if (!check.ok) {
        skipped.push({ name, reason: check.message })
      } else if (hashes.has(check.sha256)) {
        skipped.push({ name, reason: `Same picture as ${hashes.get(check.sha256)}` })
      } else {
        hashes.set(check.sha256, name)
        // A distinct timestamp per image keeps two images with the same name apart in the upload list.
        images.push({ name, file: new File([check.data], name, { type: check.mime, lastModified: Date.now() + images.length }), sha256: check.sha256 })
      }
    } catch (e) {
      if (e instanceof ZipImportError || (e instanceof DOMException && e.name === 'AbortError')) throw e
      skipped.push({ name, reason: 'Damaged entry (it could not be read correctly)' })
    }
    onProgress({ done: ++done, total: candidates.length })
  }
  return { images, skipped }
}
