import hashlib
import io
import json
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

RELEASE = "dsh-v1.0.0-rc.1"
VERSION = RELEASE.removeprefix("dsh-v")
VERIFY = Path(__file__).resolve().parents[1] / "verify.py"


def digest(data):
    return hashlib.sha256(data).hexdigest()


class Verify(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Pin test")
        self.git("config", "user.email", "pin-test@example.invalid")
        self.git("config", "core.autocrlf", "false")
        self.write("package.json", {"version": VERSION})
        self.inputs = {f"input/{n}": f"release bytes {n}\n".encode() for n in range(52)}
        for name, data in self.inputs.items():
            self.write(name, data)
        self.ref = self.commit()
        self.git("tag", "-am", "Test release", RELEASE)
        self.write("input/0", b"tracking bytes\n")
        self.write("input/1", b"tracking bytes\n")
        self.tree = self.commit()
        (self.root / "ag").mkdir()
        shutil.copyfile(VERIFY, self.root / "ag/verify.py")
        self.manifest = {"dependencies": {"@deepseek-ai/dsh": VERSION},
                         "devDependencies": {"@deepseek-ai/dsh-test": VERSION}}
        self.pin = {"ref": self.ref, "release": RELEASE, "sha256": "0" * 64,
                    "tracking": {"ref": self.tree, "workspaceVersion": VERSION},
                    "files": {k: digest(v) for k, v in self.inputs.items()}}
        self.save()
        self.commit()

    def write(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data if isinstance(data, bytes) else json.dumps(data).encode())

    def git(self, *args):
        return subprocess.check_output(["git", "-c", "core.hooksPath=", *args], cwd=self.root, text=True).strip()

    def commit(self):
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def save(self):
        self.write("ag/desktop/scripts/dsh-sources.json", self.pin)
        self.write("ag/desktop/package.json", self.manifest)

    def verify(self, *, rejects=None, includes=None, full=False, archive=None):
        self.save()
        command = [sys.executable, "-I", "-B", "ag/verify.py"]
        if not full:
            command.append("--source-only")
        if archive is not None:
            command.extend(["--archive", str(archive)])
        result = subprocess.run(command, cwd=self.root, capture_output=True, text=True, check=False)
        output = result.stdout + result.stderr
        if rejects:
            self.assertNotEqual(result.returncode, 0, output)
            self.assertIn(rejects, output)
        else:
            self.assertEqual(result.returncode, 0, output)
            self.assertIn(includes, output)

    def legacy(self):
        self.pin.pop("tracking")
        self.pin.update(ref=self.tree, release="snapshot-" + self.tree, workspaceVersion=VERSION)
        self.pin["files"] = {name: digest((self.root / name).read_bytes()) for name in self.inputs}

    def archive(self, files):
        path = self.root / "fixture.tar.gz"
        with tarfile.open(path, "w:gz") as archive:
            for name, data in files.items():
                item = tarfile.TarInfo(f"deepseek-harness-{self.ref}/{name}")
                item.size = len(data)
                archive.addfile(item, io.BytesIO(data))
        return path

    def test_p1_tracking_tree(self):
        self.verify(includes="2 inputs differ")

    def test_p2_legacy(self):
        self.legacy()
        self.verify(includes="Candidate source snapshot-")

    def test_p3_full_release(self):
        self.verify(full=True, includes="Matching version labels")

    def test_valid_archive(self):
        archive = self.archive(self.inputs)
        self.pin["sha256"] = digest(archive.read_bytes())
        self.verify(archive=archive, includes="Archive cross-checked")

    def test_n1_invalid_ref(self):
        for ref in (self.ref[:8], "q" * 40):
            with self.subTest(ref=ref):
                self.pin["ref"] = ref
                self.verify(rejects="Expected full Git ID")

    def test_n2_missing_commit(self):
        self.pin["ref"] = "f" * 40
        self.verify(rejects="Missing release commit")

    def test_n3_tag_points_elsewhere(self):
        self.git("tag", "-f", RELEASE, self.tree)
        self.verify(rejects="Release tag mismatch")

    def test_n4_version_label_mismatch(self):
        self.pin["release"] = "dsh-v1.0.0-rc.2"
        self.verify(rejects="Release label differs")

    def test_n5_release_after_tracking(self):
        self.git("checkout", "--detach", self.ref)
        (self.root / "ag").mkdir()
        shutil.copyfile(VERIFY, self.root / "ag/verify.py")
        self.git("tag", "-f", RELEASE, self.tree)
        self.pin["ref"] = self.tree
        self.pin["tracking"]["ref"] = self.ref
        self.verify(rejects="--is-ancestor")

    def test_n6_unrelated_tracking(self):
        tree_object = self.git("rev-parse", self.tree + "^{tree}")
        unrelated = self.git("commit-tree", tree_object, "-m", "disconnected")
        self.pin["tracking"]["ref"] = unrelated
        self.verify(rejects="--is-ancestor")

    def test_n7_outside_ag_changes(self):
        self.write("input/0", b"unexpected")
        self.verify(rejects="differ from the tracking upstream revision")
        self.git("add", "input/0")
        self.write("input/0", b"tracking bytes\n")
        self.verify(rejects="differ from the tracking upstream revision")
        self.git("commit", "-qm", "unexpected indexed change")
        self.verify(rejects="differ from the tracking upstream revision")

    def test_n8_bad_input_hash(self):
        self.pin["files"]["input/0"] = "0" * 64
        self.verify(rejects="Pinned hash differs from release object")

    def test_n9_missing_release_blob(self):
        self.pin["files"]["input/missing"] = self.pin["files"].pop("input/0")
        self.verify(rejects="input/missing")

    def test_n10_inventory_size(self):
        removed = self.pin["files"].pop("input/0")
        self.verify(rejects="Review changes to the upstream input inventory")
        self.pin["files"].update({"input/0": removed, "extra": removed})
        self.verify(rejects="Review changes to the upstream input inventory")

    def test_n11_unsafe_path(self):
        files = self.pin["files"]
        removed = files.pop("input/0")
        for name in ("../x", self.root.joinpath("x").as_posix(), "ag/x"):
            with self.subTest(name=name):
                files[name] = removed
                self.verify(rejects="Invalid input path")
                del files[name]

    def test_n12_invalid_release_kind(self):
        for release, error in (("snapshot-" + self.ref, "Snapshot must match"),
                               ("snapshot-" + self.tree, "Unexpected snapshot name"),
                               ("foo", "Invalid DSH release label")):
            with self.subTest(release=release):
                self.pin["release"] = release
                self.verify(rejects=error)

    def test_n13_wrong_tracking_version(self):
        self.pin["tracking"]["workspaceVersion"] = "0.0.0"
        self.verify(rejects="Tracking workspace version differs")

    def test_n14_bad_archive(self):
        self.verify(archive=self.archive(self.inputs), rejects="archive digest changed")
        files = dict(self.inputs, **{"input/0": b"tampered"})
        archive = self.archive(files)
        self.pin["sha256"] = digest(archive.read_bytes())
        self.verify(archive=archive, rejects="Archive input mismatch")
        del files["input/0"]
        archive = self.archive(files)
        self.pin["sha256"] = digest(archive.read_bytes())
        self.verify(archive=archive, rejects="Missing archive inputs")

    def test_n15_mixed_runtime_or_snapshot(self):
        for group, package in (("dependencies", "@deepseek-ai/dsh"),
                               ("devDependencies", "@deepseek-ai/dsh-test")):
            with self.subTest(group=group):
                self.manifest[group][package] = "1.0.0"
                self.verify(full=True, rejects="Runtime migration incomplete")
                self.manifest[group][package] = VERSION
        self.legacy()
        self.pin["tracking"] = {"ref": self.tree, "workspaceVersion": VERSION}
        self.verify(full=True, rejects="Snapshots are not packageable")

    def test_n16_legacy_working_bytes(self):
        self.legacy()
        # The legacy Git diff normalizes CRLF via autocrlf, but the byte check must still reject it.
        self.git("config", "core.autocrlf", "true")
        path = self.root / "input/0"
        path.write_bytes(path.read_bytes().replace(b"\n", b"\r\n"))
        self.verify(rejects="Local input mismatch")


if __name__ == "__main__":
    unittest.main()
