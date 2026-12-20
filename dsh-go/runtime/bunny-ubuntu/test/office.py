# SPDX-License-Identifier: AGPL-3.0-only
from openpyxl import Workbook, load_workbook
from PIL import Image, ImageDraw
from reportlab.pdfgen.canvas import Canvas
import numpy as np

xs = [42, 83, 100]
w = Workbook()
for i, x in enumerate(xs):
    w.active.append([i, x])
w.save("sales.xlsx")
data = [row[1] for row in load_workbook("sales.xlsx").active.values]
avg = np.mean(data)
assert avg == 75
img = Image.new("RGB", (300, 150), "white")
draw = ImageDraw.Draw(img)
for i, x in enumerate(data):
    draw.rectangle((30 + i*90, 130-x, 75 + i*90, 130), fill="#265ea7")
img.save("chart.png")
pdf = Canvas("report.pdf")
pdf.drawString(60, 750, "Mean sales: %.1f" % avg)
pdf.drawImage("chart.png", 60, 560)
pdf.save()
print("OFFICE_OK")
from bunny_office import chinese_pdf, csv_to_xlsx
from pathlib import Path
assert chinese_pdf('chinese.pdf','销售汇总',['中文测试，合计 42。']*55) >= 2
Path('literal.csv').write_text('编号,公式\n001,=2+2\n',encoding='utf-8-sig')
assert csv_to_xlsx('literal.csv','literal.xlsx') == 2
wb = load_workbook('literal.xlsx')
assert wb.active['A2'].value == '001' and wb.active['B2'].data_type == 's'
print('CJK_OK')
