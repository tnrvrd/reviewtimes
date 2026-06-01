-- ============================================================
-- The App Review Index — database schema
-- Run this in the Supabase SQL Editor.
-- ============================================================

-- ------------------------------------------------------------
-- Table: review_reports
-- ------------------------------------------------------------
create table if not exists review_reports (
  id            bigint generated always as identity primary key,
  type          text        not null check (type in ('first','update')),
  queue_hours   numeric     not null check (queue_hours  >= 0 and queue_hours  <= 1440),
  review_hours  numeric     not null check (review_hours >= 0 and review_hours <= 1440),
  rejected      int         not null default 0 check (rejected in (0,1,2)),
  category      text,
  ip_hash       text,
  created_at    timestamptz not null default now(),

  -- both stages cannot be zero at the same time
  constraint total_time_positive check (queue_hours + review_hours > 0)
);

-- Index to make the Edge Function's per-IP / per-day lookup fast.
create index if not exists review_reports_ip_created_idx
  on review_reports (ip_hash, created_at);

-- Index for ordering the feed by recency.
create index if not exists review_reports_created_idx
  on review_reports (created_at);

-- ------------------------------------------------------------
-- Row Level Security
-- ------------------------------------------------------------
alter table review_reports enable row level security;

-- Anyone may READ all reports.
drop policy if exists "public read" on review_reports;
create policy "public read"
  on review_reports for select
  using (true);

-- NOTE: there is intentionally NO insert / update / delete policy
-- for the anon role.
--   * Direct INSERT with the anon key is therefore impossible —
--     all writes must go through the submit-report Edge Function,
--     which uses the service_role key and enforces rate limiting.
--   * UPDATE / DELETE are impossible for everyone except the project
--     owner working from the Supabase dashboard.
-- This is what guarantees that existing data can never be altered.

-- ------------------------------------------------------------
-- Role grants
-- ------------------------------------------------------------
-- New Supabase projects (the "publishable + secret" key model) do
-- not automatically grant public-schema table access to the roles
-- below. RLS policies don't help if the role lacks the underlying
-- table grant, so we set them explicitly:
--   * anon         — frontend reads (counts, list, distribution)
--   * service_role — Edge Function rate-limit lookup + insert
grant select on public.review_reports to anon;
grant select, insert on public.review_reports to service_role;

-- ============================================================
-- Done. Next: deploy the submit-report Edge Function.
-- ============================================================
