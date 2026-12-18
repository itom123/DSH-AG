"""Read the approved AG mark PDF and compare its paths, without modifying either source."""
import hashlib
import json
import re
import sys
from pathlib import Path

import pymupdf

EXPECTED = "bb2f0fa03b63c82a20d60e94c011c0be7fd18d54c97c220da29e9e40ec34947f"
root = Path(__file__).resolve().parents[2]
asset = root.parent / "frontend/src/components/brand/agMark.ts"
source = asset.read_text(encoding="utf8")
assert EXPECTED in source
inputs = [Path(name) for name in sys.argv[1:]]
assert inputs, "Pass the approved glyph-only PDF, optionally followed by its mirror"
for file in inputs:
    assert hashlib.sha256(file.read_bytes()).hexdigest() == EXPECTED
with pymupdf.open(inputs[0]) as pdf:
    assert len(pdf) == 1
    paths = pdf[0].get_drawings()
assert len(paths) == 2 and all(path["type"] == "f" for path in paths)
points = [point for path in paths for item in path["items"] for point in item[1:]]
left = min(p.x for p in points)
top = min(p.y for p in points)
scale = (max(p.y for p in points) - top) / 100
width = (max(p.x for p in points) - left) / scale
assert f"AG_MARK_WIDTH = {width:.2f}" in source and "AG_MARK_HEIGHT = 100" in source
glyphs = {}
for letter, path in zip("AG", paths):
    outline = re.search(r"AG_MARK_" + letter + r" = '([^']+)'", source).group(1)
    assert "M" + "".join(item[0].upper() for item in path["items"]) + "Z" == "".join(re.findall("[A-Z]", outline))
    pairs = [path["items"][0][1]] + [p for item in path["items"] for p in item[2:]]
    expected = [v for p in pairs for v in ((p.x - left) / scale, (p.y - top) / scale)]
    actual = list(map(float, re.findall(r"-?\d+(?:\.\d+)?", outline)))
    assert len(actual) == len(expected)
    diff = max(abs(x - y) for x, y in zip(expected, actual))
    assert diff <= .005
    glyphs[letter] = dict(coordinates=len(actual), maxError=diff)
receipt = dict(sha256=EXPECTED, copies=len(inputs), width=width, height=100, glyphs=glyphs)
out = root / ".tmp-native"
out.mkdir(exist_ok=True)
(out / "mark-source.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf8")
print(receipt)
