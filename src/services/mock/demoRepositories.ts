import { mockServiceRepository } from './index'
import { mockAdvertisementRepository } from './advertisements'
import { mockDashboardRepository } from './dashboard'
import { mockFeedbackRepository } from './feedback'
import { mockFileRepository } from './files'
import { mockOrderRepository } from './orders'
import { mockSchoolRepository } from './schools'
import { mockStudentPhotoBatchRepository } from './studentPhotoBatches'
import { mockStudentRepository } from './students'
import { mockVerificationRepository } from './verification'

/** Every in-memory demo repository, in the same shape as createSupabaseRepositories() returns. */
export const demoRepositories = {
  serviceRepository: mockServiceRepository,
  advertisementRepository: mockAdvertisementRepository,
  feedbackRepository: mockFeedbackRepository,
  orderRepository: mockOrderRepository,
  studentRepository: mockStudentRepository,
  fileRepository: mockFileRepository,
  schoolRepository: mockSchoolRepository,
  dashboardRepository: mockDashboardRepository,
  verificationRepository: mockVerificationRepository,
  studentPhotoBatchRepository: mockStudentPhotoBatchRepository,
}
