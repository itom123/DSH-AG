"""Check the source export without executing the desktop or installing dependencies."""
import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parent
manifest = json.loads((root / "inputs.json").read_bytes())
exact = changed = absent = 0
for name, record in manifest["files"].items():
    file = root / name
    if not record["included"]:
        absent += 1
        continue
    if file.is_symlink() or not file.is_file() or root not in file.resolve().parents:
        raise SystemExit("Missing or redirected file " + name)
    digest = hashlib.sha256(file.read_bytes()).hexdigest()
    if digest != record.get("fixtureSHA256", record["sha256"]):
        raise SystemExit("Source differs at " + name)
    if "fixtureSHA256" in record:
        changed += 1
    else:
        exact += 1
if (exact, changed, absent) != (879, 2, 25):
    raise SystemExit("Unexpected inventory")
sources = json.loads((root / "desktop/scripts/dsh-sources.json").read_bytes())
if sources["ref"] != manifest["dsh"]:
    raise SystemExit("Unexpected DSH build pin")
print(f"{exact} exact, {changed} anonymised test files, {absent} inputs supplied separately")
if (root.parent / ".git").exists():
    mismatches = []
    for name, expected in sources["files"].items():
        file = root.parent / name
        if file.is_symlink() or not file.is_file() or root.parent not in file.resolve().parents or hashlib.sha256(file.read_bytes()).hexdigest() != expected:
            mismatches.append(name)
    if mismatches:
        print("\n".join(mismatches))
        raise SystemExit(f"{len(mismatches)} DSH inputs differ or are missing. Keep the original build pin for reproduction.")
