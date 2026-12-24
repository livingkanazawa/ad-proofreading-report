'use strict';
// Synthetic configuration; tests must never send requests to this database.
const stage = require('./staging.cjs');
module.exports = {
  APP_ENV:'production', RENDER_GIT_BRANCH:'main',
  MCP_BASE_URL:'https://company.example.invalid', RENDER_EXTERNAL_URL:'https://company.example.invalid',
  SUPABASE_URL:'https://pppppppppppppppppppp.supabase.co',
  MCP_ALLOWED_USER_ID:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  MCP_ALLOWED_CLIENT_ID:'company-client',
  SUPABASE_SECRET_KEY:'sb_secret_' + 'm'.repeat(32),
  SUPABASE_PUBLISHABLE_KEY:'sb_publishable_' + 'n'.repeat(32),
  REPORT_API_KEY:'o'.repeat(40),
  V4_STAGING_MCP_BASE_URL:stage.MCP_BASE_URL,
  V4_STAGING_SUPABASE_URL:stage.SUPABASE_URL,
  V4_STAGING_USER_ID:stage.MCP_ALLOWED_USER_ID,
  V4_STAGING_CLIENT_ID:stage.MCP_ALLOWED_CLIENT_ID
};
