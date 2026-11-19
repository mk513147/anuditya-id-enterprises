import { AlertTriangle } from 'lucide-react'
import { isRouteErrorResponse, Link, useRouteError } from 'react-router-dom'
import { Button } from '@/components/ui/button'

/** A page failed to load or crashed while rendering. Shows a plain message (never the technical error) and a way out. */
export function RouteErrorPage() {
  const error = useRouteError()
  // After a new release, an old open tab can ask for a page bundle that no longer exists: a reload fetches the new one.
  const stale = error instanceof TypeError && /dynamically imported module|Importing a module script failed|Failed to fetch/i.test(error.message)
  const notFound = isRouteErrorResponse(error) && error.status === 404
  return (
    <main className="grid min-h-dvh place-items-center bg-surface px-4 py-10">
      <div role="alert" className="w-full max-w-md rounded-[var(--radius-card)] border bg-white p-6 text-center shadow-card sm:p-8">
        <span className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-red-50 text-destructive">
          <AlertTriangle className="size-6" aria-hidden />
        </span>
        <h1 className="text-xl font-extrabold text-navy-900">{notFound ? 'Page not found' : stale ? 'A newer version is available' : 'Something went wrong'}</h1>
        <p className="mt-2 text-sm text-muted-ink">
          {notFound ? 'The page you are looking for does not exist or has moved.' : stale ? 'Please reload the page to continue.' : 'This page could not be shown. Please reload, or go back to the home page.'}
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button type="button" className="h-11" onClick={() => window.location.reload()}>Reload page</Button>
          <Button asChild variant="outline" className="h-11"><Link to="/" reloadDocument>Home</Link></Button>
        </div>
      </div>
    </main>
  )
}
