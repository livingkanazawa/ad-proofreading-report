'use strict';
// Run with node tools/research.cjs FILE.pdf [--ocr jpn+jpn_vert] [--search-approved]
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const {parseArgs} = require('node:util');
const {research} = require('../v4/research');

async function main() {
  const {values,positionals} = parseArgs({allowPositionals:true, options:{
    ocr:{type:'string'}, 'search-approved':{type:'boolean'}
  }});
  if (positionals.length !== 1) throw Error('Expected one PDF');
  const args = [path.join(__dirname,'prepare_review.py'),path.resolve(positionals[0])];
  if (values.ocr) {
    if (!/^[a-z_]+(\+[a-z_]+)*$/.test(values.ocr)) throw Error('Invalid OCR language');
    args.push('--ocr',values.ocr);
  }
  const env = {PATH:process.env.PATH,PYTHONPATH:process.env.PYTHONPATH,TESSDATA_PREFIX:process.env.TESSDATA_PREFIX};
  const review = JSON.parse(execFileSync('python3',args,{
    stdio:['ignore','pipe','ignore'],maxBuffer:4*1024*1024,timeout:300000,env
  }));
  const result = await research(review,values['search-approved'] ? process.env : {});
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
}
main().catch(()=>{console.error('PDF処理失敗。原稿、依存関係、OCR言語、入力上限を確認してください。'); process.exitCode=1;});
