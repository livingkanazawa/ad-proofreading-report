"""Generate and predict a fresh synthetic newspaper using independent answer files.

Prediction receives only the PDF and mock search/page fixtures. No real ads,
network, credentials or answer key are used by the prediction stage.
"""
import argparse
import hashlib
import html
import json
import random
import secrets
import subprocess
from datetime import datetime, timezone
from pathlib import Path

import fitz
if __package__:
    from .prepare_review import prepare
    from .discovery import discover
else:
    from prepare_review import prepare
    from discovery import discover

ROOT = Path(__file__).resolve().parents[1]
WORDS = ('青雲', '白鳥', '春風', '若葉', '夕空', '白雲', '風車', '水玉',
         '山川', '明月', '北山', '松林', '桜山', '銀河', '緑野', '花園',
         '星空', '晴海', '朝日', '紅葉', '川辺', '東雲', '森丘', '小鳥',
         '雪原', '月影', '森風', '水音', '青葉', '夕凪', '金星', '秋月')
FIELDS = ('company_name', 'representative', 'title', 'address', 'phone', 'fax', 'url')


def write_json(path, value):
    with path.open('x', encoding='utf8') as f:
        json.dump(value, f, ensure_ascii=False, indent=2)


def generate(root, seed=None):
    root.mkdir(parents=True, exist_ok=False)
    materials = root/'materials'
    materials.mkdir()
    pages = materials/'profiles'
    pages.mkdir()
    rng = random.Random(seed if seed is not None else secrets.randbits(64))
    labels = list(FIELDS)*3 + [None]*9
    rng.shuffle(labels)
    ads, catalog = [], {}
    address_cases = 0
    with fitz.open() as doc:
        for i, field in enumerate(labels):
            if i % 4 == 0:
                page = doc.new_page(width=650, height=470)
            x, y = 15+(i%2)*310, 15+((i%4)//2)*220
            rect = fitz.Rect(x, y, x+310, y+220)
            page.draw_rect(rect)
            company = '株式会社架空'+WORDS[i]
            # Fixed-length but varied values; all are explicitly fictional.
            n = rng.randint(1, 8)
            tail = rng.randint(1000, 8999)
            official = dict(company_name=company, representative='青木一郎',
                            title='代表取締役社長', address=f'架空市緑町{n}丁目12番3号',
                            phone=f'099-123-{tail}', fax=f'099-456-{tail}',
                            url=f'https://f{i}.invalid/Home')
            printed = dict(official)
            # Non-errors intentionally use conventional alternate address and
            # telephone formatting. The answer key never calls the comparator.
            printed['address'] = f'架空市緑町{n}-12-3'
            if rng.randrange(2):
                printed['phone'] = official['phone'].replace('-', '－')
            if field == 'company_name':
                printed[field] = company[:-1]+'光'
            elif field == 'representative':
                printed[field] = '青木二郎'
            elif field == 'title':
                printed[field] = '代表取締役会長'
            elif field == 'address':
                printed[field] = f'架空市緑町{n+1}-12-3'
            elif field == 'phone':
                printed[field] = f'099-123-{tail+1}'
            if field == 'fax':
                printed[field] = f'099-456-{tail+1}'
            elif field == 'url':
                printed[field] = official[field].replace('/Home', '/home')
            elif rng.randrange(2):
                printed['fax'] = official['fax'].replace('-', '－')
            # Exercise separately printed building/floor lines on all cases.
            # Alternate between a street error and a floor-only error to ensure
            # the shortened street cannot hide a seeded building discrepancy.
            floor = 2 + i % 4
            official['address'] += f' 架空ビル{floor}階'
            if field == 'address':
                address_cases += 1
            if field == 'address' and address_cases % 2:
                printed['address'] = f'架空市緑町{n}-12-3'
                printed['address'] += f'\n架空ビル{floor+1}F'
            else:
                printed['address'] += f'\n架空ビル{floor}F'
            # All seeded address mismatches, plus random other frames, omit
            # the address label just as compact newspaper ads often do.
            address_line = printed['address'] if field == 'address' or rng.randrange(2) else '住所 '+printed['address']
            phone_line = printed['phone'] if field == 'phone' or rng.randrange(2) else '電話（代表） '+printed['phone']
            lines = [printed['company_name'], printed['title']+' '+printed['representative'],
                     *address_line.splitlines(), phone_line, 'FAX '+printed['fax'], 'URL '+printed['url'], '合成検証専用']
            for j,line in enumerate(lines):
                page.insert_text((x+12,y+25+j*25), line, fontname='japan', fontsize=15 if j==0 else 9 if line.startswith('URL ') else 12)
            url = f'https://fixture-{i}.invalid/company'
            # Simulated search results are a separate input (not the answer key).
            # A name typo may still receive the plausible official-site lead.
            file = f'{i}.html'
            catalog[printed['company_name']] = [url,file]
            rows = [('会社名',official['company_name']),('代表者',official['title']+' '+official['representative']),
                    ('本社所在地',official['address']),('電話番号',official['phone']),('FAX番号',official['fax']),('URL',official['url'])]
            (pages/file).write_text('<table>'+''.join(f'<tr><th>{k}</th><td>{html.escape(v)}</td></tr>' for k,v in rows)+'</table>',encoding='utf8')
            errors = [dict(field=field,original=printed[field],suggestion=official[field])] if field else []
            ads.append(dict(page=i//4+1,bbox=list(rect),advertiser=printed['company_name'],text='\n'.join(lines),errors=errors))
        path = materials/'ads.pdf'
        doc.save(path,deflate=True)
    write_json(materials/'catalog.json',catalog)
    write_json(root/'key.json',dict(document_id=hashlib.sha256(path.read_bytes()).hexdigest(),dataset='synthetic',
               reviewer='synthetic-generator',reviewed_at=datetime.now(timezone.utc).isoformat(),ads=ads))


def predict(materials, output, ocr=None):
    catalog = json.loads((materials/'catalog.json').read_text(encoding='utf8'))
    pages = {url:materials/'profiles'/file for url,file in catalog.values()}
    review = prepare(materials/'ads.pdf', ocr)
    # Mocked-search testing only. Keep every candidate unapproved and run the
    # same budgeted discovery in internal batches; no key is read.
    entries = []
    for i in range(0,len(review['slots']),10):
        entries.extend(discover(review['slots'][i:i+10],set(catalog),
          search=lambda name:[catalog[name][0]] if name in catalog else [],
          load=lambda url:pages[url].read_text(encoding='utf8')))
    script = """const fs=require('fs'), {createHash}=require('crypto');
const [review,entries]=JSON.parse(fs.readFileSync(0,'utf8'));
const result=require('./v4/research').draft(review,entries);
const bytes=JSON.stringify(result,null,2)+'\\n';
fs.writeFileSync(process.argv[1],bytes,{flag:'wx',mode:0o600});
console.log(createHash('sha256').update(bytes).digest('hex'));"""
    return subprocess.check_output(['node','-e',script,str(output.resolve())],cwd=ROOT,input=json.dumps([review,entries]),text=True).strip()


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest='action',required=True)
    g=sub.add_parser('generate')
    g.add_argument('root',type=Path)
    g.add_argument('--seed',type=int)
    p=sub.add_parser('predict')
    p.add_argument('materials',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--ocr')
    args=parser.parse_args()
    if args.action=='generate':
        generate(args.root,args.seed)
    else:
        print(predict(args.materials,args.output,args.ocr))
