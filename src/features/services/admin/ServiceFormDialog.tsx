import { zodResolver } from '@hookform/resolvers/zod'
import { AlertTriangle, Loader2, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { FormField } from '@/components/shared/FormField'
import { SingleImagePicker } from '@/components/shared/SingleImagePicker'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { SERVICE_CATEGORIES } from '@/data/serviceCategories'
import { useSingleFlight } from '@/hooks/useSingleFlight'
import { describeError, isRepositoryError } from '@/services/errors'
import type { Service } from '@/types'
import { SERVICE_ICONS, serviceFormSchema, toServiceInput, type ServiceFormValues } from '@/validations/service'
import { useCreateService, useRemoveServiceImage, useSetServiceImage, useUpdateService } from '../adminHooks'
import { applyFieldErrors, formDefaults } from './serviceForm'

const inputCls = 'h-11 text-base'

type ImageMode = 'link' | 'upload'
type Stage = 'details' | 'image' | 'cleanup'
const STAGE_TEXT: Record<Stage, string> = { details: 'Saving the details…', image: 'Uploading the image…', cleanup: 'Removing the old image…' }

function ServiceForm({ service, onClose }: { service?: Service; onClose: () => void }) {
  const create = useCreateService()
  const update = useUpdateService()
  const setImage = useSetServiceImage()
  const removeImage = useRemoveServiceImage()
  const singleFlight = useSingleFlight()
  // Once the details are saved, the dialog works on that saved service (so a retry never creates a second one).
  const [saved, setSaved] = useState<Service | undefined>(service)
  const editing = !!saved
  const [mode, setMode] = useState<ImageMode>(service?.uploadedImage ? 'upload' : 'link')
  const [file, setFile] = useState<File | null>(null)
  const [keepCurrent, setKeepCurrent] = useState(true) // false = the administrator removed the current uploaded image
  const [fileError, setFileError] = useState<string | null>(null)
  const [stage, setStage] = useState<Stage | null>(null)
  const [imageFailure, setImageFailure] = useState<string | null>(null)
  const {
    register, handleSubmit, setError, setValue,
    formState: { errors, isSubmitting },
  } = useForm<ServiceFormValues>({ resolver: zodResolver(serviceFormSchema), mode: 'onTouched', defaultValues: formDefaults(service) })
  const busy = isSubmitting || stage !== null

  /** The image steps, after the details are saved. Each resolves only once the database confirmed it. */
  const imageSteps = async (target: Service) => {
    if (mode === 'upload' && file) {
      setStage('image')
      const next = await setImage.mutateAsync({ id: target.id, file }) // the previous image is removed only after this is confirmed
      setSaved(next)
      setFile(null)
    } else if (target.uploadedImage && (mode === 'link' || !keepCurrent)) {
      setStage('cleanup')
      setSaved(await removeImage.mutateAsync(target.id))
    }
  }

  const finish = (title: string) => {
    toast.success(service ? 'Service updated' : 'Service added', { description: title })
    onClose()
  }

  const onSubmit = handleSubmit((values) =>
    singleFlight(async () => {
      if (fileError) return
      const input = toServiceInput(values)
      if (mode === 'upload') input.image = undefined // one image per service: an uploaded image replaces the link
      setImageFailure(null)
      let target: Service
      try {
        setStage('details')
        target = saved ? await update.mutateAsync({ id: saved.id, patch: input }) : await create.mutateAsync(input)
        setSaved(target)
      } catch (e) {
        setStage(null)
        if (!applyFieldErrors(e, setError)) {
          toast.error(isRepositoryError(e, 'not_found') ? 'This service no longer exists.' : 'Could not save the service. Nothing was changed. Please try again.')
        }
        return
      }
      try {
        await imageSteps(target)
        finish(input.title)
      } catch (e) {
        // The details ARE saved; only the image step failed. Say so, keep the dialog open, offer a retry of that step alone.
        setImageFailure(describeError(e, 'The image could not be saved.'))
      } finally {
        setStage(null)
      }
    }),
  )

  const retryImage = () =>
    singleFlight(async () => {
      if (!saved) return
      setImageFailure(null)
      try {
        await imageSteps(saved)
        finish(saved.title)
      } catch (e) {
        setImageFailure(describeError(e, 'The image could not be saved.'))
      } finally {
        setStage(null)
      }
    })

  return (
    <>
      <DialogHeader>
        <DialogTitle>{service ? 'Edit service' : 'Add service'}</DialogTitle>
        <DialogDescription>
          {service ? 'Change any detail. Everything you do not touch stays as it is.' : 'New services appear on the website straight away when enabled, after the existing ones.'} Fields marked * are required.
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={onSubmit} noValidate aria-busy={busy} className="grid gap-x-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormField id="svc-title" label="Service name" required hint="Customers see this name, and it is used in quote requests and WhatsApp messages." error={errors.title?.message}>
            {(c) => <Input {...c} {...register('title')} autoComplete="off" maxLength={60} className={inputCls} />}
          </FormField>
        </div>
        <FormField id="svc-tagline" label="Short label" required hint="A few words under the name, e.g. “Student & Staff”." error={errors.tagline?.message}>
          {(c) => <Input {...c} {...register('tagline')} autoComplete="off" maxLength={40} className={inputCls} />}
        </FormField>
        <FormField id="svc-form-category" label="Category" required error={errors.category?.message}>
          {(c) => (
            <NativeSelect {...c} {...register('category')}>
              {SERVICE_CATEGORIES.map((cat) => (
                <option key={cat.id} value={cat.id}>{cat.label}</option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <div className="sm:col-span-2">
          <FormField id="svc-description" label="Description" required hint="Up to 250 characters." error={errors.description?.message}>
            {(c) => <Textarea {...c} {...register('description')} rows={3} maxLength={250} className="min-h-24 text-base" />}
          </FormField>
        </div>
        <fieldset className="mb-4 min-w-0 sm:col-span-2">
          <legend className="mb-1.5 text-[15px] font-medium leading-snug">Image</legend>
          <div role="radiogroup" aria-label="How to add the image" className="mb-2 inline-flex rounded-lg border bg-surface p-1">
            {(['link', 'upload'] as const).map((m) => (
              <label key={m} className={`cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-royal-500 ${mode === m ? 'bg-white text-navy-900 shadow-sm' : 'text-muted-ink'}`}>
                <input
                  type="radio"
                  name="svc-image-mode"
                  value={m}
                  checked={mode === m}
                  disabled={busy}
                  onChange={() => {
                    setMode(m)
                    if (m === 'upload') setValue('image', '', { shouldValidate: true })
                  }}
                  className="sr-only"
                />
                {m === 'link' ? 'Image link' : 'Upload image'}
              </label>
            ))}
          </div>
          {mode === 'link' ? (
            <FormField id="svc-image" label="Image link" hint="A web address (https://…) of an image that is already online. Without an image a branded placeholder is shown." error={errors.image?.message}>
              {(c) => <Input {...c} {...register('image')} type="url" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={500} className={inputCls} />}
            </FormField>
          ) : (
            <>
              <SingleImagePicker
                id="svc-image-file"
                file={file}
                onChange={(f) => {
                  setFile(f)
                  if (!f) setKeepCurrent(false)
                }}
                current={keepCurrent && saved?.uploadedImage ? { url: saved.uploadedImage.url, name: saved.uploadedImage.originalName, sizeBytes: saved.uploadedImage.sizeBytes } : undefined}
                error={fileError}
                onError={setFileError}
                disabled={busy}
              />
              <p className="mt-1.5 text-xs text-muted-ink">
                Stored privately; shown on the website only while the service is enabled. The original file name is kept for downloads. An uploaded image replaces the image link.
              </p>
            </>
          )}
        </fieldset>
        <FormField id="svc-icon" label="Icon" required hint="Shown on the placeholder, and as a small badge on photos." error={errors.icon?.message}>
          {(c) => (
            <NativeSelect {...c} {...register('icon')}>
              {SERVICE_ICONS.map((i) => (
                <option key={i.value} value={i.value}>{i.label}</option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <div className="mb-3 flex items-start gap-3 self-start rounded-lg border p-3 sm:mt-7">
          <input id="svc-form-enabled" type="checkbox" className="mt-1 size-5 shrink-0 accent-[var(--color-royal-600)]" aria-describedby="svc-form-enabled-hint" {...register('enabled')} />
          <label htmlFor="svc-form-enabled" className="min-w-0 text-sm">
            <span className="block font-semibold text-navy-900">Enabled</span>
            <span id="svc-form-enabled-hint" className="block text-xs text-muted-ink">Off = hidden from the website and the quote form</span>
          </label>
        </div>

        {imageFailure && !busy && (
          <div role="alert" className="mb-3 rounded-xl border border-destructive/30 bg-red-50 p-3 text-sm sm:col-span-2">
            <p className="flex items-start gap-2 font-semibold text-destructive">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /> The details were saved, but the image was not.
            </p>
            <p className="mt-1 text-ink">{imageFailure}</p>
            <Button type="button" variant="outline" size="sm" className="mt-2 h-9" onClick={() => void retryImage()}>
              <RotateCcw aria-hidden /> Retry the image
            </Button>
          </div>
        )}
        <p aria-live="polite" className="text-sm text-muted-ink sm:col-span-2">{stage ? STAGE_TEXT[stage] : ''}</p>

        <div className="mt-2 flex flex-col-reverse gap-2 sm:col-span-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" size="lg" disabled={busy} onClick={onClose}>
            {imageFailure ? 'Close (keep the saved details)' : 'Cancel'}
          </Button>
          <Button type="submit" size="lg" disabled={busy}>
            {busy && <Loader2 className="animate-spin" aria-hidden />}
            {stage ? STAGE_TEXT[stage] : editing ? 'Save changes' : 'Add service'}
          </Button>
        </div>
      </form>
    </>
  )
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Present = edit mode. Absent = add mode. */
  service?: Service
}

export function ServiceFormDialog({ open, onOpenChange, service }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* The form is mounted only while open, so every open starts from a clean state. */}
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        {open && <ServiceForm service={service} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}
