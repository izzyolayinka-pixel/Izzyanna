-- ============================================================
-- Izzyanna — push notification triggers
-- Fires the `notify` edge function on new messages & pulses.
-- Safe to run multiple times.
-- ============================================================

create extension if not exists pg_net;

-- Shared trigger function: POSTs the new row to the notify function.
create or replace function public.notify_push()
returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  payload jsonb;
begin
  payload := jsonb_build_object('table', TG_ARGV[0], 'record', to_jsonb(NEW));
  perform net.http_post(
    url := 'https://hiomnnabjxivydzfoskc.supabase.co/functions/v1/notify',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer sb_publishable_cldVX1EgcmjaHOLtohLF6Q_XNEmxS6Q'
    ),
    body := payload
  );
  return NEW;
end;
$$;

-- messages → "new message" push
drop trigger if exists trg_notify_message on public.messages;
create trigger trg_notify_message
  after insert on public.messages
  for each row execute function public.notify_push('messages');

-- pulses → "sent you a pulse" push
drop trigger if exists trg_notify_pulse on public.pulses;
create trigger trg_notify_pulse
  after insert on public.pulses
  for each row execute function public.notify_push('pulses');
