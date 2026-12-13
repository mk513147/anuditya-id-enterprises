import { describe, expect, it } from 'vitest'
import { scaledSize, shrinkForUpload, UPLOAD_MAX_PIXELS, UPLOAD_MAX_SIDE } from './imageResize'

describe('browser-side shrinking before upload (a convenience; the server enforces its own limits)', () => {
  it('leaves images up to 1600 px on the long side and 2.56 MP untouched', () => {
    expect(UPLOAD_MAX_SIDE).toBe(1600)
    expect(UPLOAD_MAX_PIXELS).toBeLessThan(5_000_000) // below the server cap (supabase/functions/_shared/image.ts)
    expect(scaledSize(1600, 1200)).toBeNull()
    expect(scaledSize(1600, 1600)).toBeNull()
    expect(scaledSize(800, 600)).toBeNull()
    expect(scaledSize(0, 0)).toBeNull()
  })

  it('scales larger images to fit both limits, keeping the aspect ratio', () => {
    expect(scaledSize(4032, 3024)).toEqual({ width: 1600, height: 1200 })
    expect(scaledSize(3024, 4032)).toEqual({ width: 1200, height: 1600 })
    expect(scaledSize(8000, 100)).toEqual({ width: 1600, height: 20 })
    expect(scaledSize(100000, 1)).toEqual({ width: 1600, height: 1 })
    const square = scaledSize(4000, 4000)!
    expect(square.width).toBe(square.height)
    expect(square.width * square.height).toBeLessThanOrEqual(UPLOAD_MAX_PIXELS)
    expect(scaledSize(2500, 2500)!.width * scaledSize(2500, 2500)!.height).toBeLessThanOrEqual(UPLOAD_MAX_PIXELS) // 6.25 MP square
    for (const [w, h] of [[6000, 4000], [4000, 6000], [9000, 9000], [1601, 2], [2560, 1920]]) {
      const s = scaledSize(w, h)!
      expect(Math.max(s.width, s.height)).toBeLessThanOrEqual(1600)
      expect(s.width * s.height).toBeLessThanOrEqual(UPLOAD_MAX_PIXELS)
    }
  })

  it('without canvas support nothing is changed (the server then decides)', async () => {
    const bitmap = { width: 4032, height: 3024, close() {} } as unknown as ImageBitmap
    expect(await shrinkForUpload(bitmap, 'image/jpeg', 5 * 1024 * 1024)).toBeNull()
    const small = { width: 1200, height: 1600, close() {} } as unknown as ImageBitmap
    expect(await shrinkForUpload(small, 'image/jpeg', 2 * 1024 * 1024, 3 * 1024 * 1024)).toBeNull()
  })
})
