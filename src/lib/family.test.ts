// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'

// Simulated tests: the Supabase client is mocked. These verify the client
// goes exclusively through the SECURITY DEFINER RPCs (migration 0010) and
// maps server-side authorization failures correctly. They do NOT exercise
// live RLS — that requires authenticated accounts against the real DB.
const fake = vi.hoisted(() => ({
  rpc: vi.fn(),
  update: vi.fn(),
  insert: vi.fn(),
}))

vi.mock('./supabase', () => ({
  supabase: {
    rpc: fake.rpc,
    from: () => ({
      update: (values: Record<string, unknown>) => ({
        eq: () => fake.update(values),
      }),
      insert: (values: Record<string, unknown>) => fake.insert(values),
      select: () => ({
        eq: () => ({ order: () => ({ data: [], error: null }) }),
        order: () => ({ data: [], error: null }),
      }),
    }),
    auth: { getUser: async () => ({ user: { email: 'member@example.com' } }) },
  },
  isSupabaseConfigured: true,
}))

import {
  acceptInvitation,
  createFamilyGroup,
  generateInviteCode,
  hashInviteCode,
  rejectInvitation,
  revokeInvitation,
  validateFamilyName,
  validateInviteEmail,
} from './family'

beforeEach(() => {
  fake.rpc.mockReset()
  fake.update.mockReset()
  fake.insert.mockReset()
  fake.update.mockResolvedValue({ error: null })
})

describe('createFamilyGroup — RPC only', () => {
  it('creates via create_family_group and never touches family_members directly', async () => {
    fake.rpc.mockResolvedValue({
      data: { ok: true, id: 'g1', name: 'Family', created_by: 'u1', created_at: '2026-01-01T00:00:00Z' },
      error: null,
    })
    const result = await createFamilyGroup('Family')
    expect(result.ok).toBe(true)
    expect(fake.rpc).toHaveBeenCalledWith('create_family_group', { p_name: 'Family' })
    expect(fake.insert).not.toHaveBeenCalled()
  })

  it('surfaces server-side auth errors', async () => {
    fake.rpc.mockResolvedValue({ data: { ok: false, code: 'unauthenticated', error: 'Sign in to create a family group.' }, error: null })
    expect(await createFamilyGroup('Family')).toMatchObject({ ok: false, reason: 'auth' })
  })
})

describe('acceptInvitation — server-side authorization', () => {
  it('accepts through the RPC with only the invitation id and code', async () => {
    fake.rpc.mockResolvedValue({ data: { ok: true, group_id: 'g1', role: 'member' }, error: null })
    const result = await acceptInvitation('inv-1', '  AB12CD  ')
    expect(result.ok).toBe(true)
    expect(fake.rpc).toHaveBeenCalledWith('accept_family_invitation', { p_invitation_id: 'inv-1', p_code: 'AB12CD' })
    // No direct table writes: membership + status are set inside the RPC.
    expect(fake.insert).not.toHaveBeenCalled()
    expect(fake.update).not.toHaveBeenCalled()
  })

  it.each([
    ['bad_code', 'wrong code'],
    ['expired', 'expired invitation'],
    ['email_mismatch', 'wrong email'],
    ['not_pending', 'already accepted / reused invitation'],
    ['not_found', 'unknown invitation'],
    ['already_member', 'duplicate join'],
  ])('maps server rejection %s (%s)', async (code, _label) => {
    fake.rpc.mockResolvedValue({ data: { ok: false, code, error: `Server says: ${code}` }, error: null })
    const result = await acceptInvitation('inv-1', 'whatever')
    expect(result).toMatchObject({ ok: false, reason: 'error', detail: `Server says: ${code}` })
  })
})

describe('reject / revoke go through the restricted update policy', () => {
  it('reject sets status rejected', async () => {
    await rejectInvitation('inv-1')
    expect(fake.update).toHaveBeenCalledWith({ status: 'rejected' })
  })
  it('revoke sets status revoked', async () => {
    await revokeInvitation('inv-1')
    expect(fake.update).toHaveBeenCalledWith({ status: 'revoked' })
  })
})

describe('invitation codes and validation', () => {
  it('generates unique 32-hex-character codes', () => {
    const codes = new Set(Array.from({ length: 50 }, () => generateInviteCode()))
    expect(codes.size).toBe(50)
    for (const code of codes) expect(code).toMatch(/^[0-9a-f]{32}$/)
  })

  it('hashing is deterministic, case-insensitive and trims whitespace', async () => {
    expect(await hashInviteCode('Ab12Cd')).toBe(await hashInviteCode('  ab12cd '))
    expect(await hashInviteCode('ab12cd')).not.toBe(await hashInviteCode('ab12ce'))
  })

  it('validates names and emails', () => {
    expect(validateFamilyName('')).toBeTruthy()
    expect(validateFamilyName('x'.repeat(61))).toBeTruthy()
    expect(validateFamilyName('The Family')).toBeNull()
    expect(validateInviteEmail('not-an-email')).toBeTruthy()
    expect(validateInviteEmail('a@b.co')).toBeNull()
  })
})
