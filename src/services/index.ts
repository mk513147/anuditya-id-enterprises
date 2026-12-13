import { supabase, supabaseConfigProblem } from '@/lib/supabase'
import { demoRefused, resolveDataSource } from './runtime'
import { createSupabaseRepositories } from './supabase'

/**
 * Single place that wires repositories. The data source is decided once, at start-up (see runtime.ts):
 * 'supabase' uses the live database; 'mock' uses the in-memory demo data and is labelled as such in the UI.
 * In 'supabase' mode a configuration problem is reported, never papered over with demo data.
 */
const runtimeInputs = {
  requested: import.meta.env.VITE_DATA_SOURCE,
  production: import.meta.env.PROD,
  configured: supabase !== null,
  allowDemoInProduction: import.meta.env.VITE_ALLOW_DEMO_IN_PRODUCTION,
}
export const dataSource = resolveDataSource(runtimeInputs)
/** Demo data was requested in a production build without VITE_ALLOW_DEMO_IN_PRODUCTION=true, and refused. */
export const demoDataRefused = demoRefused(runtimeInputs)

/** Set only when the live data source is selected but its settings are missing or invalid. */
export const dataSourceProblem = dataSource === 'supabase' ? supabaseConfigProblem : null

const live = dataSource === 'supabase' ? createSupabaseRepositories(supabase) : null

/**
 * Demo repositories exist in the bundle only when demo data CAN be selected: always in development and tests, and in a
 * production build only with VITE_ALLOW_DEMO_IN_PRODUCTION=true. These are build-time constants, so a normal production
 * build drops the demo data and repositories entirely (F-19). At run time `live` is then always set.
 */
const DEMO_BUILD = !import.meta.env.PROD || import.meta.env.VITE_ALLOW_DEMO_IN_PRODUCTION === 'true'
// Loaded with a guarded dynamic import: when DEMO_BUILD is false the import is removed at build time, together with every
// demo module and its data (a static import would keep the modules' top-level code).
const demo = DEMO_BUILD && !live ? (await import('./mock/demoRepositories')).demoRepositories : null
const pick = <K extends keyof NonNullable<typeof live>>(k: K): NonNullable<typeof live>[K] => (live ?? (demo as NonNullable<typeof live>))[k]

export const serviceRepository = pick('serviceRepository')
export const advertisementRepository = pick('advertisementRepository')
export const feedbackRepository = pick('feedbackRepository')
export const orderRepository = pick('orderRepository')
export const studentRepository = pick('studentRepository')
export const fileRepository = pick('fileRepository')
export const schoolRepository = pick('schoolRepository')
export const dashboardRepository = pick('dashboardRepository')
export const verificationRepository = pick('verificationRepository')
export const studentPhotoBatchRepository = pick('studentPhotoBatchRepository')
