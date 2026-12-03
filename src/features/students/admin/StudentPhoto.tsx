import { UserRound } from 'lucide-react'

/**
 * The student's photo on the administrator's detail page, captioned with the file name the uploader chose
 * (e.g. "Mohit Kumar.jpg"). The name is display text only: React escapes it, and it is never used as a link or path.
 * Records submitted before names were kept show "Filename unavailable".
 */
export function StudentPhoto({ studentName, photoUrl, originalName }: { studentName: string; photoUrl?: string; originalName?: string }) {
  if (!photoUrl) {
    return (
      <div className="grid h-40 w-32 place-items-center rounded-xl border border-dashed bg-surface text-center text-muted-ink" role="img" aria-label="No photo on file">
        <span>
          <UserRound className="mx-auto size-10" aria-hidden />
          <span className="mt-1 block px-2 text-xs">No photo on file</span>
        </span>
      </div>
    )
  }
  return (
    <figure className="w-32">
      <img src={photoUrl} alt={`Photo of ${studentName}`} className="h-40 w-32 rounded-xl border object-cover" />
      <figcaption className="mt-1.5 text-xs text-muted-ink" data-testid="photo-original-name">
        <span className="block">Original filename</span>
        {originalName ? (
          <span className="line-clamp-2 font-medium text-ink [overflow-wrap:anywhere]" title={originalName}>{originalName}</span>
        ) : (
          <span className="italic">Filename unavailable</span>
        )}
      </figcaption>
    </figure>
  )
}
