"""Rehearse desktop grant continuity across the normal backend transition.

Read only the production predecessors' checked Git objects. This creates a
temporary test executable in a fresh folder, never a worktree or deployment.
No previous web assets are built or served. Only the backend API is exercised.
"""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tempfile

repo = Path(__file__).resolve().parents[3]
lab = repo / ".tmp-ag-lab"
desktop = repo / "desktop"
before = "b25abbd26265bd79bc5624b90ce51ca23c3003f6"
after = "51422b15382e3c765141049abe0dab567e7a5b10"
if not __debug__ or os.name != "nt" or sys.argv[1:] not in ([], ["--after-expiry"]):
    raise RuntimeError("Use the isolated Windows lab, optionally with --after-expiry")
assert lab.resolve(strict=True) == lab


def git(*args, data=b""):
    return subprocess.run(["git", "--no-replace-objects", *args], cwd=repo, input=data,
                          capture_output=True, check=True).stdout


def build(scratch):
    assert git("merge-base", before, after).decode().strip() == before
    files = {}
    for row in git("ls-tree", "-rz", before, "--", "backend").split(b"\0"):
        if not row:
            continue
        meta, name = row.decode().split("\t", 1)
        mode, kind, key = meta.split()
        assert mode in ("100644", "100755") and kind == "blob" and re.fullmatch("[0-9a-f]{40}", key)
        p = PurePosixPath(name)
        assert p.parts[0] == "backend" and ".." not in p.parts and ":" not in name and "\\" not in name
        files[name] = key
    assert len(files) == len({f.casefold() for f in files}) == 4116
    raw = git("cat-file", "--batch", data="".join(k + "\n" for k in files.values()).encode())
    pos = 0
    for name, key in files.items():
        end = raw.index(b"\n", pos)
        actual, kind, size = raw[pos:end].decode().split()
        pos = end + 1
        b = raw[pos:pos + int(size)]
        assert actual == key and kind == "blob"
        assert hashlib.sha1(b"blob " + size.encode() + b"\0" + b).hexdigest() == key
        pos += len(b) + 1
        path = scratch / name
        assert path.resolve() == path and path.is_relative_to(scratch)
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as f:
            f.write(b)
    assert pos == len(raw)
    env = dict(os.environ, GOPROXY="off", GOWORK="off", GOTOOLCHAIN="local", GOMAXPROCS="3")
    subprocess.run(["go.exe", "build", "-trimpath", "-tags", "timetzdata", "-p", "2", "-mod=readonly", "-buildvcs=false",
                    "-o", "../previous.exe", "./cmd/server"], env=env, cwd=scratch / "backend",
                   check=True, timeout=480, creationflags=subprocess.CREATE_NO_WINDOW)
    binary = scratch / "previous.exe"
    assert binary.resolve(strict=True) == binary
    sha = hashlib.sha256(binary.read_bytes()).hexdigest()
    (scratch / "sources.json").write_text(json.dumps({"from": before, "to": after,
        "backend": len(files), "sha256": sha}), encoding="ascii")
    print("Previous backend verified", len(files), sha[:12], flush=True)


with tempfile.TemporaryDirectory(prefix="ag-previous-", dir=lab) as folder:
    root = Path(folder)
    assert root.parent == lab and root.resolve(strict=True) == root
    build(root)
    run = subprocess.run(["node", "tests/lab/previous-site.mjs", root.name, *sys.argv[1:]],
                         cwd=desktop, timeout=870, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         encoding="utf-8", errors="replace", creationflags=subprocess.CREATE_NO_WINDOW)
    for line in run.stdout.splitlines():
        if re.match(r"^(Temporary PostgreSQL|Local AG web|Isolated fixture|Normal AG login|Replacement|Local transition|Isolated backend|\s*'[-a-z]+\.mjs:\d+')", line):
            print(line[:225], flush=True)
    if run.returncode:
        raise SystemExit(run.returncode)
assert not root.exists()
print("Disposable previous backend and build folder removed")
