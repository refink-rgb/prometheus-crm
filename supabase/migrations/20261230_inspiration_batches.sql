-- Approved batches for the add-inspiration-ads Edge Function.
-- Holds only a batch's SHA-256 fingerprint. The function refuses any upload
-- whose body does not match a registered row. RLS is on with no policies, so
-- only the service role and the database owner can register or read rows.
create table if not exists public.inspiration_batches (
  sha256 text primary key check (sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'registered'
    check (status in ('registered', 'running', 'done', 'failed')),
  note text,
  result jsonb,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
-- One upload at a time: the library index is a single file.
create unique index if not exists inspiration_batches_one_running
  on public.inspiration_batches ((true)) where status = 'running';
alter table public.inspiration_batches enable row level security;
revoke all on public.inspiration_batches from anon, authenticated;
