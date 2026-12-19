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
