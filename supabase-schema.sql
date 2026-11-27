-- =====================================================================
-- 합동실 (Joint Office) · Supabase 스키마
-- 사용법: Supabase 프로젝트 → SQL Editor → 아래 전체 붙여넣기 → Run
-- =====================================================================

create extension if not exists pgcrypto;

create table if not exists public.members (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  role text not null default 'staff',       -- leader | staff
  kind text not null default 'pickle',      -- leader | pickle | chatgpt | claude | gemini
  emoji text default '🧩',
  color text default '#7c5cff',
  status text default 'ready',              -- online | ready | off
  created_at timestamptz default now()
);

create table if not exists public.memos (
  id text primary key default gen_random_uuid()::text,
  kind text not null default 'memo',        -- memo | todo
  text text not null,
  done boolean default false,
  done_at timestamptz,
  author_id text,
  author_name text,
  author_kind text,
  author_emoji text,
  author_color text,
  created_at timestamptz default now()
);

create table if not exists public.schedules (
  id text primary key default gen_random_uuid()::text,
  title text not null,
  date date not null,
  time text default '',
  assignee_id text,
  assignee_name text,
  assignee_emoji text,
  assignee_color text,
  status text default 'planned',            -- planned | doing | done
  note text default '',
  created_by text,
  created_at timestamptz default now()
);

create table if not exists public.messages (
  id text primary key default gen_random_uuid()::text,
  text text not null,
  author_id text,
  author_name text,
  author_kind text,
  author_emoji text,
  author_color text,
  role text default 'staff',                -- leader | staff
  kind text default 'chat',                 -- chat | system
  created_at timestamptz default now()
);

-- ---------------------------------------------------------------------
-- 접근 정책
-- 이 보드는 팀 내부 공유용으로 anon(공개) 키에 열어 둡니다.
-- 링크를 아무에게나 주지 않도록 주의하고, 필요하면 Supabase Auth 로 좁히세요.
-- ---------------------------------------------------------------------
alter table public.members   enable row level security;
alter table public.memos     enable row level security;
alter table public.schedules enable row level security;
alter table public.messages  enable row level security;

drop policy if exists joint_office_all on public.members;
drop policy if exists joint_office_all on public.memos;
drop policy if exists joint_office_all on public.schedules;
drop policy if exists joint_office_all on public.messages;

create policy joint_office_all on public.members   for all to anon using (true) with check (true);
create policy joint_office_all on public.memos     for all to anon using (true) with check (true);
create policy joint_office_all on public.schedules for all to anon using (true) with check (true);
create policy joint_office_all on public.messages  for all to anon using (true) with check (true);

create index if not exists schedules_date_idx on public.schedules (date);
create index if not exists memos_created_idx on public.memos (created_at desc);
create index if not exists messages_created_idx on public.messages (created_at);
