'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const mount = require('../mcp');
const { attachCoverageAudit } = require('../v4/coverage-audit');

test('MCP reads back saved reports without duplicate writes', async t => {
  process.env.MCP_BASE_URL = 'https://example.invalid';
  process.env.SUPABASE_URL = 'https://db.invalid';
  process.env.MCP_ALLOWED_USER_ID = 'fixture';
  const app = express();
  let authorized = false, writes = 0, stored, mode;
  // Simulate a previously validated user only in this in-memory test app.
  app.use((req, res, next) => { req.mcpAuthorized = authorized; next(); });
  mount(app, {
    async saveReport(data) {
      writes++;
      stored = attachCoverageAudit(data);
      return 'test-id';
    },
    async readReport(id) {
      assert.equal(id, 'test-id');
      if (mode === 'unavailable') throw new Error('offline');
      if (mode === 'missing') return undefined;
      if (mode === 'mismatch') return {...stored, items:[{}]};
      return structuredClone(stored);
    }
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await require('node:events').once(server, 'listening');
  async function call(args={items:[],advertiserManifest:[{slot_id:'A',advertiser:'Sample'}],verificationChecks:[]}) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
      method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{
        name:'create_proofreading_report',arguments:args
      }})
    });
    return (await res.json()).result;
  }
  assert.equal((await call()).isError,true);
  assert.equal(writes,0);
  authorized = true;
  for (mode of ['verified','missing','mismatch','unavailable']) {
    const result = (await call()).structuredContent;
    assert.equal(result.readback,mode);
    assert.equal(result.reportUrl,'https://example.invalid/reports/test-id');
    assert.equal(stored.audit_v4.pending.length,5);
  }
  assert.equal(writes,4);
  // A publication-date-specific report must retain the source timeline on save,
  // not silently collapse it into the currently displayed company profile.
  mode='verified';
  const checkDate='2026-12-22';
  const sources=[{url:'https://example.invalid/news',checked_at:checkDate,claim:'2027年1月1日付 青木二郎 就任'}];
  const verification={slot_id:'A',field:'representative',status:'discrepancy',printed_value:'青木一郎',official_value:'青木二郎',
    official_timeline:[{value:'青木二郎',effective_from:'2027-01-01',sources}],sources,
    time_basis:'official_timeline',comparison_date:'2027-01-01',effective_from:'2027-01-01'};
  const result=await call({items:[],reviewedAt:checkDate,publication_date:'2027-01-01',
    advertiserManifest:[{slot_id:'A',advertiser:'Sample',applicable_fields:['representative'],original_text:'代表者 青木一郎'}],
    verificationChecks:[verification]});
  assert.equal(result.structuredContent.readback,'verified');
  assert.equal(stored.publication_date,'2027-01-01');
  assert.deepEqual(stored.verificationChecks[0].official_timeline,verification.official_timeline);
  assert.equal(stored.audit_v4.coverage.compared_fields,1);
  assert.equal(writes,5);
});
