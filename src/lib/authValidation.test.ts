import { describe, expect, it } from 'vitest'
import {
  validateDisplayName,
  validateEmail,
  validatePassword,
  validatePasswordConfirmation,
} from './authValidation'

describe('validateEmail', () => {
  it('accepts a normal address and trims whitespace', () => {
    expect(validateEmail('  dev@company.com ')).toBeNull()
  })
  it('rejects empty and malformed addresses', () => {
    expect(validateEmail('')).toMatch(/email/i)
    expect(validateEmail('not-an-email')).toMatch(/valid email/i)
    expect(validateEmail('a@b')).toMatch(/valid email/i)
  })
})

describe('validatePassword', () => {
  it('accepts 8+ chars with a letter and a number', () => {
    expect(validatePassword('Str0ngPass')).toBeNull()
  })
  it('rejects short, letter-only and number-only passwords', () => {
    expect(validatePassword('short1')).toMatch(/at least 8/i)
    expect(validatePassword('onlyletters')).toMatch(/number/i)
    expect(validatePassword('12345678')).toMatch(/letter/i)
    expect(validatePassword('')).toMatch(/Enter a password/i)
  })
})

describe('validatePasswordConfirmation', () => {
  it('matches only when equal and non-empty', () => {
    expect(validatePasswordConfirmation('Str0ng1!', 'Str0ng1!')).toBeNull()
    expect(validatePasswordConfirmation('Str0ng1!', 'Str0ng1?')).toMatch(/match/i)
    expect(validatePasswordConfirmation('Str0ng1!', '')).toMatch(/Confirm/i)
  })
})

describe('validateDisplayName', () => {
  it('allows empty (optional) and caps length', () => {
    expect(validateDisplayName('')).toBeNull()
    expect(validateDisplayName('A'.repeat(81))).toMatch(/80/i)
  })
})
