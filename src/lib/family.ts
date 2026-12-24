import { supabase, isSupabaseConfigured } from './supabase'

/**
 * Family Safety — membership, invitations and consent.
 *
 * Privacy rules enforced here (and by RLS in migration 0009):
 *  - No one joins without accepting an invitation (explicit consent).
 *  - Family membership grants NO access to another member's scans,
 *    findings, reports or settings — those tables are strictly owner-scoped.
 *  - Invitation codes are random 128-bit values; only a SHA-256 hash is
 *    stored, so a leaked table read does not reveal usable codes.
 *  - Owners can remove members and revoke pending invitations.
 */

export type FamilyRole = 'owner' | 'admin' | 'member'

export interface FamilyGroup {
  id: string
  name: string
  createdBy: string
  createdAt: string
}

export interface FamilyMember {
  id: string
  groupId: string
  userId: string
  email: string | null
  role: FamilyRole
  joinedAt: string
}

export interface FamilyInvitation {
  id: string
  groupId: string
  inviteeEmail: string
  role: FamilyRole
  status: 'pending' | 'accepted' | 'rejected' | 'revoked'
  createdAt: string
  /** Pending invitations expire after 7 days (migration 0010). */
  expiresAt?: string
}

export type FamilyResult<T> =
  | { ok: true; data?: T }
  | { ok: false; reason: 'demo' | 'auth' | 'error'; detail?: string }

export function generateInviteCode(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function hashInviteCode(code: string): Promise<string> {
  const data = new TextEncoder().encode(code.trim().toLowerCase())
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function validateFamilyName(name: string): string | null {
  const value = name.trim()
  if (!value) return 'Enter a name for the family group.'
  if (value.length > 60) return 'Group name must be 60 characters or fewer.'
  return null
}

export function validateInviteEmail(email: string): string | null {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) return 'Enter a valid email address.'
  return null
}

function notDemo(): boolean {
  return Boolean(supabase && isSupabaseConfigured)
}

export async function createFamilyGroup(name: string): Promise<FamilyResult<FamilyGroup>> {
  if (!notDemo()) return { ok: false, reason: 'demo' }
  // Groups and the initial owner membership are created atomically by the
  // create_family_group SECURITY DEFINER RPC (migration 0010). Direct
  // family_members inserts are no longer permitted by RLS.
  const { data, error } = await supabase!.rpc('create_family_group', { p_name: name.trim() })
  if (error) return { ok: false, reason: 'error', detail: error.message }
  const payload = data as { ok?: boolean; code?: string; error?: string; id?: string; name?: string; created_by?: string; created_at?: string } | null
  if (!payload?.ok || !payload.id) {
    return { ok: false, reason: payload?.code === 'unauthenticated' ? 'auth' : 'error', detail: payload?.error ?? 'Could not create the group.' }
  }
  return {
    ok: true,
    data: { id: payload.id, name: payload.name ?? name.trim(), createdBy: payload.created_by ?? '', createdAt: payload.created_at ?? new Date().toISOString() },
  }
}

export async function loadMyFamilyGroups(): Promise<FamilyResult<FamilyGroup[]>> {
  if (!notDemo()) return { ok: false, reason: 'demo' }
  const { data, error } = await supabase!
    .from('family_groups')
    .select('*')
    .order('created_at', { ascending: false })
  if (error || !data) return { ok: false, reason: 'error', detail: error?.message ?? 'Could not load family groups.' }
  return {
    ok: true,
    data: data.map((row) => ({ id: row.id, name: row.name, createdBy: row.created_by, createdAt: row.created_at })),
  }
}

export async function loadFamilyMembers(groupId: string): Promise<FamilyResult<FamilyMember[]>> {
  if (!notDemo()) return { ok: false, reason: 'demo' }
  const { data, error } = await supabase!
    .from('family_members')
    .select('*')
    .eq('group_id', groupId)
    .order('joined_at', { ascending: true })
  if (error || !data) return { ok: false, reason: 'error', detail: error?.message ?? 'Could not load members.' }
  return {
    ok: true,
    data: data.map((row) => ({
      id: row.id,
      groupId: row.group_id,
      userId: row.user_id,
      email: row.email ?? null,
      role: row.role as FamilyRole,
      joinedAt: row.joined_at,
    })),
  }
}

export async function inviteFamilyMember(groupId: string, inviteeEmail: string, role: Exclude<FamilyRole, 'owner'>): Promise<FamilyResult<{ code: string }>> {
  if (!notDemo()) return { ok: false, reason: 'demo' }
  const code = generateInviteCode()
  const codeHash = await hashInviteCode(code)
  const { error } = await supabase!.from('family_invitations').insert({
    group_id: groupId,
    invitee_email: inviteeEmail.trim().toLowerCase(),
    role,
    code_hash: codeHash,
    status: 'pending',
  })
  if (error) return { ok: false, reason: 'error', detail: error.message }
  return { ok: true, data: { code } }
}

export async function loadMyInvitations(): Promise<FamilyResult<FamilyInvitation[]>> {
  if (!notDemo()) return { ok: false, reason: 'demo' }
  const { data: userData } = await supabase!.auth.getUser()
  const email = userData.user?.email?.toLowerCase()
  if (!email) return { ok: false, reason: 'auth', detail: 'Sign in to see invitations.' }
  const { data, error } = await supabase!
    .from('family_invitations')
    .select('*')
    .eq('invitee_email', email)
    .order('created_at', { ascending: false })
  if (error || !data) return { ok: false, reason: 'error', detail: error?.message ?? 'Could not load invitations.' }
  return {
    ok: true,
    data: data.map((row) => ({
      id: row.id,
      groupId: row.group_id,
      inviteeEmail: row.invitee_email,
      role: row.role as FamilyRole,
      status: row.status as FamilyInvitation['status'],
      createdAt: row.created_at,
      expiresAt: (row as { expires_at?: string }).expires_at,
    })),
  }
}

/**
 * Accept an invitation through the accept_family_invitation SECURITY
 * DEFINER RPC (migration 0010). All authorization — JWT identity, invitee
 * email match, pending status, expiry, and the SHA-256 code check — happens
 * server-side. The client never supplies a role or group id, and direct
 * family_members inserts are denied by RLS.
 */
export async function acceptInvitation(invitationId: string, code: string): Promise<FamilyResult<void>> {
  if (!notDemo()) return { ok: false, reason: 'demo' }
  const { data, error } = await supabase!.rpc('accept_family_invitation', {
    p_invitation_id: invitationId,
    p_code: code.trim(),
  })
  if (error) return { ok: false, reason: 'error', detail: error.message }
  const payload = data as { ok?: boolean; code?: string; error?: string } | null
  if (!payload?.ok) {
    return { ok: false, reason: payload?.code === 'unauthenticated' ? 'auth' : 'error', detail: payload?.error ?? 'Could not accept the invitation.' }
  }
  return { ok: true }
}

export async function rejectInvitation(invitationId: string): Promise<FamilyResult<void>> {
  if (!notDemo()) return { ok: false, reason: 'demo' }
  const { error } = await supabase!.from('family_invitations').update({ status: 'rejected' }).eq('id', invitationId)
  if (error) return { ok: false, reason: 'error', detail: error.message }
  return { ok: true }
}

export async function removeFamilyMember(memberId: string): Promise<FamilyResult<void>> {
  if (!notDemo()) return { ok: false, reason: 'demo' }
  const { error } = await supabase!.from('family_members').delete().eq('id', memberId)
  if (error) return { ok: false, reason: 'error', detail: error.message }
  return { ok: true }
}

export async function revokeInvitation(invitationId: string): Promise<FamilyResult<void>> {
  if (!notDemo()) return { ok: false, reason: 'demo' }
  const { error } = await supabase!.from('family_invitations').update({ status: 'revoked' }).eq('id', invitationId)
  if (error) return { ok: false, reason: 'error', detail: error.message }
  return { ok: true }
}
