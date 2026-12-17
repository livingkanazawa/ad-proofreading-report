'use strict';
// No answer key argument. Register the printed digest separately before scoring.
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {proofread} = require('../v4/proofread');
const [input, output] = process.argv.slice(2);
const result = proofread(JSON.parse(fs.readFileSync(input, 'utf8')));
const bytes = JSON.stringify(result, null, 2) + '\n';
fs.writeFileSync(output, bytes, {flag:'wx', mode:0o600});
console.log(createHash('sha256').update(bytes).digest('hex'));
