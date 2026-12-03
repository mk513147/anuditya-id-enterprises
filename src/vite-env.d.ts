/// <reference types="vite/client" />

/**
 * Public configuration only. Anything prefixed VITE_ is compiled into the browser bundle and visible to every visitor,
 * so it must NEVER hold a service-role/secret key, a database password or any other privileged credential.
 */
interface ImportMetaEnv {
  /** https://<project-ref>.supabase.co */
  readonly VITE_SUPABASE_URL?: string
  /** The publishable key (sb_publishable_…) or the legacy anon key. Never a secret/service-role key. */
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string
  /**
   * Which data the site uses: 'supabase' (live) or 'mock' (in-memory demo data). Optional. When unset, production builds use
   * Supabase and development uses Supabase only if it is configured. See src/services/runtime.ts.
   */
  readonly VITE_DATA_SOURCE?: string
  /** Production builds use demo data only when this is exactly "true" (in addition to VITE_DATA_SOURCE=mock). */
  readonly VITE_ALLOW_DEMO_IN_PRODUCTION?: string
  /**
   * Cloudflare Turnstile SITE key (public by design). Required for live submissions: without it the public forms say
   * submissions are unavailable. The matching SECRET key is a Supabase Edge Function secret and never a VITE_ variable.
   */
  readonly VITE_TURNSTILE_SITE_KEY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
