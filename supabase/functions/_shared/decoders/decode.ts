/**
 * Full pixel decode of JPEG / PNG / WebP with pinned WebAssembly decoders (mozjpeg, the squoosh PNG decoder, libwebp;
 * vendored from @jsquash, see vendor.mjs). Used to prove that the bytes the gateway stores are a complete, decodable
 * image of the declared size. The decoded pixels are discarded.
 *
 * - The wasm binaries are embedded (wasm.generated.ts) and checked against their pinned SHA-256 before compilation.
 * - Each module is compiled and instantiated ONCE per worker and reused. A WebAssembly memory only grows, so each
 *   decoder settles at the size its largest image needed (bounded by the pixel cap in image.ts). Measured: a fresh
 *   instance per request left 30–50 MB of garbage per decode and reached ~500 MB before collection; reused instances
 *   stay flat (docs/submission-gateway.md, "Measured cost").
 * - Pure computation: no file system, network, process or Node APIs.
 */
import { DECODER_WASM } from './wasm.generated.ts'
import mozjpegDecFactory from './vendor/mozjpeg_dec.js'
import webpDecFactory from './vendor/webp_dec.js'
import * as squooshPng from './vendor/squoosh_png.js'

export type DecodeFormat = 'jpeg' | 'png' | 'webp'

// The emscripten glue only installs this polyfill on Node and Cloudflare; Supabase's runtime may not provide ImageData.
if (!(globalThis as { ImageData?: unknown }).ImageData) {
  ;(globalThis as { ImageData?: unknown }).ImageData = class ImageData {
    constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {}
  }
}

async function gunzip(b64: string): Promise<Uint8Array> {
  const packed = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')

const compiled = new Map<DecodeFormat, Promise<WebAssembly.Module>>()
/** Compiles one decoder (once per worker), refusing bytes that do not match the pinned checksum. */
export function decoderModule(format: DecodeFormat): Promise<WebAssembly.Module> {
  let p = compiled.get(format)
  if (!p) {
    p = (async () => {
      const entry = DECODER_WASM[format]
      const bytes = await gunzip(entry.gzipBase64)
      if (bytes.length !== entry.bytes || hex(await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer)) !== entry.sha256) {
        throw new Error(`decoder integrity check failed: ${format}`)
      }
      return await WebAssembly.compile(bytes as unknown as ArrayBuffer)
    })()
    p.catch(() => compiled.delete(format)) // a later request may retry
    compiled.set(format, p)
  }
  return p
}

type EmscriptenDecoder = { decode(data: Uint8Array, preserveOrientation?: boolean): { width: number; height: number } | null }
async function emscripten(factory: (opts: unknown) => Promise<EmscriptenDecoder>, module: WebAssembly.Module) {
  return await factory({
    noInitialRun: true,
    instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) => {
      const instance = new WebAssembly.Instance(module, imports)
      done(instance)
      return instance.exports
    },
  })
}

let pngReady: Promise<void> | null = null
const instances = new Map<'jpeg' | 'webp', Promise<EmscriptenDecoder>>()
function decoderInstance(format: 'jpeg' | 'webp', module: WebAssembly.Module): Promise<EmscriptenDecoder> {
  let p = instances.get(format)
  if (!p) {
    p = emscripten((format === 'jpeg' ? mozjpegDecFactory : webpDecFactory) as never, module)
    p.catch(() => instances.delete(format))
    instances.set(format, p)
  }
  return p
}

/** Decodes the whole image. Returns its pixel size, or null when the decoder refuses the data. */
export async function decodeDimensions(format: DecodeFormat, bytes: Uint8Array): Promise<{ width: number; height: number } | null> {
  const module = await decoderModule(format)
  try {
    if (format === 'png') {
      pngReady ??= Promise.resolve().then(() => void squooshPng.initSync(module))
      await pngReady
      const img = squooshPng.decode(bytes) as { width: number; height: number } | undefined
      return img ? { width: img.width, height: img.height } : null
    }
    const decoder = await decoderInstance(format, module)
    // JPEG: the second argument is required by its embind signature; `false` decodes WITHOUT applying the EXIF
    // orientation (verified: `true` rotates), so the size compares directly with the frame header.
    const img = format === 'jpeg' ? decoder.decode(bytes, false) : decoder.decode(bytes)
    return img && img.width > 0 && img.height > 0 ? { width: img.width, height: img.height } : null
  } catch {
    return null
  }
}

/** Compiles every decoder now (to measure or warm up); normally they compile on first use. */
export async function warmDecoders(): Promise<void> {
  await Promise.all((['jpeg', 'png', 'webp'] as const).map(decoderModule))
}
