/**
 * In-memory Supabase double for the Security Intelligence audit suites.
 *
 * Implements exactly the query shapes LeakLens issues — awaited select /
 * eq / in / order / limit chains, insert, upsert with onConflict — over
 * plain in-memory tables, so tests exercise the real persistence and
 * aggregation logic without a network. Row-level security itself is
 * enforced by Postgres and verified by migration probes (see migration
 * verification); these tests cover client-side ownership (user_id in
 * every payload) and query behaviour.
 */

export type FakeRow = Record<string, unknown>

export interface FakeCall {
  table: string
  op: 'select' | 'insert' | 'upsert' | 'update' | 'delete'
  payload?: FakeRow | FakeRow[]
}

interface FakeError {
  message: string
  code?: string
}

interface QueryState {
  eq: Array<[string, unknown]>
  isFilter: Array<[string, unknown]> | null
  inFilter: [string, unknown[]] | null
  order: { col: string; asc: boolean; nullsFirst: boolean } | null
  limit: number | null
  op: 'select' | 'insert' | 'upsert' | 'update' | 'delete'
  payload: FakeRow | null
  onConflict: string[]
  single: boolean
}

const state = {
  tables: {} as Record<string, FakeRow[]>,
  errors: {} as Record<string, FakeError | null>,
  calls: [] as FakeCall[],
  config: { authEnabled: true, ensureUserCalls: 0 },
}

/** Replace the fake database (fresh object per test). */
export function fakeReset(tables: Record<string, FakeRow[]>): void {
  state.tables = tables
  state.errors = {}
  state.calls = []
  state.config = { authEnabled: true, ensureUserCalls: 0 }
}

/** Live table map — assertions read it, tests may mutate it. */
export function fakeTables(): Record<string, FakeRow[]> {
  return state.tables
}

/** Live per-table error injection (e.g. errors.scans = { message }) */
export function fakeErrors(): Record<string, FakeError | null> {
  return state.errors
}

/** Live list of every write the app performed. */
export function fakeCalls(): FakeCall[] {
  return state.calls
}

/** Auth toggles (simulates anonymous sign-in disabled). */
export function fakeConfig(): { authEnabled: boolean; ensureUserCalls: number } {
  return state.config
}

function runSelect(table: string, st: QueryState) {
  const injected = state.errors[table]
  if (injected) return { data: null, error: injected, count: null }
  const rows = state.tables[table] ?? (state.tables[table] = [])
  let out = rows
    .filter((r) => {
      for (const [col, val] of st.eq) if (r[col] !== val) return false
      if (st.isFilter) {
        for (const [col, val] of st.isFilter) {
          const actual = r[col] === undefined ? null : r[col]
          if (actual !== val) return false
        }
      }
      if (st.inFilter) {
        const [col, vals] = st.inFilter
        if (!vals.includes(r[col])) return false
      }
      return true
    })
    .map((r) => ({ ...r }))
  if (st.order) {
    const { col, asc, nullsFirst } = st.order
    out.sort((a, b) => {
      const av = a[col]
      const bv = b[col]
      const an = av === null || av === undefined
      const bn = bv === null || bv === undefined
      if (an && bn) return 0
      if (an) return nullsFirst ? -1 : 1
      if (bn) return nullsFirst ? 1 : -1
      const cmp = (av as string | number) < (bv as string | number) ? -1 : 1
      return asc ? cmp : -cmp
    })
  }
  if (st.limit !== null) out = out.slice(0, st.limit)
  return { data: out, error: null, count: out.length }
}

/** supabase.from(table) — every chain method returns the awaitable builder. */
export function fakeFrom(table: string) {
  const st: QueryState = {
    eq: [],
    isFilter: null,
    inFilter: null,
    order: null,
    limit: null,
    op: 'select',
    payload: null,
    onConflict: [],
    single: false,
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const api: any = {
    select(_cols?: string) {
      return api
    },
    insert(row: FakeRow) {
      st.op = 'insert'
      st.payload = row
      return api
    },
    upsert(row: FakeRow, opts?: { onConflict?: string }) {
      st.op = 'upsert'
      st.payload = row
      st.onConflict = opts?.onConflict
        ? opts.onConflict.split(',').map((s) => s.trim())
        : []
      return api
    },
    update(row: FakeRow) {
      st.op = 'update'
      st.payload = row
      return api
    },
    delete() {
      st.op = 'delete'
      return api
    },
    eq(col: string, val: unknown) {
      st.eq.push([col, val])
      return api
    },
    is(col: string, val: unknown) {
      ;(st.isFilter ??= []).push([col, val])
      return api
    },
    in(col: string, vals: unknown[]) {
      st.inFilter = [col, vals]
      return api
    },
    order(
      col: string,
      opts?: { ascending?: boolean; nullsFirst?: 'first' | 'last' | null },
    ) {
      st.order = {
        col,
        asc: opts?.ascending !== false,
        nullsFirst: opts?.nullsFirst === 'first',
      }
      return api
    },
    limit(n: number) {
      st.limit = n
      return api
    },
    single() {
      st.single = true
      return api
    },
    then(onOk?: (v: unknown) => unknown, onErr?: (e: unknown) => unknown) {
      return Promise.resolve()
        .then(() => {
          const injected = state.errors[table]
          if (injected && st.op === 'select') {
            return { data: null, error: injected, count: null }
          }
          if (st.op === 'insert') {
            if (injected) return { data: null, error: injected, count: null }
            const payload = st.payload as FakeRow
            ;(state.tables[table] ??= []).push({ ...payload })
            state.calls.push({ table, op: 'insert', payload })
            return st.single
              ? { data: payload, error: null, count: 1 }
              : { data: null, error: null, count: 1 }
          }
          if (st.op === 'update') {
            if (injected) return { data: null, error: injected, count: null }
            const rows = state.tables[table] ?? (state.tables[table] = [])
            const matched = rows.filter(
              (r) =>
                st.eq.every(([col, val]) => r[col] === val) &&
                (st.isFilter ?? []).every(([col, val]) => {
                  const actual = r[col] === undefined ? null : r[col]
                  return actual === val
                }),
            )
            for (const row of matched) Object.assign(row, st.payload)
            state.calls.push({ table, op: 'update', payload: st.payload ?? undefined })
            return { data: matched.map((r) => ({ ...r })), error: null, count: matched.length }
          }
          if (st.op === 'delete') {
            if (injected) return { data: null, error: injected, count: null }
            const rows = state.tables[table] ?? (state.tables[table] = [])
            const keep = rows.filter((r) => !st.eq.every(([col, val]) => r[col] === val))
            state.tables[table] = keep
            state.calls.push({ table, op: 'delete' })
            return { data: null, error: null, count: rows.length - keep.length }
          }
          if (st.op === 'upsert') {
            if (injected) return { data: null, error: injected, count: null }
            const payload = st.payload as FakeRow
            const rows = (state.tables[table] ??= [])
            const existing =
              st.onConflict.length > 0
                ? rows.find((r) => st.onConflict.every((c) => r[c] === payload[c]))
                : undefined
            if (existing) Object.assign(existing, payload)
            else rows.push({ ...payload })
            state.calls.push({ table, op: 'upsert', payload })
            return { data: null, error: null, count: 1 }
          }
          return runSelect(table, st)
        })
        .then(onOk, onErr)
    },
  }
  return api
}

/** Mirrors src/lib/supabase.ts ensureUserId but offline: resolves to null
 *  on auth failure (never throws — that is the real contract). */
export async function fakeEnsureUserId(): Promise<string | null> {
  state.config.ensureUserCalls += 1
  return state.config.authEnabled ? 'user-a' : null
}

export function fakeIsConfigured(): boolean {
  return true
}
