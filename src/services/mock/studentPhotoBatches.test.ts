import { afterEach, describe, expect, it } from 'vitest'
import { jpegFile } from '@/test/imageFixtures'
import { db } from './db'
import { mockStudentPhotoBatchRepository as repo } from './studentPhotoBatches'

const photo = (name: string) => new File([jpegFile(name) as BlobPart], name, { type: 'image/jpeg' })
const school = () => db.schools.find((s) => s.isActive && db.students.some((st) => st.schoolId === s.id && !st.isArchived && st.approvalStatus !== 'rejected'))!
const studentOf = (schoolId: string) => db.students.find((st) => st.schoolId === schoolId && !st.isArchived && st.approvalStatus !== 'rejected')!
const input = (batchId: string, schoolId: string, admissionNo: string) => ({ batchId, schoolId, contactPerson: 'Mrs Rao', contactDetails: '9876543210', admissionNo })

afterEach(() => {
  db.photoBatches.length = 0
  db.photoUploads.length = 0
})

describe('student photos from a ZIP (demo data, same rules as the database)', () => {
  it('matches by admission number within the school (case ignored) and keeps the photo pending', async () => {
    const s = school()
    const st = studentOf(s.id)
    const before = st.photoUrl
    const batch = crypto.randomUUID()
    expect(await repo.submit(input(batch, s.id, st.admissionNo.toLowerCase()), photo(`${st.admissionNo}.jpg`))).toBe('submitted')
    expect(await repo.submit(input(batch, s.id, st.admissionNo), photo(`${st.admissionNo}.jpg`))).toBe('already_in_batch')
    expect(st.photoUrl).toBe(before) // nothing applied before the review
    const [b] = await repo.listBatches(s.id)
    expect(b).toMatchObject({ id: batch, status: 'pending', photoCount: 1, contactPerson: 'Mrs Rao' })
    expect(await repo.pendingBatchCounts()).toEqual([expect.objectContaining({ schoolId: s.id, count: 1 })])
  })

  it('an unknown number is not matched; two records with one number are ambiguous; nothing is stored', async () => {
    const s = school()
    const st = studentOf(s.id)
    const batch = crypto.randomUUID()
    expect(await repo.submit(input(batch, s.id, 'NO-SUCH-1'), photo('NO-SUCH-1.jpg'))).toBe('not_matched')
    db.students.push({ ...st, id: crypto.randomUUID() })
    try {
      expect(await repo.submit(input(batch, s.id, st.admissionNo), photo('x.jpg'))).toBe('ambiguous')
    } finally {
      db.students.pop()
    }
    expect(db.photoUploads).toHaveLength(0)
  })

  it('approving replaces each student\'s photo; a reviewed batch takes no more photos', async () => {
    const s = school()
    const st = studentOf(s.id)
    const batch = crypto.randomUUID()
    await repo.submit(input(batch, s.id, st.admissionNo), photo('ADM.jpg'))
    const [item] = await repo.listItems(batch)
    expect(item).toMatchObject({ studentId: st.id, originalName: 'ADM.jpg' })
    expect(await repo.review(batch, 'approved')).toEqual({ applied: 1, skipped: 0 })
    expect(st.photoOriginalName).toBe('ADM.jpg')
    await expect(repo.review(batch, 'rejected')).rejects.toMatchObject({ code: 'no_change' })
    await expect(repo.submit(input(batch, s.id, st.admissionNo), photo('again.jpg'))).rejects.toMatchObject({ code: 'invalid_input' })
    expect(await repo.downloadItem(item.id)).toBeInstanceOf(Blob)
  })

  it('rejecting changes no student and removes the photos; single photos can be removed while pending', async () => {
    const s = school()
    const st = studentOf(s.id)
    const before = st.photoOriginalName
    const batch = crypto.randomUUID()
    await repo.submit(input(batch, s.id, st.admissionNo), photo('A.jpg'))
    const [item] = await repo.listItems(batch)
    await repo.removeItem(item.id)
    expect(await repo.listItems(batch)).toEqual([])
    await repo.submit(input(batch, s.id, st.admissionNo), photo('B.jpg'))
    expect(await repo.review(batch, 'rejected')).toEqual({ applied: 0, skipped: 0 })
    expect(st.photoOriginalName).toBe(before)
    expect(await repo.listItems(batch)).toEqual([])
  })

  it('an inactive school and a bad admission number are refused', async () => {
    const inactive = db.schools.find((x) => !x.isActive)
    if (inactive) await expect(repo.submit(input(crypto.randomUUID(), inactive.id, 'A-1'), photo('A-1.jpg'))).rejects.toMatchObject({ code: 'school_unavailable' })
    await expect(repo.submit(input(crypto.randomUUID(), school().id, 'has space'), photo('x.jpg'))).rejects.toMatchObject({ code: 'invalid_input' })
  })
})
