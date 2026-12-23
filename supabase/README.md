# LeakLens database

This folder holds the Supabase schema for LeakLens.

## Apply the migrations

**Option A — Supabase CLI (recommended for local dev):**

```bash
supabase db push
# or, to run a single file:
supabase db execute --file supabase/migrations/0001_init.sql
```

**Option B — Supabase dashboard:**

1. Open your project → **SQL Editor**.
2. Paste the contents of `migrations/0001_init.sql` and run it.

## Tables

### `scans`
One row per scan run by a user.

| column          | type        | notes                                   |
| --------------- | ----------- | --------------------------------------- |
| `id`            | uuid (pk)   | defaults to `gen_random_uuid()`         |
| `user_id`       | uuid (fk)   | references `auth.users(id)`             |
| `name`          | text        | scan name                               |
| `status`        | text        | `completed` / `failed` / `running`      |
| `files_scanned` | integer     | non-negative                            |
| `findings_count`| integer     | non-negative                            |
| `severity`      | text        | `low` / `medium` / `high` / `critical`  |
| `created_at`    | timestamptz | defaults to `now()`                     |

### `scan_findings`
Individual potential secrets flagged during a scan. **`masked_value` is required**
and must be masked — raw secret values are never stored.

| column         | type        | notes                                      |
| -------------- | ----------- | ------------------------------------------ |
| `id`           | uuid (pk)   |                                            |
| `scan_id`      | uuid (fk)   | references `scans(id)` on delete cascade   |
| `type`         | text        | e.g. `AWS Access Key ID`                   |
| `masked_value` | text        | masked, never the raw secret               |
| `file_name`    | text        | nullable                                   |
| `line_number`  | integer     | nullable, must be positive when set        |
| `severity`     | text        | `low` / `medium` / `high` / `critical`     |
| `created_at`   | timestamptz |                                            |

## Row Level Security

Both tables have RLS enabled. Users can only read and write rows that belong to
them (`auth.uid()` matches `scans.user_id`). Findings are scoped through their
parent scan.

## Privacy

The frontend never sends raw source code, actual secret values, API keys, or
passwords to Supabase. Only safe metadata (dates, names, counts, severity, and
masked values) is persisted.
