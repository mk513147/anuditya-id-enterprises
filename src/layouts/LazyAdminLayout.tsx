import { lazy, Suspense } from 'react'

const AdminLayout = lazy(() => import('./AdminLayout').then((m) => ({ default: m.AdminLayout })))

/** The admin layout, loaded only once the role check has passed (admin code never ships with the public pages). */
export function LazyAdminLayout() {
  return (
    <Suspense fallback={<div className="grid min-h-dvh place-items-center text-sm text-muted-ink" role="status">Loading the admin panel…</div>}>
      <AdminLayout />
    </Suspense>
  )
}
