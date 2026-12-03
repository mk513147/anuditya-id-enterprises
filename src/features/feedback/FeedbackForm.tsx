import { zodResolver } from '@hookform/resolvers/zod'
import { AlertTriangle, Loader2, Send } from 'lucide-react'
import { useRef, useState } from 'react'
import { Controller, useForm, useWatch } from 'react-hook-form'
import { FormField } from '@/components/shared/FormField'
import { SingleImagePicker } from '@/components/shared/SingleImagePicker'
import { WhatsAppButton } from '@/components/shared/WhatsAppButton'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { waMessages } from '@/lib/whatsapp'
import { describeError, isRepositoryError } from '@/services/errors'
import { useSubmissionTicket } from '@/features/verification/useSubmissionTicket'
import { FEEDBACK_MESSAGE_MAX, feedbackSchema, type FeedbackFormValues } from '@/validations/feedback'
import { useSubmitFeedback } from './hooks'
import { RatingInput } from './RatingInput'

/**
 * The form is unmounted by the page on success, so it is never reset by a failure: after an error
 * everything the visitor typed is still there and "Try Again" resubmits it.
 */
export function FeedbackForm({ onSubmitted }: { onSubmitted: () => void }) {
  const submit = useSubmitFeedback()
  const inFlight = useRef(false) // synchronous guard: state is stale between two rapid clicks
  // One random id per submission attempt. Retrying the SAME unchanged form after a failure or timeout reuses it, so the
  // database returns the original result instead of storing the feedback twice. Changing anything starts a new attempt.
  const attempt = useRef<{ key: string; id: string } | null>(null)
  // Optional photo: none or an uploaded file (checked here, validated again on the server, private until approved).
  // Image links are not offered (audit finding SR-04).
  const [imageMode, setImageMode] = useState<'none' | 'upload'>('none')
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  // Shown for refusals that are not about one field: the security check, too many submissions, unavailable.
  const [formError, setFormError] = useState<string | null>(null)
  const verification = useSubmissionTicket('feedback')
  const {
    register, control, handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<FeedbackFormValues>({
    resolver: zodResolver(feedbackSchema),
    mode: 'onTouched',
    defaultValues: { name: '', organization: '', message: '' },
  })
  const length = useWatch({ control, name: 'message' })?.length ?? 0
  const busy = isSubmitting || submit.isPending

  const send = async (v: FeedbackFormValues) => {
    if (inFlight.current) return // ignore repeated clicks while a request is pending
    if (imageMode === 'upload' && !file) {
      setFileError(fileError ?? 'Choose a photo, or select “No photo”.')
      return
    }
    if (fileError) return
    inFlight.current = true
    setFormError(null)
    try {
      const image = imageMode === 'upload' ? file ?? undefined : undefined
      const key = JSON.stringify({ v, imageMode, file: image ? [image.name, image.size, image.lastModified] : null })
      if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() }
      const ticket = await verification.getTicket()
      await submit.mutateAsync({ name: v.name, organization: v.organization || undefined, rating: v.rating as 1 | 2 | 3 | 4 | 5, message: v.message, requestId: attempt.current.id, image, ticket })
      attempt.current = null
      verification.done()
      onSubmitted()
    } catch (e) {
      verification.onFailure(e)
      // Image problems are shown on the image field; the rest below. Every value is kept.
      if (isRepositoryError(e, 'invalid_input') && e.fieldErrors?.image) setFileError(e.fieldErrors.image)
      if (isRepositoryError(e, 'verification_failed') || isRepositoryError(e, 'rate_limited') || isRepositoryError(e, 'not_configured')) {
        setFormError(describeError(e, 'Please try again.'))
      }
    } finally {
      inFlight.current = false
    }
  }
  // Invoked from event handlers only (the guard above reads a ref, which must not happen during render).
  const submitForm = (e?: React.BaseSyntheticEvent) => void handleSubmit(send)(e)

  return (
    <form onSubmit={submitForm} noValidate aria-busy={busy} className="space-y-1">
      <p className="mb-3 text-sm text-muted-ink">
        Fields marked <span className="font-bold text-destructive">*</span> are required. We do not ask for a phone number or e-mail.
      </p>
      <p className="mb-3 rounded-xl bg-royal-50 px-3 py-2 text-sm text-navy-900" data-testid="feedback-publication-notice">
        If we approve your feedback, it is shown publicly on this website with the <strong>name</strong> and{' '}
        <strong>organization</strong> you enter here, your rating and your message. Use only the name you are happy to
        have published.
      </p>

      <FormField id="fb-name" label="Your name" required error={errors.name?.message}>
        {(c) => <Input {...c} {...register('name')} autoComplete="name" maxLength={60} className="h-11 text-base" />}
      </FormField>

      <FormField id="fb-org" label="School / College / Organization" hint="Optional" error={errors.organization?.message}>
        {(c) => <Input {...c} {...register('organization')} autoComplete="organization" maxLength={100} className="h-11 text-base" />}
      </FormField>

      <Controller
        control={control}
        name="rating"
        render={({ field }) => <RatingInput id="fb-rating" value={field.value} onChange={field.onChange} onBlur={field.onBlur} error={errors.rating?.message} />}
      />

      <FormField id="fb-message" label="Your feedback" required error={errors.message?.message}>
        {(c) => (
          <>
            <Textarea {...c} {...register('message')} rows={5} maxLength={FEEDBACK_MESSAGE_MAX + 50} placeholder="Tell us about your experience" className="min-h-32 text-base" />
            <p className="text-right text-xs text-muted-ink" aria-hidden>
              {length}/{FEEDBACK_MESSAGE_MAX}
            </p>
          </>
        )}
      </FormField>

      <fieldset className="mb-4 min-w-0">
        <legend className="mb-1.5 text-[15px] font-medium leading-snug">Photo <span className="font-normal text-muted-ink">(optional)</span></legend>
        <div role="radiogroup" aria-label="Add a photo" className="mb-2 inline-flex flex-wrap rounded-lg border bg-surface p-1">
          {([['none', 'No photo'], ['upload', 'Upload photo']] as const).map(([m, label]) => (
            <label key={m} className={`cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-royal-500 ${imageMode === m ? 'bg-white text-navy-900 shadow-sm' : 'text-muted-ink'}`}>
              <input type="radio" name="fb-image-mode" value={m} checked={imageMode === m} disabled={busy} onChange={() => { setImageMode(m); setFileError(null) }} className="sr-only" />
              {label}
            </label>
          ))}
        </div>
        {imageMode === 'upload' && (
          <SingleImagePicker id="fb-image-file" file={file} onChange={setFile} error={fileError} onError={setFileError} disabled={busy} />
        )}
        {imageMode === 'upload' && (
          <p className="mt-1.5 text-xs text-muted-ink">The photo is checked by us first; it appears on this website only if your feedback is approved. Location details are removed from uploaded photos.</p>
        )}
      </fieldset>

      {verification.widget}

      {formError && !busy && (
        <p role="alert" className="mb-3 rounded-xl border border-destructive/30 bg-red-50 p-3 text-sm text-destructive" data-testid="feedback-form-error">{formError}</p>
      )}

      {submit.isError && !busy && !formError && (
        <div role="alert" className="mb-3 rounded-xl border border-destructive/30 bg-red-50 p-4">
          <p className="flex items-start gap-2 font-semibold text-destructive">
            <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
            Something went wrong while sending your feedback.
          </p>
          <p className="mt-1 text-sm text-ink">Your feedback is still here. Please try again, or message us on WhatsApp.</p>
          <div className="mt-3 flex flex-col gap-2 min-[420px]:flex-row">
            <Button type="button" variant="destructive" className="h-11" onClick={() => submitForm()}>
              Try Again
            </Button>
            <WhatsAppButton className="h-11" label="WhatsApp Us" message={waMessages.general()} />
          </div>
        </div>
      )}

      <Button type="submit" size="lg" disabled={busy || !verification.configured} className="w-full sm:w-auto sm:min-w-56">
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
        {busy ? 'Sending…' : 'Submit Feedback'}
      </Button>
    </form>
  )
}
