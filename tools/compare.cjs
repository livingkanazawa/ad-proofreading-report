'use strict';
// Offline comparison only. The caller supplies independently collected reference values.
const { explainComparison, FIELDS } = require('../v4/coverage-audit');
const checks = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const results = checks.map(check => {
  if (!FIELDS.includes(check.field)) throw new Error('Unknown comparison field');
  return {...check, ...explainComparison(check.field, check.printed_value, check.official_value)};
});
process.stdout.write(JSON.stringify(results));
