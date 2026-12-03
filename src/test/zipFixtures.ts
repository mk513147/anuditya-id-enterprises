import { crc32 } from '@/lib/zipImport'

/**
 * A minimal ZIP writer for tests, with full control over what goes into the headers (names, flags, declared sizes), so
 * hostile archives (traversal, encryption flag, lying sizes, bombs) can be built exactly.
 */
export interface FixtureEntry {
  name: string
  data?: Uint8Array | string
  method?: 'store' | 'deflate'
  /** Extra general-purpose flags (e.g. 0x1 = encrypted). The UTF-8 flag (0x800) is always set. */
  flags?: number
  /** Overrides the declared uncompressed size (to simulate a lying header). */
  declaredSize?: number
}

const enc = new TextEncoder()
const u16 = (n: number) => [n & 0xff, (n >>> 8) & 0xff]
const u32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export async function buildZip(entries: FixtureEntry[]): Promise<Uint8Array> {
  const locals: number[] = []
  const central: number[] = []
  for (const e of entries) {
    const name = enc.encode(e.name)
    const data = typeof e.data === 'string' ? enc.encode(e.data) : (e.data ?? new Uint8Array())
    const method = e.method === 'deflate' ? 8 : 0
    const body = method === 8 ? await deflate(data) : data
    const flags = 0x800 | (e.flags ?? 0)
    const crc = crc32(data)
    const size = e.declaredSize ?? data.length
    const offset = locals.length
    locals.push(...u32(0x04034b50), ...u16(20), ...u16(flags), ...u16(method), ...u16(0), ...u16(0), ...u32(crc), ...u32(body.length), ...u32(size),
      ...u16(name.length), ...u16(0), ...name, ...body)
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(flags), ...u16(method), ...u16(0), ...u16(0), ...u32(crc), ...u32(body.length), ...u32(size),
      ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...name)
  }
  const eocd = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length), ...u32(central.length), ...u32(locals.length), ...u16(0)]
  return Uint8Array.from([...locals, ...central, ...eocd])
}

export const zipFile = (bytes: Uint8Array, name = 'images.zip') => new File([bytes as BlobPart], name, { type: 'application/zip' })
