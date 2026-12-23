import { useId, type InputHTMLAttributes } from 'react'

interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'className'> {
  label: string
  hint?: string
  error?: string
}

export function TextField({ label, hint, error, id, ...props }: TextFieldProps) {
  const generatedId = useId()
  const inputId = id ?? `field-${label.replace(/\W+/g, '-').toLowerCase()}-${generatedId}`
  return (
    <div>
      <label htmlFor={inputId} className="block text-sm font-medium text-ink">
        {label}
      </label>
      <input
        {...props}
        id={inputId}
        aria-invalid={Boolean(error)} className="mt-1.5 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-sm placeholder:text-ink-subtle focus-ring"
      />
      {error ? <p role="alert" className="mt-1.5 text-xs text-rose-600 dark:text-rose-400">{error}</p> : hint && <p className="mt-1.5 text-xs text-ink-muted">{hint}</p>}
    </div>
  )
}
