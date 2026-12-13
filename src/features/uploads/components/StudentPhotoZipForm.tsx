import { zodResolver } from '@hookform/resolvers/zod'
import { AlertTriangle, CheckCircle2, FileArchive, Info, Loader2, RotateCcw, Send, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useForm } from 'react-hook-form'
import { DemoSubmissionNotice } from '@/components/shared/DemoSubmissionNotice'
import { FormField } from '@/components/shared/FormField'
import { WhatsAppButton } from '@/components/shared/WhatsAppButton'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import type { QueueItem } from '@/features/schools/imageBatch'
import { useSubmissionTicket } from '@/features/verification/useSubmissionTicket'
import { forEachLimit } from '@/lib/concurrency'
import { formatBytes } from '@/lib/format'
import { waMessages } from '@/lib/whatsapp'
import { studentPhotoBatchRepository } from '@/services'
import { describeError, isRepositoryError } from '@/services/errors'
import type { StudentPhotoSubmitResult } from '@/services/types'
import { CONTACT_PERSON_MAX } from '@/validations/fileSubmission'
import { IMAGE_NOTE_MAX } from '@/validations/schoolImage'
import {
  admissionFromFileName,
  FILE_NAME_HINT,
  inspectZipStudentPhoto,
  STUDENT_PHOTO_ZIP_EXT,
  STUDENT_PHOTO_ZIP_LIMITS,
  STUDENT_PHOTO_ZIP_MAX_IMAGE_BYTES,
  STUDENT_PHOTO_ZIP_MAX_IMAGES,
  studentPhotoBatchSchema,
  type StudentPhotoBatchValues,
} from '@/validations/studentPhotoBatch'
import { recordUpdate, startBatchRun, type BatchRun } from '../batchProgress'
import { LeaveGuard } from '../LeaveGuard'
import { BatchProgress } from './BatchProgress'
import { SchoolSelect } from './SchoolSelect'

const inputCls = 'h-11 text-base'
/** Photos sent at the same time: enough to keep a normal connection busy, few enough for a weak one. */
const CONCURRENCY = 4

interface Photo extends QueueItem {
  admissionNo: string
  /** The server's answer, kept for the summary ('not_matched' and 'ambiguous' are shown as "not accepted"). */
  result?: StudentPhotoSubmitResult
}
interface ZipState {
  archiveName: string
  originalBytes: number
  photos: Photo[]
  skipped: { name: string; reason: string }[]
}

const pct = (done: number, total: number) => (total ? Math.round((done / total) * 100) : 0)
const MAX_MB = STUDENT_PHOTO_ZIP_MAX_IMAGE_BYTES / (1024 * 1024)

/** Reads the ZIP in the browser: every photo is checked and compressed; names that are not admission numbers are skipped. */
async function readZip(file: File, signal: AbortSignal, onProgress: (p: { done: number; total: number }) => void): Promise<ZipState> {
  const { readImageZip, ZIP_LIMITS } = await import('@/lib/zipImport')
  const { images, skipped } = await readImageZip(file, {
    signal,
    onProgress,
    limits: { ...ZIP_LIMITS, ...STUDENT_PHOTO_ZIP_LIMITS },
    inspect: inspectZipStudentPhoto,
    imageExt: STUDENT_PHOTO_ZIP_EXT,
    imageKinds: 'JPG or PNG photos',
  })
  const photos: Photo[] = []
  const byAdmission = new Map<string, string>()
  const notes = [...skipped]
  for (const img of images) {
    const admissionNo = admissionFromFileName(img.name)
    if (!admissionNo) {
      notes.push({ name: img.name, reason: 'The file name is not an admission number' })
      continue
    }
    const key = admissionNo.toLowerCase()
    if (byAdmission.has(key)) {
      notes.push({ name: img.name, reason: `Same admission number as ${byAdmission.get(key)} (only the first is sent)` })
      continue
    }
    byAdmission.set(key, img.name)
    photos.push({ key: `${photos.length}:${img.name}`, file: img.file, status: 'ready', admissionNo })
  }
  return { archiveName: file.name, originalBytes: file.size, photos, skipped: notes }
}

function SummaryList({ title, items, tone }: { title: string; items: { name: string; reason: string }[]; tone: 'muted' | 'warn' }) {
  if (!items.length) return null
  return (
    <details className="mt-2 rounded-xl border bg-white px-3 py-2 text-sm" open={tone === 'warn' && items.length <= 20}>
      <summary className={`cursor-pointer font-medium ${tone === 'warn' ? 'text-gold-700' : 'text-muted-ink'}`}>
        {title} ({items.length})
      </summary>
      <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto text-xs text-muted-ink">
        {items.map((s, i) => (
          <li key={i} className="[overflow-wrap:anywhere]">
            <span className="font-medium text-ink">{s.name}</span>: {s.reason}
          </li>
        ))}
      </ul>
    </details>
  )
}

const reasonFor = (p: Photo) =>
  p.result === 'not_matched' ? `No student with admission number ${p.admissionNo} in this school`
    : p.result === 'ambiguous' ? `More than one student has admission number ${p.admissionNo}: please contact us`
      : p.message ?? 'Not accepted'

function Result({ zip, onReset }: { zip: ZipState; onReset: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => headingRef.current?.focus(), [])
  const sent = zip.photos.filter((p) => p.result === 'submitted' || p.result === 'already_in_batch').length
  const refused = zip.photos.filter((p) => p.status === 'invalid')
  return (
    <div role="status" className="rounded-[var(--radius-card)] border bg-white p-4 shadow-card sm:p-6">
      <h2 ref={headingRef} tabIndex={-1} className="flex items-start gap-2 text-xl font-extrabold text-navy-900 outline-none">
        <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-emerald-600" aria-hidden />
        {sent ? `${sent} student photo${sent === 1 ? '' : 's'} sent for review` : 'No photos were sent'}
      </h2>
      <p className="mt-1 text-sm text-ink">
        From <span className="font-medium [overflow-wrap:anywhere]">{zip.archiveName}</span>
        {refused.length ? ` · ${refused.length} not matched to a student` : ''}
        {zip.skipped.length ? ` · ${zip.skipped.length} skipped in the ZIP` : ''}.
      </p>
      {sent > 0 && (
        <p className="mt-1 text-sm text-muted-ink">
          Our team checks every photo before it replaces a student&apos;s photo, and may contact you about this upload.
        </p>
      )}
      <SummaryList title="Not matched to a student" items={refused.map((p) => ({ name: p.file.name, reason: reasonFor(p) }))} tone="warn" />
      <SummaryList title="Skipped in the ZIP" items={zip.skipped} tone="muted" />
      {refused.length > 0 && (
        <p className="mt-3 text-sm text-muted-ink">Fix the file names (or the student records) and send those photos in a new ZIP.</p>
      )}
      <DemoSubmissionNotice className="mt-4" />
      <Button type="button" variant="outline" className="mt-4 h-11" onClick={onReset}>
        <RotateCcw aria-hidden /> Send another ZIP
      </Button>
    </div>
  )
}

/**
 * "Submit Student Photos (ZIP)" (public). A school sends up to 500 photos in one ZIP, each named with the student's
 * admission number. The ZIP is read and every photo checked and compressed in the browser (the ZIP itself is never
 * uploaded); each photo is then sent on its own, matched to the student on the server and kept in a pending batch until
 * the administrator approves it. Failed photos stay in the list and "Retry" sends only those.
 */
export function StudentPhotoZipForm() {
  const zipInput = useRef<HTMLInputElement>(null)
  const progressRef = useRef<HTMLDivElement>(null)
  const alertRef = useRef<HTMLDivElement>(null)
  const inFlight = useRef(false)
  const abort = useRef<AbortController | null>(null)
  const readAbort = useRef<AbortController | null>(null)
  const batchId = useRef<string>(crypto.randomUUID())
  const [reading, setReading] = useState<{ done: number; total: number } | null>(null)
  const [zip, setZip] = useState<ZipState | null>(null)
  const [zipError, setZipError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [run, setRun] = useState<BatchRun | null>(null)
  const [alert, setAlert] = useState<string | null>(null)
  const [finished, setFinished] = useState(false)
  const verification = useSubmissionTicket('student-photos')

  const { register, handleSubmit, reset, formState: { errors } } = useForm<StudentPhotoBatchValues>({
    resolver: zodResolver(studentPhotoBatchSchema),
    mode: 'onTouched',
    defaultValues: { schoolId: '', contactPerson: '', contactDetails: '', note: '' },
  })

  useEffect(() => {
    if (alert) alertRef.current?.focus()
  }, [alert])
  useEffect(() => {
    if (run) progressRef.current?.focus()
  }, [run])

  const chooseZip = async (file: File) => {
    readAbort.current?.abort()
    const ctrl = new AbortController()
    readAbort.current = ctrl
    setZip(null)
    setZipError(null)
    setAlert(null)
    setReading({ done: 0, total: 0 })
    try {
      const state = await readZip(file, ctrl.signal, setReading)
      batchId.current = crypto.randomUUID() // a new ZIP is a new batch for the administrator
      setZip(state)
      if (!state.photos.length) setZipError('No photo in this ZIP could be used. See the list below for the reasons.')
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      setZipError(e instanceof Error && e.name === 'ZipImportError' ? e.message : 'This ZIP file could not be read. Please check it and try again.')
    } finally {
      if (readAbort.current === ctrl) {
        readAbort.current = null
        setReading(null)
      }
    }
  }

  const patch = (key: string, p: Partial<Photo>) => setZip((z) => (z ? { ...z, photos: z.photos.map((x) => (x.key === key ? { ...x, ...p } : x)) } : z))

  const counts = (photos: Photo[]) => ({
    ready: photos.filter((p) => p.status === 'ready').length,
    failed: photos.filter((p) => p.status === 'failed').length,
    sent: photos.filter((p) => p.status === 'done' || p.status === 'duplicate').length,
    refused: photos.filter((p) => p.status === 'invalid').length,
  })

  const onValid = async (v: StudentPhotoBatchValues) => {
    if (inFlight.current || !zip) return
    const todo = zip.photos.filter((p) => p.status === 'ready' || p.status === 'failed')
    if (!todo.length) {
      setFinished(true)
      return
    }
    inFlight.current = true
    setAlert(null)
    setRunning(true)
    const ctrl = new AbortController()
    abort.current = ctrl
    let stopped: string | null = null
    let unavailable = false
    // Outcomes tracked locally as well: React state is only visible on the next render.
    const outcome = new Map(zip.photos.map((p) => [p.key, p.status]))
    try {
      let ticket: string | undefined
      try {
        ticket = await verification.getTicket()
      } catch (e) {
        setAlert(describeError(e, 'Please complete the security check and try again.'))
        return
      }
      const thisRun = startBatchRun(zip.photos)
      setRun(thisRun)
      const update = (key: string, p: Partial<Photo>) => {
        if (p.status) outcome.set(key, p.status)
        recordUpdate(thisRun, key, p.status)
        patch(key, p)
      }
      await forEachLimit(todo, CONCURRENCY, async (photo) => {
        if (stopped || unavailable) return
        update(photo.key, { status: 'uploading', message: undefined })
        try {
          const result = await studentPhotoBatchRepository.submit(
            { batchId: batchId.current, schoolId: v.schoolId, contactPerson: v.contactPerson, contactDetails: v.contactDetails, note: v.note?.trim() || undefined, admissionNo: photo.admissionNo, ticket },
            photo.file,
          )
          const status = result === 'submitted' ? 'done' : result === 'already_in_batch' ? 'duplicate' : 'invalid'
          update(photo.key, { status, result })
        } catch (e) {
          if (isRepositoryError(e, 'school_unavailable')) {
            unavailable = true
            ctrl.abort()
          } else if (isRepositoryError(e, 'verification_failed') || isRepositoryError(e, 'rate_limited')) {
            verification.onFailure(e)
            stopped = e.message
            ctrl.abort()
          }
          const refused = isRepositoryError(e, 'invalid_input')
          update(photo.key, { status: refused ? 'invalid' : 'failed', message: describeError(e, 'Sending failed. You can retry.') })
        }
      }, ctrl.signal)
      // Photos that never started (stopped / cancelled) go back to "ready" so a retry sends them.
      for (const p of todo) if (outcome.get(p.key) === 'uploading') update(p.key, { status: 'failed', message: 'Not sent (stopped).' })
      const left = [...outcome.values()].filter((s) => s === 'ready' || s === 'failed').length
      if (unavailable) {
        setAlert('This school is not accepting submissions at the moment. Please contact us.')
      } else if (stopped) {
        setAlert(`${stopped} ${left} photo${left === 1 ? ' was' : 's were'} not sent yet: complete the security check again and press "Retry".`)
      } else if (left) {
        setAlert(`${left} photo${left === 1 ? ' was' : 's were'} not sent. Press "Retry" to send only those.`)
      } else {
        verification.done()
        setFinished(true)
      }
    } finally {
      setRunning(false)
      setRun(null)
      abort.current = null
      inFlight.current = false
    }
  }

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    if (!zip) {
      e.preventDefault()
      setZipError('Please choose a ZIP file of student photos.')
      void handleSubmit(() => undefined)(e)
      return
    }
    void handleSubmit(onValid)(e)
  }

  const startOver = () => {
    setZip(null)
    setZipError(null)
    setAlert(null)
    setFinished(false)
    batchId.current = crypto.randomUUID()
    reset()
  }

  if (finished && zip) return <Result zip={zip} onReset={startOver} />

  const c = zip ? counts(zip.photos) : null
  const compressedBytes = zip?.photos.reduce((n, p) => n + p.file.size, 0) ?? 0
  const retryOnly = !!c && c.failed > 0 && c.ready === 0
  const busy = running || !!reading

  return (
    <form onSubmit={onSubmit} noValidate aria-busy={busy} className="rounded-[var(--radius-card)] border bg-white p-4 shadow-card sm:p-6" aria-labelledby="sp-title">
      <h2 id="sp-title" className="text-xl font-extrabold text-navy-900">Submit Student Photos (ZIP)</h2>
      <p className="mt-1 text-sm text-muted-ink">
        Send all your students&apos; photos at once: one ZIP file with up to {STUDENT_PHOTO_ZIP_MAX_IMAGES} JPG or PNG photos, each at most {MAX_MB} MB.
        Each photo is matched to the student by its file name. Fields marked * are required.
      </p>
      <p className="mt-3 flex items-start gap-2 rounded-xl bg-gold-100 px-4 py-3 text-sm text-navy-900">
        <Info className="mt-0.5 size-4 shrink-0 text-gold-700" aria-hidden />
        <span>{FILE_NAME_HINT} The students must already be registered with us for this school.</span>
      </p>

      <fieldset disabled={busy} className="mt-5 grid gap-x-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <SchoolSelect id="sp-school" error={errors.schoolId?.message} field={register('schoolId')} hint="Choose the school these students belong to." />
        </div>
        <FormField id="sp-person" label="Contact person" required hint="The person sending these photos" error={errors.contactPerson?.message}>
          {(f) => <Input {...f} {...register('contactPerson')} autoComplete="name" maxLength={CONTACT_PERSON_MAX} className={inputCls} />}
        </FormField>
        <FormField id="sp-contact" label="Contact details" required hint="An email address or a 10-digit mobile number" error={errors.contactDetails?.message}>
          {(f) => <Input {...f} {...register('contactDetails')} autoComplete="email" inputMode="email" maxLength={120} className={inputCls} />}
        </FormField>

        <div className="sm:col-span-2">
          <p className="mb-1.5 text-[15px] font-medium leading-snug" id="sp-zip-label">
            ZIP file of photos<span aria-hidden className="text-destructive"> *</span>
            <span className="sr-only"> (required)</span>
          </p>
          <input
            ref={zipInput}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            className="sr-only"
            tabIndex={-1}
            aria-label="Choose a ZIP file of student photos"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = '' // the same archive can be chosen again
              if (f) void chooseZip(f)
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" className="h-11" onClick={() => zipInput.current?.click()} aria-describedby="sp-zip-label sp-zip-error">
              {reading ? <Loader2 className="animate-spin" aria-hidden /> : <FileArchive aria-hidden />}
              {reading ? 'Reading the ZIP…' : zip ? 'Choose another ZIP' : 'Choose ZIP file'}
            </Button>
            {reading && (
              <Button type="button" variant="ghost" className="h-11" onClick={() => readAbort.current?.abort()}>
                <X aria-hidden /> Cancel
              </Button>
            )}
          </div>

          {reading && (
            <div className="mt-3 max-w-md">
              <p className="text-sm text-ink" aria-live="polite">
                {reading.total ? `Checking and compressing photos… ${reading.done} of ${reading.total}` : 'Opening the ZIP file…'}
              </p>
              <div
                role="progressbar"
                aria-label="Checking and compressing the photos in the ZIP"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct(reading.done, reading.total)}
                className="mt-1.5 h-2 overflow-hidden rounded-full bg-royal-100"
              >
                <div className="h-full rounded-full bg-royal-600 transition-[width] duration-200 ease-out" style={{ width: `${pct(reading.done, reading.total)}%` }} />
              </div>
            </div>
          )}

          <p id="sp-zip-error" role={zipError ? 'alert' : undefined} className="min-h-5 pt-1.5 text-sm font-medium text-destructive">
            {zipError ?? ''}
          </p>

          {zip && c && (
            <div className="rounded-xl bg-surface px-3 py-3 text-sm" data-testid="student-zip-summary">
              <p className="font-medium text-navy-900 [overflow-wrap:anywhere]">{zip.archiveName}</p>
              <p className="mt-0.5 text-ink" aria-live="polite">
                {zip.photos.length} photo{zip.photos.length === 1 ? '' : 's'} ready
                {zip.photos.length > 0 && ` · ${formatBytes(compressedBytes)} to send (the ZIP was ${formatBytes(zip.originalBytes)})`}
                {c.sent ? ` · ${c.sent} sent` : ''}
                {c.refused ? ` · ${c.refused} not matched` : ''}
                {c.failed ? ` · ${c.failed} failed` : ''}
              </p>
              <SummaryList title="Skipped" items={zip.skipped} tone="warn" />
              {c.refused > 0 && !running && (
                <SummaryList title="Not matched to a student" items={zip.photos.filter((p) => p.status === 'invalid').map((p) => ({ name: p.file.name, reason: reasonFor(p) }))} tone="warn" />
              )}
            </div>
          )}
        </div>

        <div className="mt-3 sm:col-span-2">
          <FormField id="sp-note" label="Note" hint="Optional: anything our team should know about these photos." error={errors.note?.message}>
            {(f) => <Textarea {...f} {...register('note')} rows={2} maxLength={IMAGE_NOTE_MAX} className="min-h-20 text-base" />}
          </FormField>
        </div>
      </fieldset>

      <p className="mt-2 flex items-start gap-2 rounded-xl bg-royal-50 px-4 py-3 text-sm text-navy-900">
        <Info className="mt-0.5 size-4 shrink-0 text-royal-600" aria-hidden />
        Photos are made smaller on your device before sending (they stay sharp for printing). Our team reviews them before they replace any student&apos;s photo.
      </p>

      <div className="mt-4">{verification.widget}</div>

      <LeaveGuard active={running || !!reading} />
      {running && run && zip && <BatchProgress ref={progressRef} queue={zip.photos} run={run} id="sp-progress" />}

      {alert && !running && (
        <div role="alert" className="mt-4 rounded-2xl border border-destructive/30 bg-red-50 p-4 sm:p-5">
          <div ref={alertRef} tabIndex={-1} className="flex items-start gap-2 font-semibold text-destructive outline-none">
            <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
            {alert}
          </div>
          <p className="mt-1 text-sm text-ink">The photos already sent are kept. If the problem continues, message us on WhatsApp.</p>
          <div className="mt-3">
            <WhatsAppButton size="lg" label="WhatsApp Us" message={waMessages.fileUploadHelp()} />
          </div>
        </div>
      )}

      <div className="mt-5 flex flex-wrap gap-2">
        <Button type="submit" size="lg" className="h-12 w-full sm:w-auto" disabled={busy || !verification.configured || (!!zip && zip.photos.length === 0)}>
          {running ? <Loader2 className="animate-spin" aria-hidden /> : retryOnly ? <RotateCcw aria-hidden /> : <Send aria-hidden />}
          {running ? 'Sending photos…' : retryOnly ? `Retry ${c!.failed} failed` : c && c.ready ? `Send ${c.ready} photo${c.ready === 1 ? '' : 's'}` : c && c.sent ? 'Finish' : 'Send photos'}
        </Button>
        {running && (
          <Button type="button" variant="outline" size="lg" className="h-12 w-full sm:w-auto" onClick={() => abort.current?.abort()}>
            Stop after current photos
          </Button>
        )}
      </div>
    </form>
  )
}
