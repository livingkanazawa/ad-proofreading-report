"""Separate synthetic stress sheet with asymmetric columns and a raster logo."""
import json
import sys
from pathlib import Path
import fitz


def generate(folder):
    folder.mkdir(exist_ok=True, parents=True)
    truth = []
    ads = [
        ((12, 14, 224, 246), '株式会社森の家'),
        ((224, 14, 417, 130), '青葉建設株式会社'),
        ((224, 130, 417, 246), '合同会社湖畔'),
        ((417, 14, 582, 246), '有限会社風車'),
        ((12, 246, 300, 402), '北町商工会議所'),
        ((300, 246, 582, 402), '西山印刷'),
    ]
    with fitz.open() as doc:
        page = doc.new_page(width=594, height=416)
        for i, (box, name) in enumerate(ads):
            rect = fitz.Rect(box)
            page.draw_rect(rect, width=.7)
            x, y = rect.x0+10, rect.y0+22
            lines = ['地域とともに', name, '代表取締役　見本花子', '電話 000-1234-0000']
            for j, line in enumerate(lines):
                page.insert_text((x, y+j*24), line, fontname='japan', fontsize=17 if j == 1 else 11)
            if i in (0, 3):
                page.draw_circle((x+54, y+137), 27, fill=(.25, .25, .25))
                page.insert_text((x+35, y+149), '森' if not i else '風', fontname='japan',
                                 fontsize=37, color=(1, 1, 1))
                lines.append('森' if not i else '風')
            truth.append(dict(page=1, bbox=box, advertiser=name, text='\n'.join(lines),
                              official_name=name if i % 2 == 0 else name+'社'))
        pix = page.get_pixmap(matrix=fitz.Matrix(2, 2))
        doc.delete_page(-1)
        scan = doc.new_page(width=594, height=416)
        scan.insert_image(scan.rect, stream=pix.tobytes('jpeg', jpg_quality=65))
        doc.save(folder/'ads.pdf')
    (folder/'truth.json').write_text(json.dumps(truth, ensure_ascii=False, indent=2), encoding='utf8')


if __name__ == '__main__':
    generate(Path(sys.argv[1]))
