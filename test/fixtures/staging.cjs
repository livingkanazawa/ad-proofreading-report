'use strict';
// Synthetic configuration. Never contact the URL, even during tests.
module.exports = {
  APP_ENV: 'staging', RENDER_GIT_BRANCH: 'v4-development',
  MCP_BASE_URL: 'https://staging.example.invalid',
  SUPABASE_URL: 'https://xxxxxxxxxxxxxxxxxxxx.supabase.co',
  MCP_ALLOWED_USER_ID: '11111111-2222-4333-8444-555555555555',
  MCP_ALLOWED_CLIENT_ID: 'client-test',
  SUPABASE_SECRET_KEY: 'sb_secret_' + 'x'.repeat(32),
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_' + 'y'.repeat(32),
  REPORT_API_KEY: 'z'.repeat(40)
};
