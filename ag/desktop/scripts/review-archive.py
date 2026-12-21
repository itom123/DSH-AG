"""Package an offline, allowlisted review copy and verify every release checksum."""

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path


def require(result, reason):
    if not result:
        raise ValueError(reason)


def digest(stream):
    sha = hashlib.sha256()
    for part in iter(lambda: stream.read(1024 * 1024), b""):
        sha.update(part)
    return sha.hexdigest()


def checksum(content):
    return hashlib.sha256(content).hexdigest()


def manifest(files):
    return "".join(f"{files[key]}  {key}\n" for key in sorted(files)).encode("utf-8")


def read_manifest(path, base):
    rows = {}
    for line in path.read_text("utf-8").splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  ([ A-Za-z0-9._/-]+)", line)
        require(match, "Unexpected manifest row")
        sha, key = match.groups()
        target = base / key
        require(key not in rows and all(p not in ("", ".", "..") for p in key.split("/")), key)
        require(target.resolve(strict=True) == target and target.is_file(), key)
        with target.open("rb") as source:
            require(digest(source) == sha, "Checksum mismatch " + key)
        rows[key] = sha
    return rows


def include_guides(base, version):
    """Regenerate only from hash-checked evidence and bind the standalone bytes to this ZIP."""
    guides = {}
    for slug, script, images in (("start", "guide.mjs", 24), ("sessions", "session-guide.mjs", 48)):
        result = subprocess.run(["node", "scripts/" + script], cwd=Path(__file__).resolve().parents[1],
                                capture_output=True, text=True, encoding="utf-8", timeout=60, check=True,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        filename = base.parent / f"AG-Desktop-{version}-{slug}.html"
        require(filename.resolve(strict=True) == filename and filename.is_file(), "Unexpected guide")
        body = filename.read_bytes()
        require(result.stdout.strip() == f"Guide {slug} {version} {images} screens {len(body)} bytes {checksum(body)}",
                "Unexpected build output for " + slug)
        require(body.count(b"data:image/png;base64,") == images, "Unverified image count for " + slug)
        guides[slug + ".html"] = body
    return guides


def replay(archive, entries):
    """Open the actual ZIP from a separate path with no executables or project files."""
    with tempfile.TemporaryDirectory(prefix="AG desktop 校验 ") as folder:
        relocated = Path(folder).resolve(strict=True)
        for relative in entries:
            target = relocated / relative
            require(target.resolve() == target and target.is_relative_to(relocated), relative)
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as out:
                out.write(archive.read(relative))
        manifest_path = relocated / "SHA256SUMS"
        expected = {k: sha for k, sha in entries.items() if k != "SHA256SUMS"}
        require(read_manifest(manifest_path, relocated) == expected, "Extracted review mismatch")
        tests = ["evidence-page.mjs", "gallery-page.mjs"]
        if "sessions.html" in entries:
            tests += ["guide-page.mjs", "session-guide-page.mjs"]
        for script in tests:
            subprocess.run(["node", "tests/lab/" + script, "--archive", str(relocated)],
                           cwd=Path(__file__).resolve().parents[1], check=True, timeout=240,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        require(read_manifest(manifest_path, relocated) == expected, "Review changed during replay")
        require({p.relative_to(relocated).as_posix() for p in relocated.rglob("*") if p.is_file()}
                == set(entries), "Unexpected writes inside review")
    require(not relocated.exists(), "Review extraction retained")
    print("Standalone review passed, test extraction removed")


def build(base, version):
    sums = base / "SHA256SUMS"
    require(base.resolve(strict=True) == base and sums.resolve(strict=True) == sums, "Unexpected output")
    rows = read_manifest(sums, base)
    name = "AG-Desktop-" + version + "-review.zip"
    release = base / name
    require(release.resolve() == release, name)
    rows.pop(name, None)
    report = json.loads((base / "evidence/cross-platform.json").read_text("utf-8"))
    check = json.loads((base / "evidence/gallery-check.json").read_text("utf-8"))
    require(version == report["version"] and check["decoded"] == report["screenshots"], "Image count")
    require(not check["networkRequests"] and not check["errors"] and len(check["viewports"]) == 16, "Gallery tests")
    require(check["scope"]["definitions"] == report["nativeProfile"]["definitions"] and
            len(check["scope"]["viewports"]) == 12, "Coverage and inventory tests")
    for key, value in report["archives"].items():
        require(rows.get(key) == value, key)
    require(len(report["archives"]) == 2 and report["zipCRC"], "Missing release checks")
    allowed = re.compile(r"(?:report\.html|gallery\.html|scope\.html|models\.html|macOS/mac-package\.json|evidence/(?:native/|mac/)?[a-z0-9-]+\.(?:json|png)|evidence/native/ag-motion\.mp4)")
    private = re.compile(
        rb'(?i)(?:[A-Z]:\\\\Users\\\\|/Users/|/private/tmp/|Bearer\s+|\bsk-[A-Za-z0-9_-]{28,}|'
        rb'[?&](?:code|state)=|"(?:access_?token|api_?key|refresh_?token|password|client_?secret)"\s*:)'
    )
    entries = {k: v for k, v in rows.items() if allowed.fullmatch(k)}
    require({"report.html", "gallery.html", "scope.html", "evidence/cross-platform.json", "evidence/gallery-check.json",
             "evidence/mac/profile.json", "evidence/mac/launcher.json", "macOS/mac-package.json",
             "evidence/native-components.json"} <= entries.keys(), "Missing review files")
    if report.get("service"):
        require({"models.html", "evidence/gateway-effort.json"} <= entries.keys(), "Missing effort checks")
        require(check["models"]["records"] == 97 and len(check["models"]["layouts"]) == 24, "Model coverage")
    clip = "evidence/native/ag-motion.mp4"
    require((clip in entries) == (clip in (base / "report.html").read_text("utf-8")) ==
            ("evidence/native/ag-motion.json" in entries), "Incomplete optional motion recording")
    exclusions = set(report["archives"]) | {"Windows/AG Desktop/AG Desktop.exe",
                                             "Windows/AG Desktop/resources/app.asar"}
    require(rows.keys() - entries.keys() == exclusions, "Unexpected file type")
    note = (
        f"AG_> {version} · 双平台离线审阅\n\n"
        "解压后先打开 gallery.html。按场景查看两端截图，左右键翻页，点击图片可看原图。\n"
        "打开 scope.html 查看两端已验收能力、限制和原生插件清单。\n"
        + ("首次使用请打开 sessions.html 看会话与推理，或打开 start.html 跟着图例设置两个子智能体。两份指南均支持切换中英文及系统。\n"
           "打开 models.html 切换中英文，搜索型号，查看推理参数和压缩点。\n"
           "\nOpen sessions.html for context, thinking effort, chats, handoffs and imports.\n"
           "Open start.html to try a two-agent graph with a sample CSV. Select your language and platform in either guide.\n"
           "Open gallery.html and search for English to see the interface on both platforms.\n"
           "The guides work offline. Running the example in AG_> uses the connected AG account and may incur charges.\n"
           "Open models.html for the English model reference and gateway checks.\n" if report.get("service") else "")
        + "打开 report.html 核对 Windows 实装、运行过程和早期正式账户的单独记录。\n"
        "evidence/cross-platform.json 记录应用、适配器与原生组件比对结果。\n"
        "本包仅含审阅资料和文件摘要。安装程序和 Mac 应用需单独取得。\n"
        "本次授权、模型与声音使用隔离数据。截图中的分组和金额仅供演示。\n"
        "SHA256SUMS 用于核对审阅文件，RELEASE-SHA256SUMS 用于核对单独交付的应用文件。\n"
    ).encode("utf-8-sig")
    text = {"START.txt": note, "RELEASE-SHA256SUMS": manifest({k: rows[k] for k in exclusions})}
    if report.get("service"):
        text.update(include_guides(base, version))
    entries.update({k: checksum(body) for k, body in text.items()})
    text["SHA256SUMS"] = manifest(entries)
    entries["SHA256SUMS"] = checksum(text["SHA256SUMS"])
    with tempfile.TemporaryDirectory(prefix="ag-review-", dir=base) as folder:
        dest = Path(folder) / name
        with zipfile.ZipFile(dest, "x") as target:
            for key in sorted(entries):
                data = text[key] if key in text else (base / key).read_bytes()
                require(entries[key] == checksum(data), key)
                if key.endswith((".json", ".html")):
                    require(not private.search(data), "Review private fields in " + key)
                info = zipfile.ZipInfo(key)
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                target.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=5)
        with zipfile.ZipFile(dest) as copy:
            require(sorted(copy.namelist()) == sorted(entries) and copy.testzip() is None, "Archive index")
            for key, value in entries.items():
                with copy.open(key) as stream:
                    require(value == digest(stream), key)
            if sys.argv[1:] == ["--replay"]:
                replay(copy, entries)
        with dest.open("rb") as stream:
            rows[name] = digest(stream)
        os.replace(dest, release)
        updated = Path(folder) / "manifest.txt"
        updated.write_bytes(manifest(rows))
        os.replace(updated, sums)
    require(read_manifest(sums, base) == rows, "Final manifest readback")
    print(json.dumps({"verified": len(rows), "review": name, "entries": len(entries),
                      "screenshots": report["screenshots"], "bytes": release.stat().st_size,
                      "sha256": rows[name]}, ensure_ascii=False))


if __name__ == "__main__":
    require(sys.argv[1:] in ([], ["--replay"]), "Invalid archive arguments")
    desktop = Path(__file__).resolve().parents[1]
    release_version = json.loads((desktop / "package.json").read_text("utf-8"))["version"]
    require(re.fullmatch(r"\d+\.\d+\.\d+", release_version), "Unexpected version")
    build(desktop.parent / "output" / ("AG-Desktop-" + release_version), release_version)
