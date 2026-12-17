"""Generate fictional newspaper ads and separate annotations. No network."""
import json
import sys
from pathlib import Path
import fitz

NAMES = ['株式会社青空印刷', '有限会社星野工房', '見本商事株式会社', '一般社団法人緑の会',
         '医療法人白雲会', '学校法人北山学園', '夕日信用金庫', '中央商工会議所',
         '株式会社南風出版', '合同会社水玉企画', '有限会社山川商店', '朝日文化協会',
         '株式会社見本', '合同会社青空', '北山大学', '有限会社白鳥']


def generate(folder):
    folder.mkdir(exist_ok=True, parents=True)
    truth = []
    with fitz.open() as doc:
        for n, layout in enumerate(['vector', 'grid', 'gutter', 'vertical'], 1):
            canvas = doc.new_page(width=540, height=390)
            for i in range(4):
                name = NAMES[len(truth)]
                x, y = 15 + i % 2 * 255, 15 + i // 2 * 180
                box = fitz.Rect(x, y, x+255, y+180)
                lines = [name, '代表取締役　山田太郎', '見本市青空町一丁目', f'電話 000-0000-00{len(truth):02d}']
                if layout == 'vertical':
                    x, y = 15 + 128*i, 15
                    box = fitz.Rect(x, y, x+126, y+360)
                    lines = [name]
                    canvas.draw_rect(box)
                    for j, char in enumerate(name):
                        canvas.insert_text((x+44, y+53+j*43), char, fontname='japan', fontsize=36)
                else:
                    if layout == 'grid':
                        for a, b in [(box.tl, box.tr), (box.tr, box.br), (box.br, box.bl), (box.bl, box.tl)]:
                            canvas.draw_line(a, b)
                    elif layout == 'vector':
                        canvas.draw_rect(box)
                        if i == 0:
                            canvas.draw_rect(box + (4, 4, -4, -4))
                    else:
                        box = box + (17, 25, -18, -25)
                    for j, line in enumerate(lines):
                        canvas.insert_text((x+25, y+48+j*29), line, fontname='japan',
                                           fontsize=19 if not j else 14)
                truth.append(dict(page=n, bbox=list(box), advertiser=name,
                                  official_name=name + '社' if i % 2 == 0 else name, text='\n'.join(lines)))
            if layout != 'vector':
                pix = canvas.get_pixmap(matrix=fitz.Matrix(3, 3))
                doc.delete_page(-1)
                scan = doc.new_page(width=540, height=390)
                scan.insert_image(scan.rect, pixmap=pix)
        doc.save(folder/'ads.pdf', deflate=True)
    (folder/'truth.json').write_text(json.dumps(truth, ensure_ascii=False, indent=2), encoding='utf8')


if __name__ == '__main__':
    generate(Path(sys.argv[1]))
