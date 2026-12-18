-- Reply-to support for chat messages (swipe-to-reply / quoted replies)
alter table messages add column if not exists reply_to uuid references messages(id) on delete set null;

-- WhatsApp-style delivery/read receipts
alter table messages add column if not exists delivered_at timestamptz;
alter table messages add column if not exists read_at timestamptz;

-- Pulse kinds: 'pulse' (thinking of you) vs 'game' (call to play)
alter table pulses add column if not exists kind text not null default 'pulse';
