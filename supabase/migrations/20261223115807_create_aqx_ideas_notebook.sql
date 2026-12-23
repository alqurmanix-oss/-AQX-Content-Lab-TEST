create table if not exists public.aqx_ideas_notebook_entries (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid references auth.users(id) on delete cascade,
  guest_owner_hash text,
  title text not null check (char_length(title) between 1 and 140),
  content text not null check (char_length(content) between 1 and 15000),
  category text not null default 'ملاحظة' check (category in ('فكرة مشروع','إبداع','سؤال','هدف','ملاحظة','أخرى')),
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint aqx_ideas_notebook_owner_check check (
    (owner_user_id is not null and guest_owner_hash is null)
    or (owner_user_id is null and guest_owner_hash ~ '^[a-f0-9]{64}$')
  )
);
create index if not exists aqx_ideas_notebook_user_created_idx on public.aqx_ideas_notebook_entries (owner_user_id, created_at desc) where owner_user_id is not null;
create index if not exists aqx_ideas_notebook_guest_created_idx on public.aqx_ideas_notebook_entries (guest_owner_hash, created_at desc) where guest_owner_hash is not null;
alter table public.aqx_ideas_notebook_entries enable row level security;
revoke all on table public.aqx_ideas_notebook_entries from anon, authenticated;