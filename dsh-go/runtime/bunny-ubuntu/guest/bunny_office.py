# SPDX-License-Identifier: AGPL-3.0-only
"""Offline Chinese reporting and literal spreadsheet imports, guest only."""
FONT = '/opt/bunny/NotoSansSC.ttf'


def chinese_pdf(path, title, lines):
    from reportlab.pdfgen.canvas import Canvas
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.lib.pagesizes import A4
    if 'BunnySC' not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont('BunnySC', FONT))
    width, height = A4
    doc = Canvas(str(path), pagesize=A4, pageCompression=1)
    doc.setTitle(str(title))
    y, pages = height - 54, 1

    def draw(text, size):
        nonlocal y, pages
        if y < 52:
            doc.showPage()
            pages += 1
            y = height - 54
        doc.setFont('BunnySC', size)
        doc.drawString(44, y, text)
        y -= size * 1.58

    def paragraph(value, size):
        for text in str(value).split('\n'):
            row, used = [], 0
            for char in text.expandtabs(4):
                advance = pdfmetrics.stringWidth(char, 'BunnySC', size)
                if used + advance > width - 88:
                    draw(''.join(row), size)
                    row, used = [], 0
                row.append(char)
                used += advance
            draw(''.join(row), size)
    paragraph(title, 17)
    y -= 10
    for line in ([lines] if isinstance(lines, str) else lines):
        paragraph(line, 11)
    doc.save()
    return pages


def csv_encoding(source):
    """Validate the entire stream before writing any cells. Prefer BOM, then UTF-8."""
    import codecs
    with open(source, 'rb') as f:
        head = f.read(4)
        if head.startswith((codecs.BOM_UTF32_LE, codecs.BOM_UTF32_BE)):
            return 'utf-32'
        if head.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
            return 'utf-16'
        if head.startswith(codecs.BOM_UTF8):
            return 'utf-8-sig'
        f.seek(0)
        decoder = codecs.getincrementaldecoder('utf-8')()
        try:
            while chunk := f.read(65536):
                decoder.decode(chunk)
            decoder.decode(b'', final=True)
            return 'utf-8'
        except UnicodeDecodeError:
            return 'gb18030'


def csv_to_xlsx(source, target, encoding=None):
    """Preserve leading zeros and do not infer formulas."""
    import csv
    from openpyxl import Workbook
    from openpyxl.cell import WriteOnlyCell
    book = Workbook(write_only=True)
    sheet = book.create_sheet('数据')
    sheet.freeze_panes = 'A2'
    count = 0
    with open(source, newline='', encoding=encoding or csv_encoding(source)) as f:
        for count, row in enumerate(csv.reader(f), 1):
            if count > 1048576 or len(row) > 16384 or any(len(v) > 32767 for v in row):
                raise ValueError('sheet_limit')
            cells = []
            for value in row:
                cell = WriteOnlyCell(sheet, value=value)
                cell.data_type = 's'
                cells.append(cell)
            sheet.append(cells)
    book.save(target)
    return count
