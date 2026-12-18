"""Reproduce the released, unmanaged AG site for isolated desktop checks.

Use the pinned release for the UI and Git objects for the matching Windows
server build. Neither the production binary nor release tooling is executed.
"""
import datetime
import hashlib
import json
import re
import subprocess
import sys
import tarfile
from pathlib import Path, PurePosixPath


if not __debug__:
    raise RuntimeError("Verification requires Python assertions")
if sys.argv[1:] not in (["prepare"], ["verify"], ["verify-mac"]):
    raise SystemExit("Run prepare once, build the local server, then run verify.")

commit = "51422b15382e3c765141049abe0dab567e7a5b10"
release_sha = "b3357debcde66fe47fe1ef0a48217848ce382175d40026707fa3ad05cef4ec9a"
assets_sha = "894b4b8152735493f5576cfc591be2d47201c20c780d1dd10a9400598e73d35f"
repo = Path(__file__).resolve().parents[3]
version = json.loads((repo / "desktop/package.json").read_bytes())["version"]
assert re.fullmatch(r"\d+\.\d+\.\d+", version)
lab = repo / ".tmp-ag-lab"
staging = lab / "co06"
archive = lab / "site-rollout" / f"sub2api-production-{commit}-darwin-arm64.tar.gz"
writing = sys.argv[1] == "prepare"


def sha(path):
    assert path.resolve(strict=True) == path and path.is_file()
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest()


def git(*args, data=b""):
    return subprocess.run(["git", "--no-replace-objects", *args], cwd=repo, input=data,
                          stdout=subprocess.PIPE, check=True).stdout


def relative(name):
    path = PurePosixPath(name)
    assert path.parts and str(path) == name and ".." not in path.parts and not path.is_absolute()
    assert not re.search(r'[\\:<>|*?"\x00-\x1f]', name)
    return path


def save(path, body):
    assert path.is_relative_to(staging) and path.resolve() == path
    if writing:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as dest:
            dest.write(body)
    assert path.is_file() and path.read_bytes() == body


assert sha(archive) == release_sha
with tarfile.open(archive, "r:gz") as release:
    info = json.load(release.extractfile("manifest.json"))
assert info["schema"] == 1 and info["new_commit"] == info["build_identity"]["commit"] == commit
assert info["repository"] == "itom123/a-g-sub2api-alternative-uiux-with-sidebar"
assets = info["frontend_files"]
assert hashlib.sha256(json.dumps(assets, sort_keys=True, separators=(",", ":")).encode()).hexdigest() == assets_sha
assert len(assets) == 331
mark = staging / ".ag-review"
if writing:
    staging.mkdir()
    mark.write_text(commit + "\n", encoding="ascii")
assert mark.resolve(strict=True) == mark and mark.read_text(encoding="ascii").strip() == commit

tree = git("ls-tree", "-r", "-z", commit, "--", "backend")
sources = {}
for row in filter(bool, tree.split(b"\0")):
    meta, name = row.decode().split("\t", 1)
    mode, kind, key = meta.split()
    assert mode in ("100644", "100755") and kind == "blob" and re.fullmatch("[0-9a-f]{40}", key)
    assert name.startswith("backend/") and relative(name) and name not in sources
    sources[name] = key
assert len(sources) == len({s.casefold() for s in sources}) == 4118
objects = git("cat-file", "--batch", data="".join(key + "\n" for key in sources.values()).encode())
pos = 0
for name, key in sources.items():
    end = objects.index(b"\n", pos)
    actual, kind, size = objects[pos:end].decode().split()
    assert actual == key and kind == "blob"
    pos = end + 1
    body = objects[pos:pos + int(size)]
    assert hashlib.sha1(b"blob " + size.encode() + b"\0" + body).hexdigest() == key
    save(staging / relative(name), body)
    pos += len(body) + 1
assert pos == len(objects)

web = set()
dist = staging / "backend/internal/web/dist"
with tarfile.open(archive, "r:gz") as release:
    for member in release:
        if not member.name.startswith("frontend/") or member.isdir():
            continue
        key = member.name[len("frontend/"):]
        assert member.isfile() and key in assets and key not in web and member.size < 30 * 1024 * 1024
        body = release.extractfile(member).read()
        assert hashlib.sha256(body).hexdigest() == assets[key]
        save(dist / relative(key), body)
        web.add(key)
assert web == set(assets)
files = {p.relative_to(staging).as_posix() for p in (staging / "backend").rglob("*") if p.is_file()}
assert files == set(sources) | {"backend/internal/web/dist/" + key for key in web}
print("Verified", len(sources), "backend files and", len(web), "CI assets")
if not writing:
    report = dict(commit=commit, sourceBackendCount=len(sources), frontEndCount=len(web),
                  frontendAssetsDigest=assets_sha, frontendReleaseDigest=release_sha,
                  serverWindowsDigest=sha(staging / "ag-server.exe"),
                  sourceDigestsMatched=True, rawAssetsMatched=True,
                  checkedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"))
    evidence = repo / "output/AG-Desktop-site-check/group-language" / ("desktop-" + version.replace(".", ""))
    path = evidence / "source-check.json"
    if sys.argv[1] == "verify-mac":
        # Accept an arm64 build only with the same previously verified
        # source and asset inventory. Never replace an installed macOS app.
        verified = json.loads(path.read_bytes())
        assert {k: v for k, v in verified.items() if k != "checkedAt"} == {
            k: v for k, v in report.items() if k != "checkedAt"
        }
        mac = staging / "mac"
        assert mac.resolve(strict=True) == mac
        report = dict(verified, serverDarwinDigest=sha(mac / "ag-server"),
                      seedDarwinDigest=sha(mac / "seed-routes"), mockRedisDarwinDigest=sha(mac / "redis"))
        for name in ("ag-server", "seed-routes", "redis"):
            with (mac / name).open("rb") as binary:
                assert binary.read(8) == bytes.fromhex("cffaedfe0c000001")
        path = mac / "source-check.json"
    assert path.resolve() == path
    evidence.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    assert json.loads(path.read_bytes()) == report
    print("Verified local executable", report.get("serverDarwinDigest", report["serverWindowsDigest"]))
