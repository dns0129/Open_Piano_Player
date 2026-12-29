"""Stage only the editorial catalogue. Never bundle development scores or private uploads."""
import json
import re
import shutil
from pathlib import Path

ios = Path(__file__).resolve().parent
library = ios.parent / "public" / "cloud-library"
catalogue = (ios.parent / "lib/discovery-catalog.mjs").read_text()
ids = re.findall(r'^  "([a-z0-9-]+)",$', catalogue, re.MULTILINE)
swift = (ios / "Qinban/NativeMusic/NativeLibrary.swift").read_text()
assert ids and set(ids) == set(re.findall(r'^        "((?:beginner|intermediate|guitar)-[a-z0-9-]+)",$', swift, re.MULTILINE))
entries = {item["id"]: item for item in json.loads((library / "index.json").read_text())["scores"]}
target = ios / "build" / "SelectedMusic"
target.mkdir(parents=True, exist_ok=True)
for old in target.glob("*.json"):
    old.unlink()
for identifier in ids:
    row = entries[identifier]
    assert row.get("license") and not row.get("reviewRequired")
    assert row["file"] == f"scores/{identifier}.json"
    file = library / row["file"]
    doc = json.loads(file.read_text())
    for obj in filter(None, (doc["score"], doc.get("document"))):
        assert obj["id"] == identifier and not obj.get("source", {}).get("reviewRequired")
    shutil.copyfile(file, target / file.name)
(target / "index.json").write_text(json.dumps({"version": 1, "scores": [entries[key] for key in ids]}, ensure_ascii=False))
print("Bundled public titles:", len(ids), "+ local exercise")
