import { createBrowserRouter } from 'react-router-dom'
import { RequireAdmin } from '@/features/auth/RequireAdmin'
import { LazyAdminLayout } from '@/layouts/LazyAdminLayout'
import { PublicLayout } from '@/layouts/PublicLayout'
import { HomePage } from '@/pages/HomePage'
import { FileUploadPage } from '@/pages/FileUploadPage'
import { JobStatusPage } from '@/pages/JobStatusPage'
import { LoginPage } from '@/pages/LoginPage'
import { AdvertisementPage } from '@/pages/AdvertisementPage'
import { FeedbackPage } from '@/pages/FeedbackPage'
import { StudentFormPage } from '@/pages/StudentFormPage'
import { SchoolSubmissionPage } from '@/pages/SchoolSubmissionPage'
import { ServicesPage } from '@/pages/ServicesPage'
import { NotFoundPage } from '@/pages/NotFoundPage'
import { RouteErrorPage } from '@/pages/RouteErrorPage'

export const router = createBrowserRouter([
  {
    element: <PublicLayout />,
    errorElement: <RouteErrorPage />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/student-form', element: <StudentFormPage /> },
      // School-specific submission link. The slug is an identifier, not a secret.
      // Direct visits need the host's SPA fallback; see docs/school-links.md.
      { path: '/school/:schoolSlug', element: <SchoolSubmissionPage /> },
      { path: '/file-upload', element: <FileUploadPage /> },
      { path: '/job-status', element: <JobStatusPage /> },
      { path: '/services', element: <ServicesPage /> },
      { path: '/advertisement', element: <AdvertisementPage /> },
      { path: '/feedback', element: <FeedbackPage /> },
      { path: '/login', element: <LoginPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
  {
    path: '/admin',
    // The admin area stays closed until the signed-in user's administrator role is verified (a UI gate;
    // the database enforces the real permissions). Admin pages are separate chunks, loaded only after that check.
    element: (
      <RequireAdmin>
        <LazyAdminLayout />
      </RequireAdmin>
    ),
    errorElement: <RouteErrorPage />,
    children: [
      { index: true, lazy: () => import('@/pages/admin/AdminDashboardPage').then((m) => ({ Component: m.AdminDashboardPage })), handle: { title: 'Dashboard' } },
      { path: 'schools', lazy: () => import('@/pages/admin/AdminSchoolsPage').then((m) => ({ Component: m.AdminSchoolsPage })), handle: { title: 'Schools' } },
      { path: 'schools/:schoolId', lazy: () => import('@/pages/admin/AdminSchoolDetailPage').then((m) => ({ Component: m.AdminSchoolDetailPage })), handle: { title: 'School Details' } },
      { path: 'students', lazy: () => import('@/pages/admin/AdminStudentsPage').then((m) => ({ Component: m.AdminStudentsPage })), handle: { title: 'Students' } },
      { path: 'students/:studentId', lazy: () => import('@/pages/admin/AdminStudentDetailPage').then((m) => ({ Component: m.AdminStudentDetailPage })), handle: { title: 'Student Details' } },
      { path: 'orders', lazy: () => import('@/pages/admin/AdminOrdersPage').then((m) => ({ Component: m.AdminOrdersPage })), handle: { title: 'Orders' } },
      { path: 'orders/:orderId', lazy: () => import('@/pages/admin/AdminOrderDetailPage').then((m) => ({ Component: m.AdminOrderDetailPage })), handle: { title: 'Order Details' } },
      { path: 'files', lazy: () => import('@/pages/admin/AdminFilesPage').then((m) => ({ Component: m.AdminFilesPage })), handle: { title: 'Files' } },
      { path: 'advertisements', lazy: () => import('@/pages/admin/AdminAdvertisementsPage').then((m) => ({ Component: m.AdminAdvertisementsPage })), handle: { title: 'Advertisements' } },
      { path: 'feedback', lazy: () => import('@/pages/admin/AdminFeedbackPage').then((m) => ({ Component: m.AdminFeedbackPage })), handle: { title: 'Feedback' } },
      { path: 'services', lazy: () => import('@/pages/admin/AdminServicesPage').then((m) => ({ Component: m.AdminServicesPage })), handle: { title: 'Services' } },
    ],
  },
])
