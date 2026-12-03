import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { jpegFile, pngFile, webpFile } from '@/test/imageFixtures'
import { buildZip, zipFile } from '@/test/zipFixtures'
import { buildImageZip, folderPath, ImageExportTooLarge, safeDataFileName, safeEntryName, safeFolder, type ImageExportItem } from './imageZipExport'
import { checkEntryPath, readImageZip, ZIP_LIMITS, ZipImportError } from './zipImport'

const rejection = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e)
const names = (r: { images: { name: string }[] }) => r.images.map((i) => i.name)
const reasonFor = (r: { skipped: { name: string; reason: string }[] }, name: string) => r.skipped.find((s) => s.name === name)?.reason ?? ''

describe('reading an image ZIP (import)', () => {
  it('a valid ZIP with one image', async () => {
    const r = await readImageZip(zipFile(await buildZip([{ name: 'School_Banner.jpg', data: jpegFile('a'), method: 'deflate' }])))
    expect(names(r)).toEqual(['School_Banner.jpg'])
    expect(r.images[0].file.type).toBe('image/jpeg')
    expect(r.images[0].sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(r.skipped).toEqual([])
  })

  it('several images (stored and compressed), keeping Unicode names, spaces and names inside folders', async () => {
    const r = await readImageZip(zipFile(await buildZip([
      { name: 'Annual Function 2026.png', data: pngFile('b'), method: 'deflate' },
      { name: 'photos/Student_ID_Sample.webp', data: webpFile('c') },
      { name: 'विद्यालय – फोटो.jpg', data: jpegFile('d') },
    ])))
    expect(names(r)).toEqual(['Annual Function 2026.png', 'Student_ID_Sample.webp', 'विद्यालय – फोटो.jpg'])
  })

  it('mixed content: folders ignored silently, system files and non-images reported, a disguised executable refused', async () => {
    const r = await readImageZip(zipFile(await buildZip([
      { name: 'photos/' },
      { name: '__MACOSX/._a.jpg', data: 'x' },
      { name: '.DS_Store', data: 'x' },
      { name: 'notes.txt', data: 'hello' },
      { name: 'setup.exe', data: 'MZ\x90\x00' },
      { name: 'holiday.jpg', data: 'MZ\x90\x00 this is really a program' },
      { name: 'broken.png', data: 'not a png at all' },
      { name: 'ok.jpg', data: jpegFile('ok') },
    ])))
    expect(names(r)).toEqual(['ok.jpg'])
    expect(reasonFor(r, 'notes.txt')).toMatch(/Not an image/)
    expect(reasonFor(r, 'setup.exe')).toMatch(/Not an image/)
    expect(reasonFor(r, 'holiday.jpg')).toMatch(/not a valid JPEG, PNG or WebP|does not match/)
    expect(reasonFor(r, 'broken.png')).toMatch(/not a valid|does not match/)
    expect(reasonFor(r, '__MACOSX/._a.jpg')).toMatch(/system file/)
    expect(r.skipped.some((s) => s.name === 'photos/')).toBe(false)
  })

  it('unsafe paths are never imported: traversal, absolute, drive letters, dot segments, empty segments, control characters', async () => {
    const bad = ['../../evil.jpg', '/etc/passwd.jpg', 'C:/Windows/evil.jpg', 'a/./b.jpg', 'a//b.jpg', 'x\\..\\..\\evil.jpg', 'a\u0007b.jpg']
    const r = await readImageZip(zipFile(await buildZip([...bad.map((name) => ({ name, data: jpegFile(name) })), { name: 'fine.jpg', data: jpegFile('f') }])))
    expect(names(r)).toEqual(['fine.jpg'])
    for (const n of bad) expect(reasonFor(r, n), n).toMatch(/Not imported/)
    expect(checkEntryPath('photos/2026/a.jpg')).toEqual({ name: 'a.jpg' })
  })

  it('the same file name in different folders keeps BOTH images, each under its own original name; the same picture twice is reported', async () => {
    const r = await readImageZip(zipFile(await buildZip([
      { name: 'class-a/Mohit Kumar.jpg', data: jpegFile('1') },
      { name: 'class-b/Mohit Kumar.jpg', data: jpegFile('2') },
      { name: 'b/photo.JPG', data: jpegFile('3') },
      { name: 'copy.jpg', data: jpegFile('1') },
    ])))
    expect(names(r)).toEqual(['Mohit Kumar.jpg', 'Mohit Kumar.jpg', 'photo.JPG'])
    // each name stays with its own picture (no mix-up), and the two same-named files are distinct in the upload list
    expect(await Promise.all(r.images.map(async (i) => i.file.name + ':' + i.sha256.slice(0, 8)))).toHaveLength(3)
    expect(new Set(r.images.map((i) => i.sha256)).size).toBe(3)
    expect(r.images[0].file.lastModified).not.toBe(r.images[1].file.lastModified)
    expect(reasonFor(r, 'copy.jpg')).toMatch(/Same picture as Mohit Kumar\.jpg/)
  })

  it('original names survive extraction exactly: spaces, Unicode and the case of the extension', async () => {
    const r = await readImageZip(zipFile(await buildZip([
      { name: 'Rahul Sharma.PNG', data: pngFile('r') },
      { name: 'प्रिया सिंह.jpeg', data: jpegFile('p') },
      { name: 'student_01.Jpg', data: jpegFile('s') },
    ])))
    expect(names(r)).toEqual(['Rahul Sharma.PNG', 'प्रिया सिंह.jpeg', 'student_01.Jpg'])
    expect(r.images.map((i) => i.file.name)).toEqual(['Rahul Sharma.PNG', 'प्रिया सिंह.jpeg', 'student_01.Jpg'])
  })

  it('refuses corrupt, truncated, empty and non-ZIP files, and the wrong extension', async () => {
    const good = await buildZip([{ name: 'a.jpg', data: jpegFile('a') }])
    expect(await rejection(readImageZip(zipFile(good.subarray(0, good.length - 10))))).toBeInstanceOf(ZipImportError)
    expect(await rejection(readImageZip(zipFile(Uint8Array.from([0x50, 0x4b, 3, 4, 1, 2, 3]))))).toBeInstanceOf(ZipImportError)
    expect(await rejection(readImageZip(zipFile(new TextEncoder().encode('just text'))))).toBeInstanceOf(ZipImportError)
    expect(await rejection(readImageZip(zipFile(new Uint8Array())))).toBeInstanceOf(ZipImportError)
    const empty = await rejection(readImageZip(zipFile(await buildZip([]))))
    expect(empty).toBeInstanceOf(ZipImportError)
    expect(String((empty as Error).message)).toMatch(/empty/)
    expect(await rejection(readImageZip(zipFile(good, 'images.rar')))).toBeInstanceOf(ZipImportError)
  })

  it('a damaged entry (checksum mismatch) is reported, the rest is imported', async () => {
    const z = await buildZip([{ name: 'a.jpg', data: jpegFile('a') }, { name: 'b.jpg', data: jpegFile('bbbb') }])
    const flipped = z.slice()
    const at = Buffer.from(flipped).indexOf(Buffer.from('bbbb'))
    flipped[at] ^= 0xff
    const r = await readImageZip(zipFile(flipped))
    expect(names(r)).toEqual(['a.jpg'])
    expect(reasonFor(r, 'b.jpg')).toMatch(/Damaged/)
  })

  it('refuses an encrypted (password-protected) archive', async () => {
    const e = await rejection(readImageZip(zipFile(await buildZip([{ name: 'a.jpg', data: jpegFile('a'), flags: 0x1 }]))))
    expect(String((e as Error).message)).toMatch(/encrypted/)
  })

  it('refuses a ZIP bomb (extreme compression ratio) before decompressing it', async () => {
    const zeros = new Uint8Array(4 * 1024 * 1024)
    zeros.set(jpegFile('x').subarray(0, 40))
    const e = await rejection(readImageZip(zipFile(await buildZip([{ name: 'bomb.jpg', data: zeros, method: 'deflate' }]))))
    expect(String((e as Error).message)).toMatch(/ZIP bomb/)
  })

  it('never inflates beyond the declared size (a lying header cannot expand the entry)', async () => {
    const big = new Uint8Array(300_000).map((_, i) => (i * 7919) & 0xff) // incompressible-ish
    big.set(jpegFile('x').subarray(0, 40))
    const e = await rejection(readImageZip(zipFile(await buildZip([{ name: 'liar.jpg', data: big, method: 'deflate', declaredSize: 1000 }]))))
    expect(e).toBeInstanceOf(ZipImportError)
    expect(String((e as Error).message)).toMatch(/expands far beyond/)
  })

  it('enforces the archive size, image count, per-image size and total limits', async () => {
    const z = await buildZip([1, 2, 3, 4].map((n) => ({ name: `${n}.jpg`, data: jpegFile(String(n).repeat(50)) })))
    expect(String(((await rejection(readImageZip(zipFile(z), { limits: { ...ZIP_LIMITS, maxArchiveBytes: 100 } }))) as Error).message)).toMatch(/larger than/)
    expect(String(((await rejection(readImageZip(zipFile(z), { limits: { ...ZIP_LIMITS, maxImages: 3 } }))) as Error).message)).toMatch(/4 images; at most 3/)
    expect(String(((await rejection(readImageZip(zipFile(z), { limits: { ...ZIP_LIMITS, maxTotalBytes: 100 } }))) as Error).message)).toMatch(/too large in total/)
    const r = await readImageZip(zipFile(z), { limits: { ...ZIP_LIMITS, maxImageBytes: 60 } })
    expect(r.images).toHaveLength(0)
    expect(r.skipped.every((s) => /Larger than/.test(s.reason))).toBe(true)
    expect(ZIP_LIMITS).toMatchObject({ maxArchiveBytes: 50 * 1024 * 1024, maxImages: 50, maxImageBytes: 5 * 1024 * 1024 })
  })

  it('can be cancelled during extraction', async () => {
    const ctrl = new AbortController()
    const z = await buildZip([1, 2, 3].map((n) => ({ name: `${n}.jpg`, data: jpegFile(String(n)) })))
    const e = await rejection(readImageZip(zipFile(z), { signal: ctrl.signal, onProgress: (p) => { if (p.done === 1) ctrl.abort() } }))
    expect((e as DOMException).name).toBe('AbortError')
  })

  it('imported images have their location metadata removed', async () => {
    const gps = [...'Exif\0\0II*\0\x08\0\0\0\0\0GPSLatitude'].map((c) => c.charCodeAt(0))
    const r = await readImageZip(zipFile(await buildZip([{ name: 'g.jpg', data: jpegFile('g', [[0xff, 0xe1, 0, gps.length + 2, ...gps]]) }])))
    expect(Buffer.from(await r.images[0].file.arrayBuffer()).includes(Buffer.from('GPSLatitude'))).toBe(false)
  })
})

describe('exporting images as a ZIP with their original names', () => {
  const item = (originalName: string, bytes: Uint8Array | null | 'fail'): ImageExportItem => ({
    originalName,
    download: async () => {
      if (bytes === 'fail') throw new Error('network')
      return bytes ? new Blob([bytes as BlobPart]) : null
    },
  })
  const open = async (blob: Blob) => JSZip.loadAsync(await blob.arrayBuffer())

  it('keeps the exact original names, including spaces and Unicode, and writes a README', async () => {
    const { blob, report } = await buildImageZip([
      item('School_Banner.jpg', jpegFile('1')),
      item('Annual_Function_2026.png', pngFile('2')),
      item('Student_ID_Sample.webp', webpFile('3')),
      item('वार्षिक उत्सव 2026.jpg', jpegFile('4')),
    ], { title: 'Service images' })
    const zip = await open(blob)
    expect(Object.keys(zip.files).sort()).toEqual(['Annual_Function_2026.png', 'README.txt', 'School_Banner.jpg', 'Student_ID_Sample.webp', 'वार्षिक उत्सव 2026.jpg'].sort())
    expect(await zip.file('School_Banner.jpg')!.async('uint8array')).toEqual(jpegFile('1'))
    expect(report.renamed).toEqual([])
    const readme = await zip.file('README.txt')!.async('string')
    expect(readme).toMatch(/original names/)
    expect(readme).toMatch(/Files included: 4/)
  })

  it('duplicate names never overwrite: the first keeps its name, later ones get (2), (3); the mapping is reported', async () => {
    const { blob, report } = await buildImageZip([
      item('photo.jpg', jpegFile('a')), item('Photo.JPG', jpegFile('b')), item('photo.jpg', jpegFile('c')), item('photo (2).jpg', jpegFile('d')),
    ], { title: 'x' })
    const zip = await open(blob)
    expect(Object.keys(zip.files).filter((f) => f !== 'README.txt')).toEqual(['photo.jpg', 'Photo (2).JPG', 'photo (3).jpg', 'photo (2) (2).jpg'])
    expect(await zip.file('Photo (2).JPG')!.async('uint8array')).toEqual(jpegFile('b'))
    expect(report.renamed.map((r) => `${r.originalName} -> ${r.fileName}`)).toEqual(['Photo.JPG -> Photo (2).JPG', 'photo.jpg -> photo (3).jpg', 'photo (2).jpg -> photo (2) (2).jpg'])
    expect(await zip.file('README.txt')!.async('string')).toMatch(/Photo\.JPG -> Photo \(2\)\.JPG/)
  })

  it('makes unsafe names safe (no folders, no traversal) and keeps the real extension', () => {
    expect(safeEntryName('../../etc/passwd.jpg', 'image/jpeg').name).toBe('.._.._etc_passwd.jpg')
    expect(safeEntryName('a:b?.png', 'image/png').name).toBe('a_b_.png')
    expect(safeEntryName('report', 'image/webp')).toMatchObject({ name: 'report.webp' })
    expect(safeEntryName('really-a-png.jpg', 'image/png').name).toBe('really-a-png.jpg.png')
    expect(safeEntryName('...', 'image/jpeg').name).toBe('image.jpg')
    expect(safeEntryName('Ünïcødé name.JPEG', 'image/jpeg')).toEqual({ name: 'Ünïcødé name.JPEG', reason: undefined })
  })

  it('reports missing and failed images, includes the rest, and never puts links or paths in the README', async () => {
    const { blob, report } = await buildImageZip([
      item('ok.jpg', jpegFile('ok')), item('deleted.jpg', null), item('flaky.jpg', 'fail'), item('fake.jpg', new TextEncoder().encode('<html>')),
    ], { title: 'Feedback images' })
    expect(report.included.map((i) => i.fileName)).toEqual(['ok.jpg'])
    expect(report.missing).toEqual(['deleted.jpg'])
    expect(report.failed.map((f) => f.originalName)).toEqual(['flaky.jpg', 'fake.jpg'])
    const readme = await (await open(blob)).file('README.txt')!.async('string')
    expect(readme).toMatch(/deleted\.jpg: no stored copy exists/)
    expect(readme).toMatch(/flaky\.jpg: it could not be downloaded/)
    expect(readme).not.toMatch(/https?:|services\/|feedback\/|token=/)
  })

  it('enforces the count and total-size limits, stopping the downloads at the size limit', async () => {
    const many = Array.from({ length: 3 }, (_, i) => item(`${i}.jpg`, jpegFile(String(i))))
    expect(await rejection(buildImageZip(many, { title: 'x', limits: { maxImages: 2, maxBytes: 1e9, concurrency: 1 } }))).toBeInstanceOf(ImageExportTooLarge)
    let started = 0
    const counted = many.map((it) => ({ ...it, download: (s?: AbortSignal) => { started++; return it.download(s) } }))
    expect(await rejection(buildImageZip(counted, { title: 'x', limits: { maxImages: 10, maxBytes: 10, concurrency: 1 } }))).toBeInstanceOf(ImageExportTooLarge)
    expect(started).toBe(1)
    expect(await rejection(buildImageZip([], { title: 'x' }))).toBeInstanceOf(ImageExportTooLarge)
  })

  it('can be cancelled while downloading and while writing the archive (no file is returned)', async () => {
    const c1 = new AbortController()
    const e1 = await rejection(buildImageZip([item('a.jpg', jpegFile('a')), item('b.jpg', jpegFile('b'))], { title: 'x', signal: c1.signal, limits: { maxImages: 10, maxBytes: 1e9, concurrency: 1 }, onProgress: (p) => { if (p.stage === 'images' && p.done === 1) c1.abort() } }))
    expect((e1 as DOMException).name).toBe('AbortError')
    const c2 = new AbortController()
    const e2 = await rejection(buildImageZip([item('a.jpg', jpegFile('a'))], { title: 'x', signal: c2.signal, onProgress: (p) => { if (p.stage === 'archive') c2.abort() } }))
    expect((e2 as DOMException).name).toBe('AbortError')
  })
})

describe('admin Files ZIP: data files and school images in folders', () => {
  const blobOf = (bytes: Uint8Array | string) => new Blob([bytes as BlobPart])
  it('puts data files in "Data files" with their recorded extension and images per school; names stay unique per folder', async () => {
    const { blob, report } = await buildImageZip([
      { originalName: 'Class 9 list.xlsx', folder: 'Data files', dataType: 'xlsx', download: async () => blobOf('PK\u0003\u0004xlsx') },
      { originalName: 'students', folder: 'Data files', dataType: 'csv', download: async () => blobOf('a,b\n1,2') },
      { originalName: 'gate.jpg', folder: 'School images/St. Mary’s School', download: async () => blobOf(jpegFile('g')) },
      { originalName: 'gate.jpg', folder: folderPath('School images', 'Green Valley / Annexe'), download: async () => blobOf(jpegFile('h')) },
      { originalName: 'gate.jpg', folder: 'School images/St. Mary’s School', download: async () => blobOf(jpegFile('i')) },
      { originalName: 'old.xls', folder: 'Data files', dataType: 'xls', download: async () => null },
    ], { title: 'School files and images' })
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    const files = Object.keys(zip.files).filter((f) => !zip.files[f].dir).sort()
    expect(files).toEqual([
      'Data files/Class 9 list.xlsx',
      'Data files/students.csv',
      'README.txt',
      'School images/Green Valley _ Annexe/gate.jpg',
      'School images/St. Mary’s School/gate (2).jpg',
      'School images/St. Mary’s School/gate.jpg',
    ].sort())
    expect(await zip.file('Data files/students.csv')!.async('string')).toBe('a,b\n1,2')
    expect(report.missing).toEqual(['old.xls'])
    expect(await zip.file('README.txt')!.async('string')).toMatch(/old\.xls: no stored copy exists/)
  })

  it('folder and data-file names are made safe', () => {
    expect(safeFolder('School images/../../etc')).toBe('School images/etc')
    expect(folderPath('School images', 'A/B\\C')).toBe('School images/A_B_C')
    expect(safeFolder('A:B?/C')).toBe('A_B_/C')
    expect(safeDataFileName('report', 'csv').name).toBe('report.csv')
    expect(safeDataFileName('list.CSV', 'csv').name).toBe('list.CSV')
    expect(safeDataFileName('virus.exe', 'xlsx').name).toBe('virus.exe.xlsx')
  })
})
