"""Check upstream provenance independently of runtime admission."""
import argparse
import hashlib
import json
import re
import subprocess
import tarfile
from pathlib import Path

ag = Path(__file__).resolve().parent
root = ag.parent
parser = argparse.ArgumentParser()
parser.add_argument("--source-only", action="store_true", help="Check source identity without certifying a runtime")
parser.add_argument("--archive", type=Path, help="Cross-check a release archive against the Git input pins")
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


def verify_legacy():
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


def commit(sha, label):
    require(isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{40}", sha), f"Expected full Git ID for {label}")
    try:
        resolved = git("rev-parse", "--verify", sha + "^{commit}").decode().strip()
    except subprocess.CalledProcessError:
        resolved = None
    require(resolved == sha, f"Missing {label} commit {sha}")
    return sha


def object_version(ref):
    return json.loads(git("cat-file", "blob", ref + ":package.json"))["version"]


def check_archive(path, ref, files):
    with path.open("rb") as stream:
        require(hashlib.file_digest(stream, "sha256").hexdigest() == spec["sha256"], "DSH archive digest changed")
        stream.seek(0)
        prefix = f"deepseek-harness-{ref}/"
        seen = set()
        with tarfile.open(fileobj=stream, mode="r|gz") as archive:
            for member in archive:
                if not member.name.startswith(prefix):
                    continue
                name = member.name[len(prefix):]
                if name not in files:
                    continue
                require(member.isfile() and name not in seen, f"Unexpected archive member {name}")
                with archive.extractfile(member) as source:
                    require(hashlib.sha256(source.read()).hexdigest() == files[name], f"Archive input mismatch {name}")
                seen.add(name)
        require(seen == files.keys(), f"Missing archive inputs: {', '.join(sorted(files.keys() - seen))}")


def verify_tracking():
    ref = commit(spec["ref"], "release")
    tracking = spec["tracking"]
    require(isinstance(tracking, dict), "Invalid tracking pin")
    tree = commit(tracking.get("ref"), "tracking")
    git("merge-base", "--is-ancestor", tree, "HEAD")
    paths = ("--", ".", ":(exclude)ag/**")
    for revisions in ((tree, "HEAD"), ("--cached", tree), (tree,)):
        require(not git("diff", "--no-ext-diff", "--name-only", *revisions, *paths),
                "Tracked files outside ag/ differ from the tracking upstream revision")
    require(object_version(tree) == tracking.get("workspaceVersion"), "Tracking workspace version differs")

    release = spec["release"]
    version = re.fullmatch(r"dsh-v(\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?)", release)
    if release.startswith("snapshot-"):
        require(release == "snapshot-" + ref, "Unexpected snapshot name")
        require(tree == ref, "Snapshot must match the tracking revision")
    else:
        require(version, "Invalid DSH release label")
        require(object_version(ref) == version[1], "Release label differs from source version")
        tag = "refs/tags/" + release
        if tag.encode() in git("for-each-ref", "--format=%(refname)", tag).splitlines():
            require(git("rev-parse", tag + "^{commit}").decode().strip() == ref, "Release tag mismatch")
        else:
            print("Release tag not verified offline")
        git("merge-base", "--is-ancestor", ref, tree)

    files = spec["files"]
    require(len(files) == 52, "Review changes to the upstream input inventory")
    drift = []
    for name, digest in files.items():
        require(not Path(name).is_absolute() and not Path(name).drive and ".." not in name.split("/")
                and "\\" not in name and not name.lower().startswith("ag/"), f"Invalid input path {name}")
        data = git("cat-file", "blob", ref + ":" + name)
        require(hashlib.sha256(data).hexdigest() == digest, f"Pinned hash differs from release object {name}")
        if tree == ref:
            require(read(name) == data, f"Local input mismatch {name}")
        elif git("--literal-pathspecs", "ls-tree", ref, "--", name) != git("--literal-pathspecs", "ls-tree", tree, "--", name):
            drift.append(name)
    print(f"Verified {len(files)} DSH source inputs at {ref} (release {release})")
    print(f"Tracking tree {tree} (workspace {tracking['workspaceVersion']})")
    print(f"{len(drift)} inputs differ in the tracking tree; builds use the release copy")
    for name in sorted(drift):
        print(f"  {name}")
    archive = root / f"ag/desktop/.tmp-upstream/{ref}.tar.gz"
    if args.archive is not None or archive.exists():
        check_archive(args.archive or archive, ref, files)
        print("Archive cross-checked against Git input pins")
    else:
        print("Archive not cross-checked")

    manifest = json.loads(read("ag/desktop/package.json"))
    runtime = manifest.get("dependencies", {}).get("@deepseek-ai/dsh")
    print(f"Desktop dependency {runtime}.")
    if not args.source_only:
        require(version, "Snapshots are not packageable")
        require(runtime == version[1] and all(
            value == version[1]
            for group in ("dependencies", "devDependencies", "optionalDependencies")
            for name, value in manifest.get(group, {}).items()
            if name == "@deepseek-ai/dsh" or name.startswith("@deepseek-ai/dsh-")
        ), "Runtime migration incomplete. Do not package mixed versions.")
        print("Matching version labels do not certify runtime or platform compatibility.")


if "tracking" in spec:
    verify_tracking()
else:
    verify_legacy()
