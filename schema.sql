-- SupabaseのSQL Editorで一度実行してください。
create table if not exists public.reports (
  id uuid primary key,
  report jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.reports enable row level security;
-- 公開クライアントにはテーブルの権限を与えません。
revoke all on table public.reports from anon, authenticated;
grant select, insert on table public.reports to service_role;
