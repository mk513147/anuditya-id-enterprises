import { dataSource } from '@/services'

/**
 * Shown on every success screen in demo mode only: the submission was NOT sent to Anuditya ID Enterprises. In live mode
 * it renders nothing (a real submission must never be described as temporary).
 */
export function DemoSubmissionNotice({ className = 'mx-auto mt-6 max-w-md' }: { className?: string }) {
  if (dataSource !== 'mock') return null
  return (
    <p className={`${className} rounded-xl border border-gold-400/60 bg-gold-100 px-4 py-3 text-sm leading-relaxed text-navy-900`} data-testid="demo-submission-notice">
      <strong>Demo mode — not sent.</strong> This site is running on sample data. Your submission was not sent to Anuditya ID
      Enterprises; it is kept only in this browser and disappears when the page is reloaded.
    </p>
  )
}
