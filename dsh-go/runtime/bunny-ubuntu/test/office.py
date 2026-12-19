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
