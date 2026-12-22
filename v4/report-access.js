'use strict';

// The browser presents a Supabase Auth *user* JWT, never the storage secret or
// the report-registration API key. Only the independently approved user may
// access this single-user staging database.
function createReportReadGuard(config, fetchUser = (...args) => fetch(...args)) {
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    const deny = status => res.status(status).json({ error: status === 401
      ? 'Login required.' : status === 403 ? 'Report access denied.' : 'Authentication is unavailable.' });
    const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(req.get('Authorization') || '');
    if (!match || match[1].length > 16384) return deny(401);
    if (!config.SUPABASE_URL || !config.SUPABASE_PUBLISHABLE_KEY || !config.MCP_ALLOWED_USER_ID) return deny(503);
    try {
      // Auth's /user endpoint validates the JWT on the trusted project server.
      const response = await fetchUser(config.SUPABASE_URL + '/auth/v1/user', {
        method: 'GET', redirect: 'error', cache: 'no-store',
        headers: { apikey: config.SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + match[1] },
        signal: AbortSignal.timeout(10000)
      });
      if ([400, 401, 403].includes(response.status)) return deny(401);
      if (!response.ok) return deny(503);
      const user = await response.json();
      if (!user || user.id !== config.MCP_ALLOWED_USER_ID || user.is_anonymous === true) return deny(403);
    } catch { return deny(503); }
    return next();
  };
}
module.exports = { createReportReadGuard };
