"""Check upstream provenance independently of runtime admission."""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path

ag = Path(__file__).resolve().parent
root = ag.parent
parser = argparse.ArgumentParser()
parser.add_argument("--source-only", action="store_true", help="Check source identity without certifying a runtime")
args = parser.parse_args()


def git(*argv):
    return subprocess.check_output(["git", "--no-replace-objects", *argv], cwd=root)


def require(ok, reason):
    if not ok:
        raise SystemExit(reason)


def read(relative):
    path = root / relative
    require(path.resolve() == path and path.is_file(), f"Missing or redirected file {relative}")
    return path.read_bytes()


spec = json.loads(read("ag/desktop/scripts/dsh-sources.json"))
ref = spec["ref"]
require(len(ref) == 40 and all(c in "0123456789abcdef" for c in ref), "Expected full Git ID")
require(git("rev-parse", ref + "^{commit}").decode().strip() == ref, "Missing upstream commit")
git("merge-base", "--is-ancestor", ref, "HEAD")
require(not git("diff", "--no-ext-diff", "--name-only", ref, "--", ".", ":(exclude)ag/**"),
        "Tracked files outside ag/ differ from the selected upstream revision")
require(len(spec["files"]) == 52, "Review changes to the upstream input inventory")
for name, digest in spec["files"].items():
    require(not Path(name).is_absolute() and ".." not in Path(name).parts and not name.startswith("ag/"), name)
    data = read(name)
    require(hashlib.sha256(data).hexdigest() == digest, f"Local input mismatch {name}")
    require(git("cat-file", "blob", ref + ":" + name) == data, f"Upstream mismatch {name}")
print(f"Verified {len(spec['files'])} DSH source inputs at {ref}")
if spec["release"].startswith("snapshot-"):
    require(spec["release"] == "snapshot-" + ref, "Unexpected snapshot name")
    require(json.loads(read("package.json"))["version"] == spec["workspaceVersion"], "Workspace version differs")
manifest = json.loads(read("ag/desktop/package.json"))
runtime = manifest["dependencies"]["@deepseek-ai/dsh"]
print(f"Candidate source {spec['release']}. Desktop dependency {runtime}.")
if not args.source_only:
    require("dsh-v" + runtime == spec["release"], "Runtime migration incomplete. Do not package mixed versions.")
    print("Matching version labels do not certify runtime or platform compatibility.")
