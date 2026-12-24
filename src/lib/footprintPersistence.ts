import { supabase, isSupabaseConfigured } from './supabase'
import { ensureUserId } from './supabase'
import type { FootprintAnalysis } from './footprint'

export interface FootprintHistoryItem {
  id: string
  url: string
  host: string
  signalCount: number
  exposureLevel: 'low' | 'medium' | 'high'
  createdAt: string
}

export type FootprintStoreResult<T> =
  | { ok: true; data?: T }
  | { ok: false; reason: 'demo' | 'auth' | 'error'; detail?: string }

/** User-controlled history of completed checks (owner-only via RLS). */
export async function saveFootprintCheck(analysis: FootprintAnalysis, exposureLevel: FootprintHistoryItem['exposureLevel']): Promise<FootprintStoreResult<{ id: string }>> {
  if (!supabase || !isSupabaseConfigured) return { ok: false, reason: 'demo' }
  const userId = await ensureUserId()
  if (!userId) return { ok: false, reason: 'auth', detail: 'Sign in to save check history.' }
  const { data, error } = await supabase
    .from('footprint_checks')
    .insert({
      user_id: userId,
      url: analysis.url,
      host: analysis.host,
      signal_count: analysis.signals.length,
      exposure_level: exposureLevel,
      signals: analysis.signals,
    })
    .select('id')
    .single()
  if (error || !data) return { ok: false, reason: 'error', detail: error?.message ?? 'Could not save the check.' }
  return { ok: true, data: { id: data.id } }
}

export async function loadFootprintHistory(): Promise<FootprintStoreResult<FootprintHistoryItem[]>> {
  if (!supabase || !isSupabaseConfigured) return { ok: false, reason: 'demo' }
  const userId = await ensureUserId()
  if (!userId) return { ok: false, reason: 'auth', detail: 'Sign in to view check history.' }
  const { data, error } = await supabase
    .from('footprint_checks')
    .select('id, url, host, signal_count, exposure_level, created_at')
    .order('created_at', { ascending: false })
    .limit(20)
  if (error || !data) return { ok: false, reason: 'error', detail: error?.message ?? 'Could not load history.' }
  return {
    ok: true,
    data: data.map((row) => ({
      id: row.id,
      url: row.url,
      host: row.host,
      signalCount: row.signal_count,
      exposureLevel: row.exposure_level as FootprintHistoryItem['exposureLevel'],
      createdAt: row.created_at,
    })),
  }
}

export async function deleteFootprintCheck(id: string): Promise<FootprintStoreResult<void>> {
  if (!supabase || !isSupabaseConfigured) return { ok: false, reason: 'demo' }
  const { error } = await supabase.from('footprint_checks').delete().eq('id', id)
  if (error) return { ok: false, reason: 'error', detail: error.message }
  return { ok: true }
}
