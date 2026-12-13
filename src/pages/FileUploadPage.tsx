import { FileSpreadsheet, HardDrive, Files } from 'lucide-react'
import { CtaBanner } from '@/components/shared/CtaBanner'
import { PageHero } from '@/components/shared/PageHero'
import { Reveal } from '@/components/shared/Reveal'
import { FileUploadFlow } from '@/features/uploads/components/FileUploadFlow'
import { SchoolImageSubmissionForm } from '@/features/uploads/components/SchoolImageSubmissionForm'
import { StudentPhotoZipForm } from '@/features/uploads/components/StudentPhotoZipForm'
import { UploadHelp } from '@/features/uploads/components/UploadHelp'
import { usePageTitle } from '@/hooks/usePageTitle'
import { waMessages } from '@/lib/whatsapp'
import { ACCEPTED_EXTENSIONS, MAX_UPLOAD_MB } from '@/validations/upload'

const INFO = [
  { icon: FileSpreadsheet, title: 'Accepted formats', text: ACCEPTED_EXTENSIONS.map((e) => `.${e.toUpperCase()}`).join(', ') },
  { icon: HardDrive, title: 'Maximum size', text: `${MAX_UPLOAD_MB} MB per file` },
  { icon: Files, title: 'One file per submission', text: 'Submit again for each additional file' },
]

export function FileUploadPage() {
  usePageTitle('Submit School Data File')
  return (
    <>
      <PageHero
        breadcrumb="File Upload"
        eyebrow="File Upload"
        title="Submit School Data File"
        description="Send your student list or other school data in Excel or CSV format. Our team reviews every file before work begins."
      />

      <div className="container-page py-8 sm:py-12">
        <section aria-label="Upload information" className="mx-auto mb-6 max-w-6xl sm:mb-8">
          <ul className="grid gap-3 sm:grid-cols-3">
            {INFO.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex items-center gap-3 rounded-2xl bg-royal-50 p-4">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white text-royal-600 shadow-sm">
                  <Icon className="size-5" aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-navy-900">{title}</span>
                  <span className="block text-sm text-muted-ink">{text}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>

        <div className="mx-auto grid max-w-6xl items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-8">
          <Reveal className="min-w-0">
            <FileUploadFlow />
          </Reveal>
          <UploadHelp />
        </div>

        {/* All students' photos in one ZIP, matched by admission number; reviewed before they replace any photo. */}
        <section id="student-photos" aria-label="Student photos" className="mx-auto mt-10 max-w-6xl scroll-mt-24 sm:mt-14">
          <div className="lg:max-w-[calc(100%-22rem)]">
            <Reveal className="min-w-0">
              <StudentPhotoZipForm />
            </Reveal>
          </div>
        </section>

        {/* A separate submission with its own fields and button: images are reviewed before they are used. */}
        <section id="school-images" aria-label="School images" className="mx-auto mt-10 max-w-6xl scroll-mt-24 sm:mt-14">
          <div className="lg:max-w-[calc(100%-22rem)]">
            <Reveal className="min-w-0">
              <SchoolImageSubmissionForm />
            </Reveal>
          </div>
        </section>
      </div>

      <CtaBanner
        title="Need help preparing your file?"
        text="Call or message us and we will guide you."
        message={waMessages.fileUploadHelp()}
        showQuote={false}
        showCall
      />
    </>
  )
}
