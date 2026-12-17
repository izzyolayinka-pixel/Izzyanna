-- ============================================================
-- Izzyanna — Game tables. BULLETPROOF version: wipes any
-- existing policies on the game tables first, then rebuilds.
-- Paste the ENTIRE file into a NEW SQL Editor query and Run.
-- ============================================================

-- 0) Tables (create if missing)
create table if not exists game_state (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null unique references rooms(id) on delete cascade,
  mode text not null default 'questions',
  levels smallint[] not null default '{1,2,3,4}',
  phase text not null default 'lobby',
  picker_id uuid,
  question_id bigint references questions(id),
  round int not null default 0,
  used_numbers int[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists game_answers (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id) on delete cascade,
  round int not null,
  member_id uuid not null,
  kind text not null default 'text',
  body text,
  media_path text,
  created_at timestamptz not null default now(),
  unique(room_id, round, member_id)
);

-- 1) Nuke EVERY policy on the game tables, whatever its name
alter table game_state enable row level security;
alter table game_answers enable row level security;

do $$
declare r record;
begin
  for r in
    select c.relname as tbl, pol.polname as pname
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in ('game_state', 'game_answers')
  loop
    execute format('drop policy %I on public.%I', r.pname, r.tbl);
  end loop;
end $$;

-- 2) Fresh policies
do $$
begin
  execute 'create policy "members read game" on game_state for select using (is_member(room_id))';
  execute 'create policy "members update game" on game_state for update using (is_member(room_id)) with check (is_member(room_id))';
  execute 'create policy "members insert game" on game_state for insert with check (is_member(room_id))';
  execute 'create policy "members read answers" on game_answers for select using (is_member(room_id))';
  execute 'create policy "members insert answers" on game_answers for insert with check (is_member(room_id))';
  execute 'create policy "members update answers" on game_answers for update using (is_member(room_id)) with check (is_member(room_id))';
  execute 'create policy "members delete answers" on game_answers for delete using (is_member(room_id))';
end $$;

-- 3) Grants
grant select, insert, update on game_state to authenticated;
grant select, insert, update, delete on game_answers to authenticated;

-- 4) Realtime (skip if already added)
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and tablename = 'game_state') then
    alter publication supabase_realtime add table game_state;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and tablename = 'game_answers') then
    alter publication supabase_realtime add table game_answers;
  end if;
end $$;

-- 5) Question drawer RPC
create or replace function draw_question(p_room_id uuid, p_levels smallint[])
returns questions
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  q questions;
begin
  if not is_member(p_room_id) then
    raise exception 'not a member of this room';
  end if;

  select * into q
  from questions
  where level = any(p_levels)
    and not exists (
      select 1 from played_questions pq
      where pq.room_id = p_room_id and pq.question_id = questions.id
    )
  order by random()
  limit 1;

  if q.id is null then
    select * into q
    from questions
    where level = any(p_levels)
    order by random()
    limit 1;
  end if;

  if q.id is null then
    raise exception 'no questions found for the selected levels';
  end if;

  insert into played_questions (room_id, question_id)
  values (p_room_id, q.id)
  on conflict (room_id, question_id) do nothing;

  return q;
end;
$$;

grant execute on function draw_question(uuid, smallint[]) to authenticated;
