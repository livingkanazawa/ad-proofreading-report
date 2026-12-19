const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const preview = readFileSync(require.resolve('../v4/staging-reports.preview.sql'), 'utf8');
const write = "insert into public.reports(id,report) values(gen_random_uuid(), '{}')";
const read = 'select report from public.reports';

test('staging reports initialization in isolated PostgreSQL', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create role extra_reader;
    alter default privileges grant all on tables to public, anon, authenticated, service_role;
  `);
  const absent = async () => assert.equal(
    (await db.query("select to_regclass('public.reports') as name")).rows[0].name, null);
  await db.exec(preview);
  await absent();

  async function rejected(pattern) {
    await assert.rejects(db.exec(preview), pattern);
    await db.exec('rollback');
  }
  await db.exec('alter default privileges grant select on tables to extra_reader');
  await rejected(/Unexpected staging access/);
  await absent();
  await db.exec('alter default privileges revoke select on tables from extra_reader');
  await db.exec('grant service_role to authenticated');
  await rejected(/Unexpected staging access/);
  await db.exec('revoke service_role from authenticated');

  await db.exec(preview.replace(/rollback;\s*$/, 'commit;'));
  await db.exec('set role service_role');
  await db.exec(write);
  assert.deepEqual((await db.query(read)).rows, [{report: {}}]);
  const mutations = ['delete from public.reports', "update public.reports set report='{}'",
    'truncate public.reports'];
  for (const sql of mutations) await assert.rejects(db.exec(sql), /permission denied/);
  await db.exec('reset role');
  await rejected(/public is not empty/);
  assert.equal((await db.query(read)).rows.length, 1);

  for (const role of ['anon', 'authenticated']) {
    await db.exec('set role ' + role);
    for (const sql of [read, write, ...mutations])
      await assert.rejects(db.exec(sql), /permission denied/);
    await db.exec('reset role');
    // Independently exercise RLS even if someone later grants table privileges.
    await db.exec('grant select, insert on public.reports to ' + role);
    await db.exec('set role ' + role);
    assert.deepEqual((await db.query(read)).rows, []);
    await assert.rejects(db.exec(write), /row-level security/);
    await db.exec('reset role');
  }
});
