"""Simulate client transcription using the text layer of a locally created PDF."""
import json
import subprocess
import unittest
import fitz
from pathlib import Path


class TranscriptionTest(unittest.TestCase):
    def test_pdf_client_handoff(self):
        with fitz.open() as pdf:
            page = pdf.new_page(width=300, height=200)
            page.insert_text((30, 60), '見本株式会社', fontname='japan', fontsize=16)
            pdf.new_page(width=300, height=200)
            data = pdf.tobytes()
        with fitz.open(stream=data, filetype='pdf') as doc:
            pages = [dict(page=p.number+1, width_pt=p.rect.width, height_pt=p.rect.height,
                          regions=[dict(text=b[4], bbox=list(b[:4])) for b in p.get_text('blocks')])
                     for p in doc]
        payload = dict(document_id='test', reviewedAt='2026-01-02T10:00:00Z', synthetic=True, pages=pages)
        script = """
          const draft = require('./v4/transcription').prepare(JSON.parse(require('fs').readFileSync(0,'utf8')));
          console.log(JSON.stringify(require('./v4/proofread').proofread(draft)));
        """
        result = subprocess.run(['node', '-e', script], cwd=Path(__file__).resolve().parents[1],
                                input=json.dumps(payload), text=True, capture_output=True, check=True)
        output = json.loads(result.stdout)
        first, blank = output['report']['advertiserManifest']
        self.assertIn('見本株式会社', first['original_text'])
        self.assertIn('unreadable', blank['flags'])
        self.assertEqual(len(output['reviewRequired']), 2)
        self.assertFalse(output['report']['audit_v4']['complete'])
