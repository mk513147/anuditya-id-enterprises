import { describe, expect, it } from 'vitest'
import { validateSupabaseConfig } from '@/lib/supabaseConfig'
import { demoRefused, resolveDataSource } from './runtime'

describe('data source selection', () => {
  it.each([
    // requested, production, configured → expected
    ['supabase', true, true, 'supabase'],
    ['supabase', true, false, 'supabase'], // misconfigured production: live mode, requests fail clearly
    ['supabase', false, false, 'supabase'],
    ['mock', true, true, 'supabase'], // production: demo data needs the second opt-in (below)
    ['mock', true, false, 'supabase'], // ...and a misconfigured production build reports it cannot connect
    ['mock', false, false, 'mock'],
    [' MOCK ', false, true, 'mock'],
    [undefined, true, false, 'supabase'], // production never falls back to demo data on its own
    [undefined, true, true, 'supabase'],
    ['', true, false, 'supabase'],
    [undefined, false, true, 'supabase'],
    [undefined, false, false, 'mock'], // local dev and tests work without credentials
    ['demo', true, true, 'supabase'], // unknown values fail closed
    ['mocks', false, false, 'supabase'],
  ] as const)('requested=%j production=%s configured=%s → %s', (requested, production, configured, expected) => {
    expect(resolveDataSource({ requested, production, configured })).toBe(expected)
  })
})

describe('demo data in a production build (F-11)', () => {
  it.each([
    // requested, allowDemoInProduction, production → source, refused
    ['mock', 'true', true, 'mock', false], // explicit, documented two-step opt-in
    ['mock', ' true ', true, 'mock', false],
    ['mock', undefined, true, 'supabase', true], // one stray variable is not enough
    ['mock', 'TRUE', true, 'supabase', true], // only the exact value counts
    ['mock', '1', true, 'supabase', true],
    ['mock', 'yes', true, 'supabase', true],
    ['mock', undefined, false, 'mock', false], // local development and tests need no second flag
    ['supabase', 'true', true, 'supabase', false], // the flag alone never selects demo data
    [undefined, 'true', true, 'supabase', false],
  ] as const)('requested=%j allow=%j production=%s → %s (refused=%s)', (requested, allowDemoInProduction, production, source, refused) => {
    const inputs = { requested, production, configured: true, allowDemoInProduction }
    expect(resolveDataSource(inputs)).toBe(source)
    expect(demoRefused(inputs)).toBe(refused)
  })

  it('production with missing or invalid Supabase settings stays live and fails closed (never demo data)', () => {
    for (const requested of [undefined, '', 'supabase', 'mock', 'demo']) {
      expect(resolveDataSource({ requested, production: true, configured: false })).toBe('supabase')
    }
    // ...and the settings check names the problem without echoing values.
    expect(validateSupabaseConfig(undefined, undefined)).toMatchObject({ ok: false })
    expect(validateSupabaseConfig('not a url', 'sb_publishable_abc')).toMatchObject({ ok: false })
    expect(validateSupabaseConfig('https://abc.supabase.co', 'sb_publishable_abc')).toMatchObject({ ok: true })
  })
})

describe('public Supabase settings', () => {
  it('requires the bare project URL: a path such as /rest/v1 is refused', () => {
    expect(validateSupabaseConfig('https://abc.supabase.co/rest/v1/', 'sb_publishable_abc')).toEqual({ ok: false, reason: 'url_has_path' })
    expect(validateSupabaseConfig('https://abc.supabase.co/rest/v1', 'sb_publishable_abc')).toEqual({ ok: false, reason: 'url_has_path' })
    expect(validateSupabaseConfig('https://abc.supabase.co?x=1', 'sb_publishable_abc')).toEqual({ ok: false, reason: 'url_has_path' })
    expect(validateSupabaseConfig('https://user:pw@abc.supabase.co', 'sb_publishable_abc')).toEqual({ ok: false, reason: 'url_has_path' })
    expect(validateSupabaseConfig(' https://abc.supabase.co/ ', 'sb_publishable_abc')).toEqual({ ok: true, url: 'https://abc.supabase.co', key: 'sb_publishable_abc' })
  })

  it('still refuses a secret key', () => {
    expect(validateSupabaseConfig('https://abc.supabase.co', 'sb_secret_abc')).toEqual({ ok: false, reason: 'privileged_key' })
  })
})

describe('the test run never reaches a hosted project', () => {
  it('tests always use demo data, whatever .env.local contains (vite.config.ts test.env)', async () => {
    const { dataSource } = await import('@/services')
    expect(dataSource).toBe('mock')
  })
})
