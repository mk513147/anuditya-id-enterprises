/**
 * Chooses where the app's data comes from. Pure, so every combination can be tested.
 *
 *   VITE_DATA_SOURCE=supabase  → live data. If the Supabase settings are missing or invalid, every request fails with a
 *                                clear 'not_configured' error. It NEVER falls back to demo data.
 *   VITE_DATA_SOURCE=mock      → the in-memory demo data (explicit opt-in, e.g. a local demo). Labelled as demo data in the UI.
 *                                In a PRODUCTION build this also needs VITE_ALLOW_DEMO_IN_PRODUCTION=true; without it the
 *                                request is refused and the build behaves as 'supabase' (one stray variable must never turn
 *                                a public deployment into a site whose forms "succeed" into browser memory).
 *   unset                      → production builds: supabase (fail closed). Development: supabase when configured, else mock,
 *                                so `npm run dev` and the test suite work without credentials.
 *   anything else              → supabase (an unknown value is treated as a mistake, and mistakes must not show demo data).
 */
export type DataSource = 'supabase' | 'mock'

export interface DataSourceInputs {
  requested: string | undefined
  production: boolean
  configured: boolean
  /** VITE_ALLOW_DEMO_IN_PRODUCTION: only the exact value "true" counts. */
  allowDemoInProduction?: string | undefined
}

const demoAllowed = ({ production, allowDemoInProduction }: DataSourceInputs) => !production || (allowDemoInProduction ?? '').trim() === 'true'

/** True when demo data was asked for but refused (a production build without the explicit second opt-in). */
export function demoRefused(inputs: DataSourceInputs): boolean {
  return (inputs.requested ?? '').trim().toLowerCase() === 'mock' && !demoAllowed(inputs)
}

export function resolveDataSource(inputs: DataSourceInputs): DataSource {
  const { requested, production, configured } = inputs
  const value = (requested ?? '').trim().toLowerCase()
  if (value === 'mock') return demoAllowed(inputs) ? 'mock' : 'supabase'
  if (value === 'supabase') return 'supabase'
  if (value !== '') return 'supabase'
  if (production) return 'supabase'
  return configured ? 'supabase' : 'mock'
}
