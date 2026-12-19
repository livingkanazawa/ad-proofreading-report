-- Review only. Target: NEW ad-proofreading-v4-staging, verified by project ref.
-- Intentionally fails on an existing table. No production data import.
-- Ends in ROLLBACK. Do not execute against a hosted project without approval.
begin;

create table public.reports (
  id uuid primary key,
  report jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.reports enable row level security;

-- Remove inherited default grants on this table, including mutation rights.
revoke all privileges on table public.reports from public, anon, authenticated, service_role;
grant select, insert on table public.reports to service_role;

-- No permissive policy. Supabase service_role bypasses RLS but still needs grants.
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.reports'::regclass)
     or exists (select 1 from pg_policy where polrelid = 'public.reports'::regclass)
     or not exists (select 1 from pg_roles where rolname = 'service_role' and rolbypassrls)
     or not has_table_privilege('service_role','public.reports','SELECT')
     or not has_table_privilege('service_role','public.reports','INSERT')
     or has_table_privilege('service_role','public.reports','UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_table_privilege('anon','public.reports','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_table_privilege('authenticated','public.reports','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  then
    raise exception 'Unexpected staging access. Abort.';
  end if;
end;
$$;
rollback;
