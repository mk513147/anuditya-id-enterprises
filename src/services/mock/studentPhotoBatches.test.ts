import { afterEach, describe, expect, it } from 'vitest'
import { jpegFile } from '@/test/imageFixtures'
import { db } from './db'
import { mockStudentPhotoBatchRepository as repo } from './studentPhotoBatches'

const photo = (name: string) => new File([jpegFile(name) as BlobPart], name, { type: 'image/jpeg' })
const school = () => db.schools.find((s) => s.isActive)!
const input = (batchId: string, schoolId: string) => ({ batchId, schoolId, contactPerson: 'Mrs Rao', contactDetails: '9876543210' })

afterEach(() => {
  db.photoBatches.length = 0
  db.photoUploads.length = 0
})

describe('student photos from a ZIP (demo data, same rules as the database)', () => {
  it('stores photos under their own names, not matched to any student; the same name twice is kept once', async () => {
    const s = school()
    const students = JSON.stringify(db.students)
    const batch = crypto.randomUUID()
    expect(await repo.submit(input(batch, s.id), photo('0412.jpg'))).toBe('submitted')
    expect(await repo.submit(input(batch, s.id), photo('Wall (9).jpg'))).toBe('submitted')
    expect(await repo.submit(input(batch, s.id), photo('WALL (9).JPEG'))).toBe('already_in_batch')
    expect(JSON.stringify(db.students)).toBe(students) // no student record changes
    const [b] = await repo.listBatches(s.id)
    expect(b).toMatchObject({ id: batch, photoCount: 2, contactPerson: 'Mrs Rao' })
    expect(await repo.batchCounts()).toEqual([expect.objectContaining({ schoolId: s.id, count: 1 })])
    const items = await repo.listItems(batch)
    expect(items.map((i) => [i.photoName, i.numbered, i.ext])).toEqual([['0412', true, 'jpg'], ['Wall (9)', false, 'jpg']])
    expect(await repo.downloadItem(items[0].id)).toBeInstanceOf(Blob)
  })

  it('deleting a batch removes it and its photos', async () => {
    const s = school()
    const batch = crypto.randomUUID()
    await repo.submit(input(batch, s.id), photo('1234.jpg'))
    await repo.deleteBatch(batch)
    expect(await repo.listBatches(s.id)).toEqual([])
    expect(db.photoUploads).toHaveLength(0)
    await expect(repo.deleteBatch(batch)).rejects.toMatchObject({ code: 'not_found' })
    await expect(repo.listItems(batch)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('an inactive school and a photo without a usable name are refused', async () => {
    const inactive = db.schools.find((x) => !x.isActive)
    if (inactive) await expect(repo.submit(input(crypto.randomUUID(), inactive.id), photo('1234.jpg'))).rejects.toMatchObject({ code: 'school_unavailable' })
    await expect(repo.submit(input(crypto.randomUUID(), school().id), photo('.jpg'))).rejects.toMatchObject({ code: 'invalid_input' })
  })
})
