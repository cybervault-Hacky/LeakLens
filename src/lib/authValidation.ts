/**
 * Client-side auth validation. Supabase Auth remains the authority (it
 * enforces its own password policy server-side); these checks only give
 * immediate, specific feedback before a network round-trip.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function validateEmail(email: string): string | null {
  const value = email.trim()
  if (!value) return 'Enter your email address.'
  if (!EMAIL_RE.test(value)) return 'Enter a valid email address.'
  if (value.length > 254) return 'That email address is too long.'
  return null
}

export function validatePassword(password: string): string | null {
  if (!password) return 'Enter a password.'
  if (password.length < 8) return 'Password must be at least 8 characters.'
  if (!/[A-Za-z]/.test(password)) return 'Password must include at least one letter.'
  if (!/\d/.test(password)) return 'Password must include at least one number.'
  return null
}

export function validatePasswordConfirmation(password: string, confirmation: string): string | null {
  if (!confirmation) return 'Confirm your password.'
  if (password !== confirmation) return 'Passwords do not match.'
  return null
}

export function validateDisplayName(name: string): string | null {
  const value = name.trim()
  if (value.length > 80) return 'Display name must be 80 characters or fewer.'
  return null
}
