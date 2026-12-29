"""Rebuild the tiny offline notation font. Needs fontTools and Brotli only when changing the glyph set."""
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parents[2]
source = root / "src" / "fonts" / "Bravura.woff2"
assets = root / "site" / "assets" / "fonts"
assert source.read_bytes() == (assets / source.name).read_bytes()
dest = root / "ios" / "MusicGlyphs"
dest.mkdir(exist_ok=True)

# SMuFL brace, clefs, time signatures, heads, augmentation dot, flags,
# accidentals and rests. No globally installed font is required.
points = {0xE000, 0xE050, 0xE062, 0xE1E7}
for first, last in ((0xE080, 0xE089), (0xE0A0, 0xE0A4), (0xE240, 0xE24B),
                    (0xE260, 0xE264), (0xE4E2, 0xE4EB)):
    points.update(range(first, last + 1))
font = TTFont(source, recalcTimestamp=False)
assert points <= font.getBestCmap().keys()
font.flavor = None
options = subset.Options()
options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 8, 9, 11, 13, 14]
subsetter = subset.Subsetter(options=options)
subsetter.populate(unicodes=points)
subsetter.subset(font)
names = {1: "Qinban Symbols", 2: "Regular", 3: "QinbanSymbols-Regular-1.0",
         4: "Qinban Symbols Regular", 5: "Version 1.000", 6: "QinbanSymbols-Regular"}
table = font["name"]
table.names = [record for record in table.names if record.nameID not in names]
for name_id, value in names.items():
    table.setName(value, name_id, 3, 1, 0x409)
path = dest / "QinbanSymbols.ttf"
font.save(path)
check = TTFont(path)
assert points == check.getBestCmap().keys()
assert check["name"].getDebugName(6) == names[6]
# Retain the original attribution, reserved name and complete OFL text.
license_text = (assets / "OFL.txt").read_text()
license_text = license_text.replace(
    "Distributed here unmodified, as shipped inside VexFlow 5 (node_modules/vexflow/build/esm/src/fonts/bravura.js).",
    "Qinban Symbols is a renamed TrueType subset of the Bravura font bundled with VexFlow 5.\n"
    "It contains only the symbols required by the native score reader. The original outlines are unchanged.")
(dest / "QinbanSymbols-OFL.txt").write_text(license_text)
print(path.name, len(points), "symbols,", path.stat().st_size, "bytes")
