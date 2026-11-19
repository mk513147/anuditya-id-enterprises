/**
 * Minimal, well-formed image files for tests (no real pixels needed): the structure a metadata stripper or a parser
 * expects, with `payload` as the image data, so different payloads give different checksums.
 */
const bytesOf = (p: string | Uint8Array | number[]) => (typeof p === 'string' ? new TextEncoder().encode(p) : Uint8Array.from(p))
const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0))

export const JFIF_APP0 = [0xff, 0xe0, 0x00, 0x10, ...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]
export const SOS = [0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]

export function jpegFile(payload: string | Uint8Array | number[] = 'x', segments: number[][] = []): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, ...JFIF_APP0, ...segments.flat(), ...SOS, ...bytesOf(payload), 0xff, 0xd9])
}

export const pngChunk = (type: string, data: number[] = []) => [...be32(data.length), ...ascii(type), ...data, 0, 0, 0, 0]
export function pngFile(payload: string | Uint8Array | number[] = 'x', extraChunks: number[][] = []): Uint8Array {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...pngChunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]),
    ...extraChunks.flat(), ...pngChunk('IDAT', [...bytesOf(payload)]), ...pngChunk('IEND')])
}

export const webpChunk = (fourcc: string, data: number[]) => [...ascii(fourcc), ...le32(data.length), ...data, ...(data.length & 1 ? [0] : [])]
export function webpFile(payload: string | Uint8Array | number[] = 'x', extraChunks: number[][] = []): Uint8Array {
  const body = [...ascii('WEBP'), ...extraChunks.flat(), ...webpChunk('VP8L', [...bytesOf(payload)])]
  return Uint8Array.from([...ascii('RIFF'), ...le32(body.length), ...body])
}
