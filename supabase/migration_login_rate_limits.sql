-- ============================================================================
-- KHANTE PINTE — Server-Enforced Login Brute-Force Protection (5 attempts -> 12 min hold)
-- ============================================================================
create table if not exists public.login_rate_limits (
  rate_key text primary key,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.login_rate_limits enable row level security;
revoke all on table public.login_rate_limits from public, anon, authenticated;
grant all on table public.login_rate_limits to service_role;

drop policy if exists login_rate_limits_deny_all on public.login_rate_limits;
create policy login_rate_limits_deny_all on public.login_rate_limits
  for all to anon, authenticated
  using (false)
  with check (false);
