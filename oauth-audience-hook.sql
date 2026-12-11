-- 実行前に両方の値をSupabase Dashboardで確認して書き換えてください。
-- 既存のCustom Access Token Hookがある場合は上書きせず統合作業が必要です。
create or replace function public.mcp_access_token_hook(event jsonb)
returns jsonb language plpgsql stable as $$
declare
  claims jsonb := event->'claims';
  allowed_user text := 'YOUR_USER_UUID';
  allowed_client text := 'YOUR_OAUTH_CLIENT_ID';
begin
  if event->>'user_id' = allowed_user
     and coalesce(event->>'client_id', claims->>'client_id') = allowed_client then
    claims := jsonb_set(claims, '{aud}', to_jsonb('https://ad-proofreading-report.onrender.com/mcp'::text));
    event := jsonb_set(event, '{claims}', claims);
  end if;
  return event;
end;
$$;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.mcp_access_token_hook(jsonb) to supabase_auth_admin;
revoke execute on function public.mcp_access_token_hook(jsonb) from public, anon, authenticated;
