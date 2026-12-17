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
  async function call() {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/mcp`, {
      method:'POST', headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{
        name:'create_proofreading_report',arguments:{items:[],advertiserManifest:[{slot_id:'A',advertiser:'Sample'}],verificationChecks:[]}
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
});
