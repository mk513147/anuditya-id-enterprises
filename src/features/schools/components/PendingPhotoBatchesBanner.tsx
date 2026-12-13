import { Users } from 'lucide-react'
import { Link } from 'react-router-dom'
import { usePhotoBatchCounts } from '../photoBatchHooks'

/** Schools whose student-photo ZIPs are waiting to be downloaded (and then deleted). Hidden when there are none. */
export function PendingPhotoBatchesBanner() {
  const { data } = usePhotoBatchCounts()
  if (!data?.length) return null
  const total = data.reduce((n, s) => n + s.count, 0)
  return (
    <section aria-label="Student photo ZIPs to download" className="mb-4 rounded-2xl border border-gold-400/50 bg-gold-100/40 p-4">
      <p className="flex items-center gap-2 text-sm font-bold text-navy-900">
        <Users className="size-4 shrink-0 text-gold-700" aria-hidden />
        {total} student photo ZIP{total === 1 ? '' : 's'} received: download and then delete {total === 1 ? 'it' : 'them'} to free storage
      </p>
      <ul className="mt-2 flex flex-wrap gap-2">
        {data.slice(0, 12).map((s) => (
          <li key={s.schoolId}>
            <Link to={`/admin/schools/${s.schoolId}`} className="inline-flex min-h-9 items-center rounded-full border bg-white px-3 text-sm font-medium text-navy-900 hover:border-royal-500 hover:text-royal-700">
              {s.schoolName} · {s.count}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
