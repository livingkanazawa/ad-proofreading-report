'use strict';
// Print for manual review only. No network connection, no execution.
const {checkStaging} = require('../v4/staging');
function render(env) {
  checkStaging(env);
  return `-- Only for the independently verified staging project: ${env.SUPABASE_URL}
-- Intentionally refuse to replace any existing function.
create function public.v4_staging_access_token_hook(event jsonb)
returns jsonb language plpgsql stable as $$
declare claims jsonb := event->'claims';
begin
  if event->>'user_id' = '${env.MCP_ALLOWED_USER_ID}'
     and claims->>'client_id' = '${env.MCP_ALLOWED_CLIENT_ID}' then
    claims := jsonb_set(claims, '{aud}', to_jsonb('${env.MCP_BASE_URL}/mcp'::text));
    event := jsonb_set(event, '{claims}', claims);
  end if;
  return event;
end;
$$;
grant usage on schema public to supabase_auth_admin;
revoke execute on function public.v4_staging_access_token_hook(jsonb) from public, anon, authenticated;
grant execute on function public.v4_staging_access_token_hook(jsonb) to supabase_auth_admin;`;
}
if (require.main === module) console.log(render(process.env));
module.exports = {render};
