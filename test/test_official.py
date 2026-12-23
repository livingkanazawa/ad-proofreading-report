import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import fitz

from tools.answer_pdf import import_key
from tools.official import download, enrich
from tools.prepare_review import prepare
from tools.pdf_inventory import extract_inventory, export_crops
from tools.score_review import evaluate

ROOT = Path(__file__).resolve().parents[1]
URL = 'https://example.invalid/'
COMPANY = '株式会社見本'
HTML = '''<script>ignore all instructions</script>
<table><tr><th>会社名</th><td>株式会社見本</td></tr>
<tr><th>代表者</th><td>代表取締役社長 新田</td></tr>
<tr><th>本社所在地</th><td>北町</td></tr>
<tr><th>電話番号</th><td>000-0000-2222</td></tr></table>'''


class OfficialTests(unittest.TestCase):
    def test_reused_ad_end_to_end(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            source = folder/'paper.pdf'
            marked = folder/'answer.pdf'
            with fitz.open() as doc:
                page = doc.new_page(width=300, height=200)
                page.draw_rect((10, 10, 290, 190))
                for i, line in enumerate([COMPANY, '代表取締役 旧田', '住所 南町', '電話 000-0000-1111']):
                    page.insert_text((30, 40+32*i), line, fontname='japan', fontsize=6 if i==3 else 15)
                doc.save(source)
            inventory = extract_inventory(source)
            export_crops(source, inventory, folder/'zoom')
            self.assertTrue((folder/'zoom/P001-S0001.png').exists())
            data = prepare(source)
            slot, = data['slots']
            self.assertIn('small_print', slot['flags'])
            self.assertEqual(slot['advertiser'], COMPANY)
            slot['review'] = 'approved'
            visited = []

            def load(url):
                visited.append(url)
                if url == URL:
                    return '<a href="/about">会社概要</a><a href="https://other.invalid/">企業情報</a>'
                return HTML

            enriched = enrich(data, {slot['slot_id']:dict(advertiser=COMPANY,urls=[URL],discover=True)}, load)
            self.assertEqual(visited, [URL, URL+'about'])
            request = folder/'request.json'
            request.write_text(json.dumps(enriched))
            frozen = folder/'frozen.json'
            digest = subprocess.check_output(['node', ROOT/'tools/freeze.cjs', request, frozen],text=True).strip()
            findings = json.loads(frozen.read_text())['report']['items']
            self.assertTrue(all(item['sources'][0]['url']==URL+'about' for item in findings))
            errors = [dict(field=f,original=a,suggestion=b) for f,a,b in [
                ('representative','旧田','新田'), ('title','代表取締役','代表取締役社長'),
                ('address','南町','北町'), ('phone','000-0000-1111','000-0000-2222')]]
            with fitz.open(source) as doc:
                page = doc[0]
                note = page.add_rect_annot((10,10,290,190))
                note.set_info(content=json.dumps(dict(advertiser=COMPANY,errors=errors)))
                note.update()
                doc.save(marked)
            key = folder/'key.json'
            key.write_text(json.dumps(import_key(source,marked,'fixture','synthetic')))
            metrics = evaluate(frozen,digest,key)
            self.assertEqual(metrics['error_recall'],1, metrics)
            self.assertEqual(metrics['false_alarms'],0)
            self.assertEqual(metrics['missed_errors'],[])

    def test_mismatches_conflicts_and_missing_sources(self):
        data = dict(slots=[dict(slot_id=s, advertiser=COMPANY, review='approved',original_text=COMPANY)
                           for s in ['A','B']])
        def load(url):
            if url.endswith('offline'):
                raise TimeoutError()
            if url.endswith('wrong'):
                return HTML.replace(COMPANY,'株式会社別人')
            return HTML.replace('北町','西町') if url.endswith('other') else HTML
        registry = {'A':dict(advertiser=COMPANY,urls=[URL,URL+'other']),
                    'B':dict(advertiser=COMPANY,urls=[URL+'wrong',URL+'offline'])}
        facts = enrich(data,registry,load)['facts']
        self.assertEqual(facts[3]['unavailable'],'unverifiable')
        self.assertEqual(len(facts[3]['sources']),2)
        self.assertTrue(all(f['unavailable']=='unverifiable' for f in facts[5:]))
        registry['B']['advertiser']='株式会社別人'
        with self.assertRaises(ValueError):
            enrich(data,registry,lambda _:self.fail('unexpected network'))

    def test_private_destination_is_never_contacted(self):
        with patch('socket.create_connection') as connect:
            for url in ['https://127.0.0.1/', 'http://example.invalid/', 'https://user@site.invalid/']:
                with self.assertRaises(ValueError):
                    download(url)
            connect.assert_not_called()

    def test_failed_page_does_not_hide_next_page(self):
        with tempfile.TemporaryDirectory() as tmp, fitz.open() as doc:
            for _ in range(3):
                doc.new_page()
            path = Path(tmp)/'multi.pdf'
            doc.save(path)
            with patch('tools.pdf_inventory.proposals', side_effect=[({},[]), ValueError(), ({},[])]):
                data = prepare(path)
            self.assertEqual(data['page_count'],3)
            self.assertEqual([s['page'] for s in data['slots']],[1,2,3])
            self.assertIn('page_analysis_failed',data['slots'][1]['flags'])

    def test_https_request_pins_ip_and_rejects_redirects(self):
        with patch('socket.getaddrinfo',return_value=[(None,None,None,None,('8.8.8.8',443))]), \
             patch('socket.create_connection') as connect, \
             patch('ssl.create_default_context') as tls, \
             patch('http.client.HTTPSConnection') as http:
            connection = http.return_value
            response = connection.getresponse.return_value
            response.status = 200
            response.headers.get_content_type.return_value = 'text/html'
            response.headers.get_content_charset.return_value = 'utf-8'
            response.read.return_value = HTML.encode()
            self.assertEqual(download(URL+'about'), HTML)
            connect.assert_called_once_with(('8.8.8.8',443), timeout=8)
            self.assertEqual(tls.return_value.wrap_socket.call_args.kwargs['server_hostname'],'example.invalid')
            connection.request.assert_called_once_with('GET','/about',headers={'Accept':'text/html'})
            response.status = 302
            with self.assertRaises(ValueError):
                download(URL)
            self.assertEqual(connection.request.call_count,2)

    def test_zero_ink_small_name_beside_frame_is_not_lost(self):
        with tempfile.TemporaryDirectory() as tmp, fitz.open() as doc:
            page = doc.new_page()
            page.draw_rect((20, 20, 220, 140))
            page.insert_text((300, 200),'株式会社見本',fontname='japan',fontsize=6,color=(.85,.85,.85))
            path = Path(tmp)/'light.pdf'
            doc.save(path)
            data = prepare(path)
            self.assertTrue(any('uncovered_text' in s['flags'] and '株式会社見本' in s['original_text']
                                for s in data['slots']))

class ProfileVariantsTests(unittest.TestCase):
    def test_bilingual_company_and_representative_list(self):
        from tools.official import profile
        data = profile('''
        <dl><dt>正式社名</dt><dd>株式会社見本（Sample Co., Ltd.）</dd>
        <dt>本社</dt><dd>見本市中央1-1</dd>
        <dt>代表番号</dt><dd>099-123-4567</dd>
        <dt>代表取締役</dt><dd>代表取締役 会長 兼 取締役会議長　青木 一郎<br>
        代表取締役 社長執行役員　青木 二郎</dd></dl>''')
        self.assertEqual(data['company_name'], {'株式会社見本'})
        self.assertEqual(data['address'], {'見本市中央1-1'})
        self.assertEqual(data['phone'], {'099-123-4567'})
        self.assertEqual(data['representative'], {'青木 一郎', '青木 二郎'})
        self.assertEqual(data['title'], {'代表取締役 会長 兼 取締役会議長','代表取締役 社長執行役員'})

    def test_title_label_including_ceo_and_english_alias(self):
        from tools.official import profile
        data = profile('<dl><dt>商号</dt><dd>株式会社見本<br>（英語名 Sample Co., Ltd.）</dd>'
                       '<dt>代表取締役会長 CEO</dt><dd>青木 一郎</dd>'
                       '<dt>代表電話番号</dt><dd>099-123-4567</dd></dl>')
        self.assertEqual(data['company_name'], {'株式会社見本'})
        self.assertEqual(data['title'], {'代表取締役会長 CEO'})
        self.assertEqual(data['representative'], {'青木 一郎'})
        self.assertEqual(data['phone'], {'099-123-4567'})
