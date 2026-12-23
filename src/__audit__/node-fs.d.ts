// Minimal ambient declaration for the one node builtin the audit tests use.
// The repo does not ship @types/node; this keeps `npx tsc --noEmit` green.
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string
}
