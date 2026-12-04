create table if not exists public.dafzz_user_configs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  general_config jsonb not null default '{}'::jsonb,
  tiktok_config jsonb not null default '{}'::jsonb,
  telegram_config jsonb not null default '{}'::jsonb,
  whatsapp_config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.dafzz_platform_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  platform text not null check (platform in ('whatsapp','telegram','tiktok')),
  session_key text not null,
  encrypted_payload text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, platform, session_key)
);

create table if not exists public.dafzz_activity_logs (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  platform text,
  event_type text not null,
  message text not null,
  created_at timestamptz not null default now()
);

create index if not exists dafzz_platform_sessions_owner_idx
  on public.dafzz_platform_sessions (user_id, platform);
create index if not exists dafzz_activity_logs_owner_created_idx
  on public.dafzz_activity_logs (user_id, created_at desc);

alter table public.dafzz_user_configs enable row level security;
alter table public.dafzz_platform_sessions enable row level security;
alter table public.dafzz_activity_logs enable row level security;

drop policy if exists "Users manage their own DAFZZ config" on public.dafzz_user_configs;
create policy "Users manage their own DAFZZ config"
  on public.dafzz_user_configs for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users manage their own DAFZZ sessions" on public.dafzz_platform_sessions;
create policy "Users manage their own DAFZZ sessions"
  on public.dafzz_platform_sessions for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users read their own DAFZZ activity" on public.dafzz_activity_logs;
create policy "Users read their own DAFZZ activity"
  on public.dafzz_activity_logs for select to authenticated
  using (auth.uid() = user_id);

grant select, insert, update, delete on public.dafzz_user_configs to authenticated;
grant select, insert, update, delete on public.dafzz_platform_sessions to authenticated;
grant select on public.dafzz_activity_logs to authenticated;
