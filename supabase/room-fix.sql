-- Fix "Room is full" / "Already in a room" after app reinstalls.
-- Members whose app hasn't checked in (heartbeat) for 24h are treated as gone —
-- uninstalled apps, abandoned rooms — and their push subscriptions are removed too.

create or replace function public.purge_stale_members(p_room_id uuid default null)
returns void
language sql
security definer
set search_path = public, extensions
as $$
  delete from push_subscriptions ps
  where ps.member_id in (
    select id from members
    where (p_room_id is null or room_id = p_room_id)
      and coalesce(last_seen, created_at) < now() - interval '24 hours'
  );
  delete from members
  where (p_room_id is null or room_id = p_room_id)
    and coalesce(last_seen, created_at) < now() - interval '24 hours';
$$;

create or replace function join_room(p_pin text, p_name text)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare rid uuid;
begin
  -- forget ghosts first: stale members shouldn't block joining
  perform purge_stale_members(null);

  if exists (select 1 from members where auth_id = auth.uid()) then
    raise exception 'Already in a room';
  end if;
  select id into rid from rooms where pin_hash = crypt(p_pin, pin_hash);
  if rid is null then raise exception 'Invalid PIN'; end if;
  if (select count(*) from members where room_id = rid) >= 2 then
    raise exception 'Room is full';
  end if;
  insert into members(room_id, auth_id, name) values (rid, auth.uid(), p_name);
  return rid;
end $$;

create or replace function create_room(p_pin text, p_name text)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare rid uuid;
begin
  perform purge_stale_members(null);

  if exists (select 1 from members where auth_id = auth.uid()) then
    raise exception 'Already in a room';
  end if;
  insert into rooms(pin_hash) values (crypt(p_pin, gen_salt('bf'))) returning id into rid;
  insert into members(room_id, auth_id, name) values (rid, auth.uid(), p_name);
  return rid;
end $$;

-- leaving also cleans up this member's push subscriptions (no ghost notifications)
create or replace function leave_room()
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  delete from push_subscriptions
  where member_id in (select id from members where auth_id = auth.uid());
  delete from members where auth_id = auth.uid();
end $$;
