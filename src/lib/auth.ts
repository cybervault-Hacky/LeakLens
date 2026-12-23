import type { User } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './supabase'

/**
 * Real authentication on top of Supabase Auth only. No passwords are ever
 * stored, hashed, or handled outside `supabase.auth.*` calls — the browser
 * only ever sends credentials to the Supabase Auth server.
 *
 * Anonymous-visitor migration: visitors used to receive an anonymous
 * session whose id owned their rows. Signing up with email/password or
 * linking Google on that session (`updateUser` / `linkIdentity`) converts
 * it into a permanent account with the SAME auth.users id, so all scans,
 * findings, domains, schedules and preferences stay attached to the user.
 */

export type AuthSuccess = {
  ok: true
  user?: User | null
  /** True when the account exists but the email still needs confirming. */
  needsEmailConfirmation?: boolean
}

export type AuthFailure = { ok: false; error: string }

export type AuthResult = AuthSuccess | AuthFailure

function demoFailure(): AuthFailure {
  return { ok: false, error: 'Authentication is unavailable in demo mode — connect Supabase first.' }
}

/** Map raw Supabase/Auth errors to safe, actionable copy. Never leaks
 *  server internals beyond what helps the user fix the problem. */
export function friendlyAuthError(error: unknown, fallback = 'Authentication failed. Please try again.'): string {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string'
          ? (error as { message: string }).message
          : ''
  const lower = message.toLowerCase()
  if (lower.includes('invalid login credentials')) return 'Incorrect email or password. Please try again.'
  if (lower.includes('email not confirmed')) return 'Please confirm your email address first — check your inbox for the confirmation link.'
  if (lower.includes('user already registered')) return 'An account with this email already exists. Sign in instead.'
  if (lower.includes('already registered')) return 'This email is already in use. Sign in instead.'
  if (lower.includes('password should be at least')) return 'Your password does not meet the minimum requirements.'
  if (lower.includes('invalid email')) return 'Enter a valid email address.'
  if (lower.includes('email link is invalid') || lower.includes('expired')) return 'This link has expired or was already used. Request a new one.'
  if (lower.includes('rate limit') || lower.includes('too many')) return 'Too many attempts. Please wait a moment and try again.'
  if (lower.includes('failed to fetch') || lower.includes('network')) return 'Could not reach the sign-in service. Check your connection and try again.'
  if (lower.includes('provider is not enabled') || lower.includes('not enabled')) {
    return 'Google sign-in is not enabled for this project yet. Use email and password for now.'
  }
  if (lower.includes('identity already linked') || lower.includes('already linked')) {
    return 'This Google account is already linked to another account. Sign in with Google instead.'
  }
  if (lower.includes('user already exists')) return 'An account with this email already exists. Sign in instead.'
  return message && message.length <= 160 ? message : fallback
}

function callbackUrl(): string {
  return `${window.location.origin}/auth/callback`
}

function passwordResetUrl(): string {
  return `${window.location.origin}/reset-password`
}

async function currentSession() {
  if (!supabase) return null
  try {
    const { data } = await supabase.auth.getSession()
    return data.session ?? null
  } catch {
    return null
  }
}

/**
 * Sign up with email + password. If the visitor still holds an anonymous
 * session, convert it in place (same user id → data migration for free).
 * Otherwise create a fresh account; with email confirmation on, Supabase
 * returns a user without a session until the link is clicked.
 */
export async function signUpWithEmail(input: {
  name?: string
  email: string
  password: string
}): Promise<AuthResult> {
  if (!supabase || !isSupabaseConfigured) return demoFailure()
  const email = input.email.trim()
  const metadata = input.name?.trim()
    ? { display_name: input.name.trim(), full_name: input.name.trim() }
    : undefined

  try {
    const session = await currentSession()
    if (session?.user?.is_anonymous) {
      const { data, error } = await supabase.auth.updateUser({
        email,
        password: input.password,
        ...(metadata ? { data: metadata } : {}),
      })
      if (!error && data.user) {
        return { ok: true, user: data.user, needsEmailConfirmation: !data.user.email_confirmed_at }
      }
      // Linking failed (e.g. email already taken by a permanent account):
      // fall through to a normal sign-up so the error can be reported.
      if (error && friendlyAuthError(error).startsWith('An account with this email')) {
        return { ok: false, error: friendlyAuthError(error) }
      }
    }

    const { data, error } = await supabase.auth.signUp({
      email,
      password: input.password,
      options: {
        emailRedirectTo: callbackUrl(),
        ...(metadata ? { data: metadata } : {}),
      },
    })
    if (error) return { ok: false, error: friendlyAuthError(error) }
    // With confirmations enabled, signUp returns a user and NO session.
    return {
      ok: true,
      user: data.user,
      needsEmailConfirmation: Boolean(data.user && !data.session),
    }
  } catch (e) {
    return { ok: false, error: friendlyAuthError(e) }
  }
}

export async function signInWithEmail(input: { email: string; password: string }): Promise<AuthResult> {
  if (!supabase || !isSupabaseConfigured) return demoFailure()
  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: input.email.trim(),
      password: input.password,
    })
    if (error) return { ok: false, error: friendlyAuthError(error) }
    return { ok: true, user: data.user }
  } catch (e) {
    return { ok: false, error: friendlyAuthError(e) }
  }
}

/**
 * Google sign-in / sign-up. On an anonymous session, `linkIdentity`
 * attaches Google to the existing id (preserving visitor data); otherwise
 * a standard OAuth redirect is used. Requires the Google provider to be
 * enabled in the Supabase dashboard with a Google Cloud OAuth client.
 */
export async function signInWithGoogle(next?: string): Promise<AuthResult> {
  if (!supabase || !isSupabaseConfigured) return demoFailure()
  try {
    const session = await currentSession()
    if (session?.user?.is_anonymous) {
      const { data, error } = await supabase.auth.linkIdentity({
        provider: 'google',
        options: { redirectTo: callbackUrl() },
      })
      if (error) return { ok: false, error: friendlyAuthError(error) }
      // linkIdentity starts a browser redirect; nothing else to do.
      void data
      return { ok: true }
    }
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: callbackUrl() },
    })
    if (error) return { ok: false, error: friendlyAuthError(error) }
    void next
    return { ok: true }
  } catch (e) {
    return { ok: false, error: friendlyAuthError(e) }
  }
}

export async function requestPasswordReset(email: string): Promise<AuthResult> {
  if (!supabase || !isSupabaseConfigured) return demoFailure()
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: passwordResetUrl(),
    })
    if (error) return { ok: false, error: friendlyAuthError(error) }
    // Supabase deliberately does not reveal whether the address exists.
    return { ok: true }
  } catch (e) {
    return { ok: false, error: friendlyAuthError(e) }
  }
}

export async function updatePassword(password: string): Promise<AuthResult> {
  if (!supabase || !isSupabaseConfigured) return demoFailure()
  try {
    const { data, error } = await supabase.auth.updateUser({ password })
    if (error) return { ok: false, error: friendlyAuthError(error) }
    return { ok: true, user: data.user }
  } catch (e) {
    return { ok: false, error: friendlyAuthError(e) }
  }
}

export async function resendEmailConfirmation(email: string): Promise<AuthResult> {
  if (!supabase || !isSupabaseConfigured) return demoFailure()
  try {
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: email.trim(),
      options: { emailRedirectTo: callbackUrl() },
    })
    if (error) return { ok: false, error: friendlyAuthError(error) }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: friendlyAuthError(e) }
  }
}

export async function signOutUser(): Promise<AuthResult> {
  if (!supabase) return { ok: true }
  try {
    const { error } = await supabase.auth.signOut()
    if (error) return { ok: false, error: friendlyAuthError(error, 'Could not sign out. Please try again.') }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: friendlyAuthError(e, 'Could not sign out. Please try again.') }
  }
}

/** Only allow same-origin, in-app redirect targets after auth. */
export function safeNextPath(next: string | null | undefined): string {
  if (!next) return '/'
  if (!next.startsWith('/') || next.startsWith('//')) return '/'
  if (next.startsWith('/login') || next.startsWith('/signup') || next.startsWith('/auth/')) return '/'
  return next
}
