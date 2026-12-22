-- AQX Ask: centralized time capsules
-- Apply this migration to Supabase project uwsqbpwukkbcmtedamwc.
-- Access is intentionally closed at the table level; route guest access through
-- a server-side Edge Function after validating ownership. Never expose service_role.

create table if not exists public.aqx_time_capsules (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid null references auth.users(id) on delete cascade,
  guest_owner_hash text null,
  message text not null,
  opens_at timestamptz not null,
  created_at timestamptz not null default now(),
  opened_at timestamptz null,
  constraint aqx_time_capsules_owner_check
    check (
      (owner_user_id is not null and guest_owner_hash is null)
      or
      (owner_user_id is null and guest_owner_hash is not null)
    ),
  constraint aqx_time_capsules_message_length
    check (char_length(message) between 1 and 10000)
);

create index if not exists aqx_time_capsules_user_due_idx
  on public.aqx_time_capsules (owner_user_id, opens_at)
  where opened_at is null;

create index if not exists aqx_time_capsules_guest_due_idx
  on public.aqx_time_capsules (guest_owner_hash, opens_at)
  where opened_at is null;

alter table public.aqx_time_capsules enable row level security;

-- No direct anon/authenticated table grants or policies are added here.
-- The existing login/session system remains untouched. A trusted Edge Function
-- must perform owner-scoped reads/writes and mark opened_at atomically.
