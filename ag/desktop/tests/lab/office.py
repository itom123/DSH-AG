"""Read and write office documents with the embedded DSH interpreter alone."""
import importlib
import importlib.metadata
import json
import platform
import sys
from pathlib import Path
from zipfile import ZipFile

if not (__debug__ and sys.flags.isolated and sys.dont_write_bytecode):
    raise RuntimeError("Use the independent -I -B test runner")

workspace = Path.cwd().resolve()
assert workspace.name.startswith("ag-files-") and not list(workspace.iterdir())
runtime = Path(sys.argv[1]).resolve(strict=True)
manifest = json.loads((runtime / "runtime.json").read_text("utf-8"))
prefix = (runtime / "dependencies/python").resolve(strict=True)
assert Path(sys.executable).resolve(strict=True).is_relative_to(prefix)
assert Path(sys.prefix).resolve(strict=True) == prefix
assert platform.python_version() == manifest["python"]
assert all(Path(p).resolve().is_relative_to(prefix) for p in sys.path)
aliases = {"python-dateutil": "dateutil", "python-docx": "docx", "python-pptx": "pptx",
           "Pillow": "PIL", "XlsxWriter": "xlsxwriter"}
for name, expected in manifest["pythonPackages"].items():
    package = importlib.import_module(aliases.get(name, name))
    assert Path(package.__file__).resolve().is_relative_to(prefix), name
    assert importlib.metadata.version(name) == expected, name

import numpy as np
import pandas as pd
import openpyxl
import xlsxwriter
from docx import Document
from pptx import Presentation
from pptx.util import Inches
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from PIL import Image

# Deliberately include a space and non-ASCII characters in every path.
icon = Path(sys.argv[2]).resolve(strict=True)
with Image.open(icon) as sample:
    assert sample.format == "PNG" and min(sample.size) >= 128
    sample.verify()
source = workspace / "样例 数量.csv"
source.write_text("item,amount\n兰花,17\n鸢尾,26\n", encoding="utf-8")
data = pd.read_csv(source)
total = int(np.sum(data.amount.to_numpy()))
assert total == 43
caption = f"AG_> | Total {total}"
title = f"合计 {total}"

excel = workspace / "数量 核对.xlsx"
with xlsxwriter.Workbook(str(excel)) as book:
    sheet = book.add_worksheet("统计")
    sheet.write_row(0, 0, ("项目", "数量"))
    for idx, row in data.iterrows():
        sheet.write_row(idx + 1, 0, (row['item'], int(row.amount)))
    sheet.write_formula(3, 1, "=SUM(B2:B3)", None, total)
opened = openpyxl.load_workbook(excel, read_only=True, data_only=False)
try:
    assert opened["统计"]["B4"].value == "=SUM(B2:B3)"
    assert opened["统计"]["A3"].value == "鸢尾"
finally:
    opened.close()
assert pd.read_excel(excel, engine="openpyxl").iloc[-1, 1] == total

doc = workspace / "清单 结果.docx"
word = Document()
word.add_heading(title, level=1)
table = word.add_table(rows=1, cols=2)
table.cell(0, 0).text = "兰花与鸢尾"
table.cell(0, 1).text = str(total)
word.save(doc)
document = Document(doc)
assert document.paragraphs[0].text == title
assert document.tables[0].cell(0, 1).text == str(total)

slides = workspace / "概览 单页.pptx"
deck = Presentation()
slide = deck.slides.add_slide(deck.slide_layouts[6])
slide.shapes.add_picture(str(icon), Inches(1), Inches(1), width=Inches(1))
slide.shapes.add_textbox(Inches(1), Inches(3), Inches(5), Inches(1)).text = title
deck.save(slides)
reopened = Presentation(slides)
assert len(reopened.slides) == 1 and reopened.slides[0].shapes[1].text == title
assert reopened.slides[0].shapes[0].image.blob == icon.read_bytes()

pdf = workspace / "列印 报告.pdf"
writer = PdfWriter()
page = writer.add_blank_page(width=612, height=792)
font = DictionaryObject({NameObject("/Type"): NameObject("/Font"),
                         NameObject("/Subtype"): NameObject("/Type1"),
                         NameObject("/BaseFont"): NameObject("/Helvetica")})
page[NameObject("/Resources")] = DictionaryObject({
    NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})
})
content = DecodedStreamObject()
content.set_data(f"BT /F1 14 Tf 70 700 Td ({caption}) Tj ET".encode("ascii"))
page[NameObject("/Contents")] = content
writer.add_metadata({"/Title": title})
writer.write(pdf)
reader = PdfReader(pdf, strict=True)
assert len(reader.pages) == 1 and reader.metadata.title == title
assert reader.pages[0].extract_text().strip() == caption

for item in (excel, doc, slides):
    with ZipFile(item) as archive:
        assert archive.testzip() is None and "[Content_Types].xml" in archive.namelist()
artifacts = {p.suffix[1:]: p.stat().st_size for p in (excel, doc, slides, pdf)}
assert min(artifacts.values()) > 500
print(json.dumps({"artifacts": artifacts, "total": total, "formula": True, "embeddedImage": True,
                  "pdfText": True, "unicodePaths": True, "verifiedLibraries": len(manifest["pythonPackages"]),
                  "platform": sys.platform, "python": manifest["python"], "isolated": True}))
