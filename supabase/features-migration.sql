-- Features batch: chat polls, location pins, couple status

-- Polls: stored as jsonb on the message — {question, options:[{text, votes:[authId,...]}]}
alter table messages add column if not exists poll jsonb;

-- Location pins
alter table messages add column if not exists lat double precision;
alter table messages add column if not exists lng double precision;

-- Couple mood/status shown under each member's name
alter table members add column if not exists status text;

-- Per-chat wallpaper + bubble color (synced via room_prefs)
alter table room_prefs add column if not exists chat_wall text;
alter table room_prefs add column if not exists chat_bubble text;

-- Anniversary date ('YYYY-MM-DD') for the Us-tab countdown
alter table room_prefs add column if not exists anniversary text;
