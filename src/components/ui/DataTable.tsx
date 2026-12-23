import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'

export type Column<T> = {
  key: string
  header: string
  align?: 'left' | 'right' | 'center'
  render: (row: T) => ReactNode
  headerClassName?: string
  cellClassName?: string
}

function alignClass(align?: 'left' | 'right' | 'center'): string {
  if (align === 'right') return 'text-right'
  if (align === 'center') return 'text-center'
  return 'text-left'
}

export function DataTable<T extends { id: string }>({
  columns,
  rows,
  emptyState,
}: {
  columns: Column<T>[]
  rows: T[]
  emptyState?: ReactNode
}) {
  if (rows.length === 0 && emptyState) {
    return (
      <div className="overflow-hidden rounded-xl border border-line bg-surface">{emptyState}</div>
    )
  }

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-line bg-surface-2">
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  className={cn(
                    'whitespace-nowrap px-4 py-2.5 text-[11px] font-medium uppercase tracking-wide text-ink-subtle',
                    alignClass(c.align),
                    c.headerClassName,
                  )}
                >
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.id}
                className="border-b border-line transition-colors last:border-0 hover:bg-surface-2"
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={cn(
                      'whitespace-nowrap px-4 py-3 text-ink',
                      alignClass(c.align),
                      c.cellClassName,
                    )}
                  >
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
