'use strict';
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const config = require('./v4/runtime-config').startup(process.env);
const app = express();
const { attachCoverageAudit } = require('./v4/coverage-audit');
const { createReportReadGuard } = require('./v4/report-access');
app.disable('x-powered-by');
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function authorized(req) {
  const expected = config.REPORT_API_KEY;
  if (!expected) return false;
  const match = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (!match) return false;
  const actualHash = crypto.createHash('sha256').update(match[1]).digest();
  const expectedHash = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(actualHash, expectedHash);
}
function validReport(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const items = data.items ?? data.findings ?? data.issues ?? data['指摘事項'];
  return Array.isArray(items) && items.every(item => item && typeof item === 'object' && !Array.isArray(item));
}
async function supabaseRequest(query, options = {}) {
  const url = config.SUPABASE_URL;
  const key = config.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error('Supabase is not configured');
  const response = await fetch(`${url.replace(/\/+$/, '')}/rest/v1/reports${query}`, {
    ...options,
    redirect: 'error',
    headers: { apikey: key, 'Content-Type': 'application/json', ...options.headers },
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Supabase request failed (${response.status})`);
  const text = (await response.text()).trim();
  return text ? JSON.parse(text) : null;
}
async function saveReport(report) {
  report = attachCoverageAudit(report);
  const id = crypto.randomUUID();
  await supabaseRequest('', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ id, report }) });
  return id;
}
app.get('/auth-config', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const url = config.SUPABASE_URL;
  const publishableKey = config.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey || !publishableKey.startsWith('sb_publishable_')) return res.status(503).json({ error: 'Authentication is not configured.' });
  return res.json({ url, publishableKey });
});
app.get('/vendor/supabase.js', (req, res) => res.sendFile(path.join(__dirname, 'node_modules', '@supabase', 'supabase-js', 'dist', 'umd', 'supabase.js')));
for (const route of ['/login', '/oauth/consent']) {
  app.get(route, (req, res) => { res.set('Cache-Control', 'no-store'); res.set('Referrer-Policy', 'no-referrer'); res.sendFile(path.join(__dirname, 'public', 'auth.html')); });
}
async function readReport(id) {
  if (!uuidPattern.test(id)) throw new Error('Invalid report ID');
  const rows = await supabaseRequest(`?id=eq.${id}&select=report&limit=1`);
  return rows[0]?.report;
}
require('./mcp')(app, { saveReport, readReport, config });
app.post('/api/reports', (req, res, next) => {
  if (!config.REPORT_API_KEY) return res.status(503).json({ error: 'API authentication is not configured.' });
  if (!authorized(req)) return res.status(401).json({ error: 'Invalid or missing API key.' });
  next();
}, express.json({ limit: '10mb' }), async (req, res) => {
  if (!validReport(req.body)) return res.status(400).json({ error: 'Expected a JSON object with an items array of objects.' });
  try {
    const id = await saveReport(req.body);
    const reportUrl = `/reports/${id}`;
    return res.status(201).location(reportUrl).json({ id, reportUrl });
  } catch (err) {
    console.error('Report save failed:', err.message);
    return res.status(503).json({ error: 'Report storage is unavailable. Check server configuration and try again.' });
  }
});
app.get('/api/reports/:id', createReportReadGuard(config), async (req, res) => {
  if (!uuidPattern.test(req.params.id)) return res.status(404).json({ error: 'Report not found.' });
  try {
    const report = await readReport(req.params.id);
    if (!report) return res.status(404).json({ error: 'Report not found.' });
    return res.json(report);
  } catch (err) {
    console.error('Report retrieval failed:', err.message);
    return res.status(503).json({ error: 'Report storage is unavailable. Please try again later.' });
  }
});
app.get('/reports/:id', (req, res) => {
  if (!uuidPattern.test(req.params.id)) return res.status(404).send('レポートが見つかりません。');
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  return res.sendFile(path.join(__dirname, 'public', 'report.html'));
});
app.use(express.static(path.join(__dirname, 'public')));
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'JSON exceeds the 10 MB limit.' });
  console.error('Request failed'); return res.status(500).json({ error: 'Internal server error.' });
});
if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, config.MCP_BASE_URL ? '0.0.0.0' : '127.0.0.1', () => console.log(`広告校閲レポート: http://localhost:${port}`));
}
module.exports = app;
