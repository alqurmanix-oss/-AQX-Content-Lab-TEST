create table if not exists public.aqx_dream_sky_entries (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid null references auth.users(id) on delete cascade,
  guest_owner_hash text null,
  title text not null check (char_length(title) between 1 and 140),
  details text not null default '' check (char_length(details) <= 5000),
  category text not null default 'شخصي' check (category in ('شخصي','مشاريع','سفر','تعلم','إنجازات','أخرى')),
  status text not null default 'جديد' check (status in ('جديد','أعمل عليه','اقتربت','تحقق')),
  completed_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint aqx_dream_sky_owner_check check (
    (owner_user_id is not null and guest_owner_hash is null) or
    (owner_user_id is null and guest_owner_hash is not null)
  )
);
create index if not exists aqx_dream_sky_guest_owner_idx on public.aqx_dream_sky_entries (guest_owner_hash, updated_at desc) where owner_user_id is null;
create index if not exists aqx_dream_sky_user_owner_idx on public.aqx_dream_sky_entries (owner_user_id, updated_at desc) where owner_user_id is not null;
alter table public.aqx_dream_sky_entries enable row level security;
revoke all on public.aqx_dream_sky_entries from public, anon, authenticated;