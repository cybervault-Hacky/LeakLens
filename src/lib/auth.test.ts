// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  session: null as null | { user: Record<string, unknown> },
  calls: [] as Array<{ method: string; args: unknown[] }>,
  results: {} as Record<string, { data?: unknown; error?: { message: string } | null }>,
}))

vi.mock('./supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: fake.session } }),
      signUp: async (args: unknown) => {
        fake.calls.push({ method: 'signUp', args: [args] })
        return fake.results.signUp ?? { data: { user: { id: 'u1' }, session: null }, error: null }
      },
      signInWithPassword: async (args: unknown) => {
        fake.calls.push({ method: 'signInWithPassword', args: [args] })
        return fake.results.signInWithPassword ?? { data: { user: { id: 'u1' } }, error: null }
      },
      signInWithOAuth: async (args: unknown) => {
        fake.calls.push({ method: 'signInWithOAuth', args: [args] })
        return fake.results.signInWithOAuth ?? { data: {}, error: null }
      },
      linkIdentity: async (args: unknown) => {
        fake.calls.push({ method: 'linkIdentity', args: [args] })
        return fake.results.linkIdentity ?? { data: {}, error: null }
      },
      updateUser: async (args: unknown) => {
        fake.calls.push({ method: 'updateUser', args: [args] })
        return fake.results.updateUser ?? { data: { user: { id: 'u1' } }, error: null }
      },
      resetPasswordForEmail: async (...args: unknown[]) => {
        fake.calls.push({ method: 'resetPasswordForEmail', args })
        return fake.results.resetPasswordForEmail ?? { data: {}, error: null }
      },
      resend: async (args: unknown) => {
        fake.calls.push({ method: 'resend', args: [args] })
        return fake.results.resend ?? { data: {}, error: null }
      },
      signOut: async () => ({ error: null }),
    },
  },
}))

import {
  friendlyAuthError,
  requestPasswordReset,
  safeNextPath,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
  updatePassword,
} from './auth'

beforeEach(() => {
  fake.session = null
  fake.calls.length = 0
  fake.results = {}
})

describe('signInWithEmail', () => {
  it('signs in with trimmed email', async () => {
    const result = await signInWithEmail({ email: '  dev@x.com ', password: 'Str0ng1!' })
    expect(result.ok).toBe(true)
    expect(fake.calls[0].args[0]).toMatchObject({ email: 'dev@x.com' })
  })

  it('maps invalid credentials to friendly copy', async () => {
    fake.results.signInWithPassword = {
      data: null,
      error: { message: 'Invalid login credentials' },
    }
    const result = await signInWithEmail({ email: 'dev@x.com', password: 'wrong' })
    expect(result).toEqual({ ok: false, error: 'Incorrect email or password. Please try again.' })
  })
})

describe('signUpWithEmail — anonymous migration', () => {
  it('converts an anonymous session in place (same user id) instead of creating a new account', async () => {
    fake.session = { user: { id: 'anon-1', is_anonymous: true } }
    fake.results.updateUser = { data: { user: { id: 'anon-1', email_confirmed_at: null } }, error: null }
    const result = await signUpWithEmail({ email: 'dev@x.com', password: 'Str0ng1!' })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected success')
    expect(result.needsEmailConfirmation).toBe(true)
    expect(fake.calls.map((c) => c.method)).toEqual(['updateUser'])
  })

  it('creates a fresh account when there is no anonymous session', async () => {
    const result = await signUpWithEmail({ name: 'Dev', email: 'dev@x.com', password: 'Str0ng1!' })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected success')
    expect(result.needsEmailConfirmation).toBe(true) // no session until confirmed
    expect(fake.calls[0].method).toBe('signUp')
    expect(fake.calls[0].args[0]).toMatchObject({ options: { data: { display_name: 'Dev' } } })
  })

  it('reports an existing account instead of falling through to signUp', async () => {
    fake.session = { user: { id: 'anon-1', is_anonymous: true } }
    fake.results.updateUser = { data: null, error: { message: 'User already registered' } }
    const result = await signUpWithEmail({ email: 'taken@x.com', password: 'Str0ng1!' })
    expect(result.ok).toBe(false)
    expect(fake.calls.map((c) => c.method)).toEqual(['updateUser'])
  })
})

describe('signInWithGoogle', () => {
  it('links Google to an anonymous session, preserving its id', async () => {
    fake.session = { user: { id: 'anon-1', is_anonymous: true } }
    const result = await signInWithGoogle()
    expect(result.ok).toBe(true)
    expect(fake.calls[0].method).toBe('linkIdentity')
    expect(fake.calls[0].args[0]).toMatchObject({ provider: 'google' })
  })

  it('uses a standard OAuth redirect for signed-out visitors', async () => {
    const result = await signInWithGoogle()
    expect(result.ok).toBe(true)
    expect(fake.calls[0].method).toBe('signInWithOAuth')
  })
})

describe('password reset', () => {
  it('requests a reset email pointing at /reset-password', async () => {
    const result = await requestPasswordReset('dev@x.com')
    expect(result.ok).toBe(true)
    expect(fake.calls[0].args[0]).toBe('dev@x.com')
    expect(fake.calls[0].args[1]).toMatchObject({ redirectTo: expect.stringContaining('/reset-password') })
  })

  it('updates the password through Supabase Auth only', async () => {
    const result = await updatePassword('NewPass1!')
    expect(result.ok).toBe(true)
    expect(fake.calls[0]).toMatchObject({ method: 'updateUser', args: [{ password: 'NewPass1!' }] })
  })
})

describe('friendlyAuthError / safeNextPath', () => {
  it('translates known Supabase messages', () => {
    expect(friendlyAuthError(new Error('Email not confirmed'))).toMatch(/confirm your email/i)
    expect(friendlyAuthError(new Error('Failed to fetch'))).toMatch(/Could not reach/i)
  })

  it('rejects open-redirect targets', () => {
    expect(safeNextPath('//evil.example')).toBe('/')
    expect(safeNextPath('https://evil.example')).toBe('/')
    expect(safeNextPath('/login')).toBe('/')
    expect(safeNextPath('/findings')).toBe('/findings')
    expect(safeNextPath(null)).toBe('/')
  })
})
