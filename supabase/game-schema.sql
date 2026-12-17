-- ============================================================
-- Izzyanna — Game tables (Pick a Number + mini-games)
-- Run this ENTIRE file in Supabase SQL Editor. Safe to re-run.
-- Requires: rooms, members, questions, played_questions tables
--           and the is_member(uuid) function from the main schema.
-- ============================================================

-- One row per room: the current game state
create table if not exists game_state (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null unique references rooms(id) on delete cascade,
  mode text not null default 'questions',      -- questions | matcher | likelier | confession | dilemma
  levels smallint[] not null default '{1,2,3,4}',
  phase text not null default 'lobby',         -- lobby | picking | answering | revealed
  picker_id uuid,                              -- members.id whose turn it is
  question_id bigint references questions(id),
  round int not null default 0,
  used_numbers int[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table game_state enable row level security;

drop policy if exists "members read game" on game_state;
drop policy if exists "members update game" on game_state;
drop policy if exists "members insert game" on game_state;

create policy "members read game" on game_state for select
  using (is_member(room_id));
create policy "members update game" on game_state for update
  using (is_member(room_id)) with check (is_member(room_id));
create policy "members insert game" on game_state for insert
  with check (is_member(room_id));

grant select, insert, update on game_state to authenticated;

-- Secret answers — one per player per round, hidden until reveal
create table if not exists game_answers (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id) on delete cascade,
  round int not null,
  member_id uuid not null,
  kind text not null default 'text',           -- text | voice | photo | yes | maybe | no | me | partner | a | b
  body text,
  media_path text,
  created_at timestamptz not null default now(),
  unique(room_id, round, member_id)
);

alter table game_answers enable row level security;

drop policy if exists "members read answers" on game_answers;
drop policy if exists "members insert answers" on game_answers;
drop policy if exists "members update answers" on game_answers;
drop policy if exists "members delete answers" on game_answers;

create policy "members read answers" on game_answers for select
  using (is_member(room_id));
create policy "members insert answers" on game_answers for insert
  with check (is_member(room_id));
create policy "members update answers" on game_answers for update
  using (is_member(room_id)) with check (is_member(room_id));
create policy "members delete answers" on game_answers for delete
  using (is_member(room_id));

grant select, insert, update, delete on game_answers to authenticated;

-- Realtime (skip if already added)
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

-- Draw a random unplayed question for the room's chosen levels.
-- Marks it played immediately so it can never repeat (deck reset = delete played_questions rows).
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

  -- Deck exhausted: fall back to the full level pool so the game never stalls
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
