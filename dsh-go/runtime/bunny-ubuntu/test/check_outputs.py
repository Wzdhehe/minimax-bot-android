# SPDX-License-Identifier: AGPL-3.0-only
from pathlib import Path
import sys
from PIL import Image
from openpyxl import load_workbook
import fitz

d = Path(sys.argv[1])
assert list(load_workbook(d/'sales.xlsx').active.values) == [(0, 42), (1, 83), (2, 100)]
with Image.open(d/'chart.png') as image:
    assert image.size == (300,150)
    assert image.getpixel((45,120)) == (38,94,167)
    image.load()
with fitz.open(d/'report.pdf') as pdf:
    assert len(pdf)==1 and 'Mean sales: 75.0' in pdf[0].get_text()
    assert pdf[0].get_images()
print('PASS independent Excel values, chart pixels and PDF text/image')
with fitz.open(d/'chinese.pdf') as pdf:
    assert len(pdf) >= 2 and '销售汇总' in pdf[0].get_text() and '中文测试' in pdf[-1].get_text()
assert load_workbook(d/'literal.xlsx').active['B2'].data_type == 's'
print('PASS embedded Chinese PDF pagination and literal CSV import')
from xml.etree.ElementTree import fromstring
from zipfile import ZipFile
for name, part, text in [('sales.docx','word/document.xml','总额 42'),
                         ('sales.pptx','ppt/slides/slide1.xml','合计 42')]:
    with ZipFile(d/name) as z:
        assert z.testzip() is None and text in ''.join(fromstring(z.read(part)).itertext())
print('PASS independent Word and PowerPoint archive and XML checks')
