-- ============================================================
-- Izzyanna — Batch: mini-games extras, vault, themes, push subs
-- Safe to run multiple times.
-- ============================================================

-- 1) Room prefs: synced theme + custom background image
create table if not exists room_prefs (
  room_id uuid primary key references rooms(id) on delete cascade,
  theme text not null default 'dark',          -- 'dark' | 'light' | 'custom'
  bg_image text,                               -- storage path for custom bg
  updated_at timestamptz not null default now()
);

alter table room_prefs enable row level security;

do $$
declare r record;
begin
  for r in
    select pol.polname as pname
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'room_prefs'
  loop
    execute format('drop policy %I on public.room_prefs', r.pname);
  end loop;
end $$;

do $$
begin
  execute 'create policy "members read prefs" on room_prefs for select using (is_member(room_id))';
  execute 'create policy "members insert prefs" on room_prefs for insert with check (is_member(room_id))';
  execute 'create policy "members update prefs" on room_prefs for update using (is_member(room_id)) with check (is_member(room_id))';
end $$;

grant select, insert, update on room_prefs to authenticated;

-- 2) Shared drawing canvas — one row per finished stroke
create table if not exists canvas_strokes (
  id bigint generated always as identity primary key,
  room_id uuid not null references rooms(id) on delete cascade,
  member_id uuid not null,
  points jsonb not null,          -- [[x,y], ...] normalized 0..1
  color text not null default '#e8b4b8',
  width smallint not null default 4,
  created_at timestamptz not null default now()
);
create index if not exists canvas_strokes_room_idx on canvas_strokes (room_id, id);

alter table canvas_strokes enable row level security;

do $$
declare r record;
begin
  for r in
    select pol.polname as pname
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'canvas_strokes'
  loop
    execute format('drop policy %I on public.canvas_strokes', r.pname);
  end loop;
end $$;

do $$
begin
  execute 'create policy "members read strokes" on canvas_strokes for select using (is_member(room_id))';
  execute 'create policy "members insert strokes" on canvas_strokes for insert with check (is_member(room_id))';
  execute 'create policy "members delete strokes" on canvas_strokes for delete using (is_member(room_id))';
end $$;

grant select, insert, delete on canvas_strokes to authenticated;

-- 3) Memory vault — archived game answers (filled when a new game starts)
create table if not exists game_vault (
  id bigint generated always as identity primary key,
  room_id uuid not null references rooms(id) on delete cascade,
  mode text,
  round int,
  member_id uuid,
  member_name text,
  question_prompt text,
  kind text,
  body text,
  media_path text,
  created_at timestamptz not null default now()
);
create index if not exists game_vault_room_idx on game_vault (room_id, id desc);

alter table game_vault enable row level security;

do $$
declare r record;
begin
  for r in
    select pol.polname as pname
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'game_vault'
  loop
    execute format('drop policy %I on public.game_vault', r.pname);
  end loop;
end $$;

do $$
begin
  execute 'create policy "members read vault" on game_vault for select using (is_member(room_id))';
  execute 'create policy "members insert vault" on game_vault for insert with check (is_member(room_id))';
end $$;

grant select, insert on game_vault to authenticated;

-- 3b) Tag answers with their question so the vault can show context
alter table game_answers add column if not exists question_id bigint;

-- 4) Push subscriptions (needed by the notify edge function)
create table if not exists push_subscriptions (
  id bigint generated always as identity primary key,
  endpoint text not null unique,
  keys jsonb not null,
  member_id uuid,
  room_id uuid references rooms(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table push_subscriptions enable row level security;

do $$
declare r record;
begin
  for r in
    select pol.polname as pname
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'push_subscriptions'
  loop
    execute format('drop policy %I on public.push_subscriptions', r.pname);
  end loop;
end $$;

do $$
begin
  execute 'create policy "members manage own subs" on push_subscriptions for all using (is_member(room_id)) with check (is_member(room_id))';
end $$;

grant select, insert, update, delete on push_subscriptions to authenticated;

-- 5) Question manager — room members may add questions (content is global)
do $$
begin
  if not exists (
    select 1 from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'questions' and pol.polname = 'members add questions'
  ) then
    execute 'create policy "members add questions" on questions for insert with check (exists (select 1 from members m where m.auth_id = auth.uid()))';
  end if;
end $$;

-- 6) Realtime for the new tables
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'room_prefs') then
    alter publication supabase_realtime add table room_prefs;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'canvas_strokes') then
    alter publication supabase_realtime add table canvas_strokes;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'game_vault') then
    alter publication supabase_realtime add table game_vault;
  end if;
end $$;
