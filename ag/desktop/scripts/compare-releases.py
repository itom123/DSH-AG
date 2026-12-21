"""Read-only cross-check of the two private release formats, using the standard library.

The release identity, profile bundles, guides and native source follow dsh-v0.3.0-rc.4. Counts and
receipts taken from packaged evidence still describe the 0.8.2 release; re-derive them from the
next release's evidence.
"""

import hashlib
import json
import re
import zipfile
from pathlib import Path, PurePosixPath

if not __debug__:
    raise RuntimeError("Release verification requires Python assertions")

desktop = Path(__file__).resolve().parent.parent
package = json.loads((desktop / "package.json").read_text("utf-8"))
version = package["version"]
assert re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version)
base = desktop.parent / "output" / ("AG-Desktop-" + version)


def file(name):
    candidate = base / name
    assert candidate.resolve(strict=True) == candidate and candidate.is_file(), name
    return candidate


def unique_fields(pairs):
    obj = dict(pairs)
    assert len(obj) == len(pairs), "Duplicate evidence field"
    return obj


def data(name):
    return json.loads(file(name).read_text("utf-8"), object_pairs_hook=unique_fields)


def digest(stream):
    result = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1048576), b""):
        result.update(chunk)
    return result.hexdigest()


def check(name, expected):
    with file(name).open("rb") as src:
        assert digest(src) == expected, name


def rows_hash(rows):
    return hashlib.sha256(json.dumps(rows, separators=(",", ":")).encode()).hexdigest()


def check_hosts(hosts, directory, features):
    # Order is the four index.js writes in uiCopy. Stock is read separately
    # from the production install. Both MCP and Plugin Manager also occur in
    # the declared profile, whose entry hashes must agree with these pins.
    names = ("dsh-mcp-client", "dsh-session-auto-resume", "dsh-experimental-speech-to-text")
    assert [p["path"] for p in hosts] == [
        "node_modules/@deepseek-ai/" + name + "/lib/index.js" for name in names
    ], "Host order"
    assert all(p.keys() == {"path", "sourceSHA256", "sha256"} for p in hosts)
    rows = [(name, p["sourceSHA256"], p["sha256"]) for name, p in zip(names, hosts)]
    assert rows_hash(rows) == "bae9bb243ce47dda199d7ab553a1e4c042e6230fdf7f020f6450be8bf8ab4223", "Host receipts"
    for p in hosts:
        assert features[p["path"]] == p["sha256"] != p["sourceSHA256"], p["path"]

    # The session controller is staged separately, before uiCopy.
    path = "node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js"
    assert directory == {
        "path": path,
        "sourceSHA256": "b01d403a8519fe3f1b18fd7f4a1733b345c0465582776f594d8d13b3b0310c28",
        "sha256": features[path],
    }, "Project directory receipt"


def presentation_files(left, right, features):
    # uiCopy returns client.js only. Never use a client as its Host witness.
    assert left == right
    assert all(p.keys() == {"name", "sourceSHA256", "sha256"} for p in left)
    assert [p["name"] for p in left] == [
        "dsh-client-ui-chat", "dsh-client-ui-permission-presets", "dsh-client-ui-commands",
        "dsh-cua", "dsh-client-ui-settings-web-search", "dsh-client-ui-model-selection",
        "dsh-client-ui-user-questions", "dsh-client-ui-conversation", "dsh-client-ui-input-trigger",
        "dsh-client-ui-skill", "dsh-client-ui-connectors", "dsh-client-ui-plugin-manager",
        "dsh-session-auto-resume", "dsh-client-ui-workspace", "dsh-client-ui-primitives",
        "dsh-client-ui-attachment", "dsh-client-ui-sidebar-documentpreview", "dsh-client-ui-message-feedback",
        "dsh-client-ui-plugin-market", "dsh-client-ui-settings-general",
    ]
    # Independently pin every ordered (name, stock, rendering) triple. See parity/README.md.
    rows = [(p["name"], p["sourceSHA256"], p["sha256"]) for p in left]
    assert rows_hash(rows) == "d5e60803bfa11d3b75a82d36ccad248b575145d4c735bd97bc99555dfd5e0893", "UI receipts"
    prefix = "runtime/node_modules/@deepseek-ai/"
    files = {
        prefix + "dsh-mcp-client/lib/index.js": "fd893a801fa12fb2db69a672aa0d8fc4cfdc0dbe5e0ba767bc222910b1cfbaa9",
        prefix + "dsh-session-auto-resume/lib/index.js": "767e93d8fd74a0ed80483187fcdfd526892bbb75a952e4d1ef27e93b9145a5a1",
        prefix + "dsh-api-session-controller/lib/index.js": "2cf80b22d4afe4fbae778a63f642f7da4af6efa5453ba2337a45f0c0e5443330",
        prefix + "dsh-experimental-speech-to-text/lib/index.js": "a5a26c6a8c40298a4bfae922a54e75a6316aab6e62abf6ec463fabb56dabc7f2",
        prefix + "dsh-command-goal/lib/index.js": "54dc9af6940f64c59545b1208f9d0cb1f2b4e98d82b0642ea71c9e99c969c310",
        prefix + "dsh-client-ui-reference/lib/client.js": "f708a14cb6fb5b6d857fe6a8012e385b36d25f186ac221a92f7892565b3563b9",
    }
    for name, source, rendered in rows:
        assert source != rendered
        files[prefix + name + "/lib/client.js"] = rendered

    def stock_inputs(packages, expected, scope):
        paths = ["@deepseek-ai/" + dep + "/lib/index.js" for dep in packages]
        stock = [(path, features["node_modules/" + path]) for path in paths]
        assert rows_hash(stock) == expected, scope
        for path, sha in stock:
            files["runtime/node_modules/" + path] = sha

    stock_inputs(("dsh-agent-loop", "dsh-schedule", "dsh-tool-session-control", "dsh-agent",
                  "dsh-llm", "dsh-session-store", "dsh-session-data", "cordis"),
                 "c9f6a0be28722a69c0d937db92fa927e8369947e2a138d84a113abf57843540b", "engine inputs")
    # Fork confirmation and history import also depend on these unchanged DSH modules.
    stock_inputs(("dsh-session", "dsh-session-data-persisted", "dsh-session-persistence",
                  "dsh-session-projection", "dsh-commands", "dsh-permission-presets"),
                 "ca7bcc433f7eee0bbd20aa45df172b6349d7583826438eaeff6cf0e80ecedd5d", "session readback")
    # Speech protocol and reasoning translation have the same rendering on both platforms.
    media = (
        "dsh-experimental-speech-to-text/lib/index.js",
        "dsh-experimental-api-speech-to-text/lib/index.js",
        "dsh-experimental-api-speech-to-text/lib/typert.host.js",
        "dsh-experimental-api-speech-to-text/lib/typert.remote-client.js",
        "dsh-speech-to-text-deepseek/lib/index.js",
        "dsh-experimental-client-ui-cot-translation/lib/index.js",
        "dsh-experimental-client-ui-cot-translation/lib/client.js",
        "dsh-experimental-translator/lib/index.js",
    )
    rows = [(name, features["node_modules/@deepseek-ai/" + name]) for name in media]
    assert rows_hash(rows) == "761dc5270db8c3522bff1a263d7f0e60b7d16d34fb958097bebb47b44c962576", "media"
    for name, sha in rows:
        files[prefix + name] = sha
    for name, sha in files.items():
        assert features[name.removeprefix("runtime/")] == sha, name
    return files


def check_stamps(windows, apple):
    # SHA-256 of each platform's ASCII engine-version, derived from the reviewed sources.
    assert windows == "83f89db6a8828ab47785fa766a361afd31f011361af2d4aaefcb5cdf0daeda7e", "Windows stamp"
    assert apple == "3e93a4435e4252a841a4d4ce1f633dcf47ec37a4d8456d27cb1cc5890950d12c", "macOS stamp"


def source_stamps():
    # Reproduce the writer from independent ordered inputs. Read bytes so
    # Windows newline conversion cannot make a different export look current.
    inputs = (
        "runtime.mjs", "build-pnpm.mjs", "mac-resources.mjs", "cua-native.mjs", "cua-offline.mjs",
        "voice-assets.mjs", "preset-defaults.mjs", "ui-copy.mjs", "workbench-ui.mjs", "indicator-ui.mjs",
        "../src/turn-activity.ts",
        "../src/native/admission.mjs", "../src/native/admission-store.mjs", "../src/native/receipts.mjs",
        "../src/native/held-drafts.mjs", "../runtime/ag-ui/held-input.mjs", "plugin-state.mjs",
        "recovery.mjs", "../runtime/presets.mjs", "voice-copy.mjs", "media-choice.mjs", "plugin-guides.mjs",
        "approval-ui.mjs", "../src/approval.ts", "../assets/strike.ts", "../assets/strike-icons.json",
        "../src/i18n.ts", "../src/en.json", "../src/model-policy.ts", "market-display.mjs", "project-directory.mjs",
        "../src/native/viewport.mjs", "../src/model-options.ts",
    )
    manifests = b"\n".join((desktop / f).read_bytes() for f in ("package.json", "pnpm-lock.yaml", ".npmrc"))
    install = hashlib.sha256(manifests).hexdigest().encode("ascii")
    files = [(f, (desktop / "scripts" / f).read_bytes()) for f in inputs]
    # The writer joins with LF. Also seal individual boundaries, since moving
    # a line between neighbouring files can leave the concatenation unchanged.
    rows = [(f, hashlib.sha256(data).hexdigest()) for f, data in files]
    assert rows_hash(rows) == "0a36902f13a2298ee6a9571bb56913985783d74dbf1d62d4ec86153a88551037", "stamp inputs"
    scripts = b"\n".join(data for _, data in files)
    stamps = []
    for platform in (b"win32-x64", b"darwin-arm64"):
        raw = hashlib.sha256(install + scripts + b"\n" + platform).hexdigest()
        stamps.append(hashlib.sha256(raw.encode("ascii")).hexdigest())
    return tuple(stamps)


def check_adapters(adapter):
    reviewed = ("host.mjs", "worker.mjs", "paused-config.mjs", "startup-recovery.mjs", "ask.mjs",
                "ag-ui/managed.mjs", "ag-ui/index.mjs", "ag-ui/web-search.mjs", "ag-ui/gateway.mjs", "ag-ui/summary-profile.mjs",
                "ag-ui/fork-save.mjs", "ag-ui/import-session.mjs", "ag-ui/retry.mjs",
                "ag-ui/held-input.mjs", "ag-ui/instructions.mjs",
                "ag-ui/history-worker.mjs", "ag-ui/speech.mjs", "ag-ui/images.mjs", "ag-ui/workflows.mjs",
                "ag-ui/mcp-channel.d.mts", "ag-ui/mcp-channel.mjs", "ag-ui/mcp-credentials.mjs")
    rows = sorted((name, adapter[name]) for name in reviewed)
    assert rows_hash(rows) == "ad83d17b47000fd2ea8945abaf854cb668dfc24730ab0f6ed1c184e45bccf188", "adapters"
    generated = {"desktop-host.mjs", "ag-ui/client.js"}
    assert generated <= adapter.keys()
    copied = sorted((k, v) for k, v in adapter.items() if k not in generated)
    assert rows_hash(copied) == "90eb0c26f10be854baa6f9476a3135846f94d08cc604b59a8fbc3c4771d27b30", "copied adapters"


def check_sources(sources):
    # The UI and stamps alone cannot attest to the native-only changes.
    # Include the bilingual session guide separately from the 30 plugin guides.
    assert sources.keys() == {"src/native/recovery.jsx", "src/native/library.jsx", "src/en.json",
                              "src/main/client.ts", "scripts/session-guide.mjs"}
    assert rows_hash(sorted(sources.items())) == "23e0473353bd5bf7da63b57a6fa67f7c2cff24ca26cc4dcce3885eeddc74e22c", "reviewed sources"
    for name, sha in sources.items():
        assert hashlib.sha256((desktop / name).read_bytes()).hexdigest() == sha, name


def check_features(features):
    native = {"ag-computer-use.json", "engine-version", "speech/assets.json", "speech/AGSpeech.exe",
              "node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/cua-helper.json"}
    assert len(features) == 109 and native <= features.keys(), "native feature inventory"
    # All 88 staged package texts and 16 unchanged inputs. Presets are
    # independent profile receipts and must never displace a native key.
    packages = sorted((k, v) for k, v in features.items() if k not in native)
    assert rows_hash(packages) == "7a1cd6986b8a4ce7158d2b1b80a58aa780dd1494afa1da739e29f1dd7e52788b", "package features"
    for name in sorted(native):
        check("Windows/AG Desktop/resources/runtime/" + name, features[name])


def check_profile(rows):
    # Preserve aliases, declaration order, resolved exports and activation
    # semantics. Entry byte hashes are checked against each delivery below.
    ids = [(r["id"], r["name"], r["version"], r["entry"], r["profile"], r["disabledByHost"]) for r in rows]
    assert rows_hash(ids) == "c046517621fb8e9f8a22c2e7a852fcc12481819424a79b2a2cc97173bf278a9c", "profile declarations"


def profile_files(presets, bundles):
    assert all(p.keys() == {"name", "sourceSHA256", "sha256"} for p in presets)
    rows = [(p["name"], p["sourceSHA256"], p["sha256"]) for p in presets]
    assert rows_hash(rows) == "77c8f3f325113eaf7026b7d68c279f65ca5fd32a909928c1815d2e3b773bebd8", "preset receipts"
    assert bundles == [
        {"name": "dsh-base", "sha256": "846fdee7e4847b661d906fdd6fc08c0d267bdade2826da06679a91c91ad7e3fb", "inserted": 104},
        {"name": "dsh-web-app", "sha256": "b35257903a28d7a94f44539cf0a05b4b8b8163165e52b98fab295323cb704773", "inserted": 121},
    ], "profile bundles"
    prefix = "runtime/node_modules/@deepseek-ai/"
    files = {prefix + "dsh-web-app/presets/" + name + ".patch.yml": sha for name, _, sha in rows}
    for bundle in bundles:
        files[prefix + bundle["name"] + "/cordis.patch.yml"] = bundle["sha256"]
    return files


def plugin_copy(features):
    # Independent of the two speech clients and 22 platform-specific bundle resources.
    # The returned paths enter the same direct Windows and reopened archive checks as JS.
    providers = ("speech-to-text-deepseek", "text-to-speech-deepseek", "session-auto-resume")
    guides = (
        "client-ui-connectors", "experimental-auto-review", "experimental-badge-skill-bundle",
        "experimental-cot-translation-bundle", "experimental-forge-bundle", "experimental-inspector-profile",
        "experimental-plugin-market-bundle", "experimental-ralph-bundle", "experimental-session-search",
        "experimental-session-titles-bundle", "experimental-terminal-bundle", "experimental-tool-worktree",
        "session-auto-resume", "timeline",
    )

    def pairs(packages, files, expected):
        paths = sorted("@deepseek-ai/dsh-" + name + "/" + file for name in packages for file in files)
        rows = [(p, features["node_modules/" + p]) for p in paths]
        assert rows_hash(rows) == expected, files
        return {"runtime/node_modules/" + p: sha for p, sha in rows}

    cards = pairs(providers, ("locale/zh.json", "locale/en.json"),
                  "57f2db6623c6baf1645aeeff137a40bb1caa8ee8b2827fe5ebf7c3771b657129")
    details = pairs(guides, ("docs/DETAIL.zh.md", "docs/DETAIL.md"),
                    "26d705997538e5be2f568c819aa277e5dce8bfb7884a7a389b9313874df539ba")
    return {**cards, **details}


def check_voice(features, archive):
    # These resources render per platform. Read each delivered copy and
    # compare its own pins, even if the two packages agree with each other.
    clients = {
        "dsh-experimental-client-ui-voice-input": (
            "472a7070a6e0385307f1d74ba3b4dec308bfedc5d25fffd99d9a7c85571db3d1",
            "4f1510200110ac73690575e2c55f8864a7d36970b7f53d12163e89db8855a074"),
        "dsh-client-ui-read-aloud": (
            "61cf453af088e9a39221ef3b6d49adf1dbe160061e3089947c47efe6aab07418",
            "8e929a172f8b35f9db919ec97bf9448abd23bbdff8fc467e7f24b0e484470b7f"),
    }

    delivered_files = {}

    def delivered(path):
        name = "node_modules/" + path
        windows_sha = features[name]
        check("Windows/AG Desktop/resources/runtime/" + name, windows_sha)
        with archive.open("AG Desktop.app/Contents/Resources/runtime/" + name) as src:
            delivered_files[name] = digest(src)
        return windows_sha, delivered_files[name]

    for package, pins in clients.items():
        assert delivered("@deepseek-ai/" + package + "/lib/client.js") == pins, package
    resources = ["cordis.patch.yml", "docs/DETAIL.zh.md", "docs/DETAIL.md"]
    resources.extend("locale/" + lang + ".json" for lang in ("zh", "en", "ja", "es", "fr", "de", "ru", "pt"))
    bundles = ("dsh-experimental-voice-input-bundle", "dsh-read-aloud-bundle")
    paths = sorted("@deepseek-ai/" + bundle + "/" + resource for bundle in bundles for resource in resources)
    values = [(path, delivered(path)) for path in paths]
    assert rows_hash([(p, w) for p, (w, _) in values]) == "3a4cccdfc0dd6066b224c9d8a60fd4fc7a15230fb547927da1340ec494b1aff3", "Windows voice resources"
    assert rows_hash([(p, m) for p, (_, m) in values]) == "bd4fc0b7a6c29e714f3ad31cf7a3f8bde08346157a7c1de2852836b6489142c1", "macOS voice resources"
    return delivered_files


def check_scope(common, apple_voice):
    shared = {path.removeprefix("runtime/"): sha for path, sha in common.items()}
    assert len(shared) == 84 and len(apple_voice) == 24 and shared.keys().isdisjoint(apple_voice)
    packages = sorted({**shared, **apple_voice}.items())
    assert rows_hash(packages) == "750c6cb7f508e178a6bec3a9ef506d8d66bd5eebff96c396b5c207d03297673c", "macOS package features"


win = data("evidence/native/suite.json")
mac = data("evidence/mac/suite.json")
setup = data("evidence/setup.json")
app = data("macOS/mac-package.json")
assert win["version"] == mac["version"] == app["version"] == setup["version"] == version
assert app["arch"] == "arm64" and all(app[k] is True for k in ("reopened", "strict", "fuses"))
assert app["id"] == "org.getag.desktop" and app["entry"] == "ag-desktop"
assert all(mac["build"].get(key) == value for key, value in app.items())
assert app["archive"] == "AG-Desktop-" + version + "-mac-arm64.zip"
apple = "macOS/" + app["archive"]
windows = "Windows/AG-Desktop-" + version + "-win-x64-setup.exe"
check(apple, mac["build"]["archiveSHA256"])
check(windows, setup["installerSHA256"])
check("Windows/AG Desktop/AG Desktop.exe", win["build"]["executable"])

# Validate every screenshot and result against the platform that captured it.
for name, suite in (("native", win), ("mac", mac)):
    for filename, expected in suite["files"].items():
        assert re.fullmatch(r"[a-z0-9-]+\.(png|json|mp4)", filename), filename
        check("evidence/" + name + "/" + filename, expected)

expected = {"app.asar": win["build"]["asar"]}
check_adapters(win["build"]["adapter"])
for name, sha in win["build"]["adapter"].items():
    assert name == "ag-ui/mcp-channel.d.mts" or re.fullmatch(r"(ag-ui/)?[a-z0-9-]+\.(mjs|json|js)", name)
    expected["runtime/" + name] = sha
assert len(expected) == 35 and all(k in expected for k in (
    "runtime/ag-ui/mcp-channel.d.mts", "runtime/ag-ui/mcp-channel.mjs", "runtime/ag-ui/mcp-credentials.mjs",
    "runtime/host.mjs", "runtime/worker.mjs", "runtime/draft.mjs", "runtime/paths.mjs",
    "runtime/presets.mjs", "runtime/desktop-host.mjs", "runtime/ag-ui/index.mjs",
    "runtime/ag-ui/package.json", "runtime/ag-ui/history-worker.mjs", "runtime/ag-ui/history-text.mjs",
    "runtime/ag-ui/local-history.mjs", "runtime/ag-ui/import-session.mjs", "runtime/ag-ui/speech.mjs",
    "runtime/ag-ui/instructions.mjs",
    "runtime/ag-ui/held-input.mjs",
    "runtime/ag-ui/managed.mjs", "runtime/ag-ui/retry.mjs",
    "runtime/ask.mjs", "runtime/plugin-consent.mjs",
    "runtime/ag-ui/client.js", "runtime/ag-ui/gateway.mjs", "runtime/ag-ui/summary-profile.mjs", "runtime/ag-ui/fork-save.mjs",
    "runtime/ag-ui/links.mjs", "runtime/ag-ui/tools.mjs",
    "runtime/startup-recovery.mjs", "runtime/paused-config.mjs",
    "runtime/ag-ui/quit-inspection.mjs", "runtime/ag-ui/web-search.mjs",
    "runtime/ag-ui/workflows.mjs", "runtime/ag-ui/images.mjs", "runtime/ag-ui/picture-intent.mjs"
))

# Use the declarations resolved on their native hosts, then hash each entry
# again directly from both release formats. Never execute packaged plugins.
left = data("evidence/native-components.json")
right = data("evidence/mac/profile.json")
assert right["archiveSHA256"] == mac["build"]["archiveSHA256"]
for key in ("application", "release", "commit", "archive", "pinnedFiles", "profileRows",
            "packages", "disabledByProfile", "conditional", "disabledByHost", "hostModules", "bundles"):
    assert left[key] == right[key], key
assert left["application"] == version and left["release"] == "dsh-v0.3.0-rc.4"
assert left["commit"] == "22a53e17f6b4c38096bfa655da76c46f2f9887b3" and left["pinnedFiles"] == 52
assert left["archive"] == "98406bd300c209064af3494480edc37e9d8d8804592b663e62b1d8e710a99c1d"
assert left["hostModules"] == {k: v for k, v in package["dependencies"].items() if k.startswith("@deepseek-ai/")}
assert (left["disabledByProfile"], left["conditional"]) == (25, 10)
check_profile(left["list"])
check_profile(right["list"])
assert left["profileRows"] == len(left["list"]) == len(right["list"])
assert (left["profileRows"], left["packages"]) == (225, 221)
assert left["disabledByHost"] == sum(row["disabledByHost"] for row in left["list"]) == 17
assert any(row["id"] == "deepseek-account" and row["disabledByHost"] for row in left["list"])
for key in ("desktopVersion", "python", "node", "pnpm", "pythonPackages"):
    assert left["office"][key] == right["office"][key], key
assert left["office"]["platform"] == "win32" and right["office"]["platform"] == "darwin"
document_tests = {}
for platform, folder in (("win32", ""), ("darwin", "mac/")):
    test = data("evidence/" + folder + "office-files.json")
    assert test["platform"] == platform and test["tool"] == "load_workspace_dependencies"
    assert all(test[k] for k in ("isolated", "preparedAndReused", "formula", "pdfText", "embeddedImage", "unicodePaths"))
    assert test["total"] == 43 and test["verifiedLibraries"] == 14
    assert sorted(test["artifacts"]) == ["docx", "pdf", "pptx", "xlsx"] and min(test["artifacts"].values()) > 500
    assert test["testSHA256"] == hashlib.sha256((desktop / "tests/lab/office.py").read_bytes()).hexdigest()
    document_tests[platform] = test
runtime_dir = "runtime/primary-runtime/"
entry = "runtime/node_modules/@deepseek-ai/dsh-tool-workspace-dependencies/lib/index.js"
check("Windows/AG Desktop/resources/" + runtime_dir + "runtime.json", document_tests["win32"]["manifestSHA256"])
check("Windows/AG Desktop/resources/" + runtime_dir + "dependencies/python/python.exe", document_tests["win32"]["executableSHA256"])
assert document_tests["darwin"]["nativeEntrySHA256"] == document_tests["win32"]["nativeEntrySHA256"]
declared = {}
for a, b in zip(left["list"], right["list"]):
    assert a == b, ("Component difference", a["id"], b["id"])
    assert re.fullmatch(r"node_modules/[\w@/+.-]+", a["entry"]) and ".." not in a["entry"].split("/")
    assert declared.setdefault("runtime/" + a["entry"], a["entrySHA256"]) == a["entrySHA256"]
assert len(declared) == 224 and declared[entry] == document_tests["win32"]["nativeEntrySHA256"]
entry_files = len(declared)
features = win["build"]["features"]
check_features(features)
check_hosts(win["build"]["hostPatches"], win["build"]["projectDirectoryPatch"], features)
check_sources(win["build"]["reviewedSources"])
patches = presentation_files(left["presentation"], right["presentation"], features)
patches.update(plugin_copy(features))
assert len(declared.keys() & patches.keys()) == 14
for name, sha in patches.items():
    assert declared.setdefault(name, sha) == sha, name
win_stamp = features["engine-version"]
check_stamps(win_stamp, app["engineVersionSHA256"])
assert source_stamps() == (win_stamp, app["engineVersionSHA256"]), "Stale staging sources"
assert left["presets"] == right["presets"]
declared.update(profile_files(left["presets"], left["bundles"]))
assert len(declared) == 298

# graphics.mjs writes the same compact {ref, source} metadata on both hosts.
# The platform-specific native binaries remain subject to native verification.
native_source = "b7a210ea538c3232828bb6b110ff7ef95eccc3594aab6ff66604e96b8412d1d7"
check("Windows/AG Desktop/resources/lib/native/win32-x64/source.json", native_source)

# Compare the delivered ASAR bytes, not just Electron's header digest. The
# platform launchers, speech binaries and native helpers intentionally differ.
with zipfile.ZipFile(file(apple)) as archive:
    names = archive.namelist()
    assert len(set(names)) == len(names)
    for name in names:
        path = PurePosixPath(name)
        assert not path.is_absolute() and ".." not in path.parts and "\\" not in name
        assert path.parts[0] in ("AG Desktop.app", "__MACOSX")
    entries = [n for n in names if n.startswith("AG Desktop.app/") and not n.endswith("/")]
    assert len(entries) == app["count"] + app["links"]
    with archive.open("AG Desktop.app/Contents/Resources/runtime/engine-version") as src:
        assert digest(src) == app["engineVersionSHA256"], "macOS engine stamp"
    with archive.open("AG Desktop.app/Contents/Resources/lib/native/darwin-arm64/source.json") as src:
        assert digest(src) == native_source, "macOS native source"
    voice = check_voice(features, archive)
    check_scope(patches, voice)
    assert not expected.keys() & declared.keys()
    for name, sha in {**expected, **declared}.items():
        check("Windows/AG Desktop/resources/" + name, sha)
        with archive.open("AG Desktop.app/Contents/Resources/" + name) as src:
            assert digest(src) == sha, name
    for doc_file, key in (("runtime.json", "manifestSHA256"), ("dependencies/python/bin/python3.12", "executableSHA256")):
        with archive.open("AG Desktop.app/Contents/Resources/" + runtime_dir + doc_file) as src:
            assert digest(src) == document_tests["darwin"][key], doc_file
    assert archive.testzip() is None

print(json.dumps({
    "version": version, "entry": app["entry"], "sharedFiles": expected,
    "runtimeChecks": {
        "hostPatches": win["build"]["hostPatches"],
        "projectDirectoryPatch": win["build"]["projectDirectoryPatch"],
        "presentationSHA256": rows_hash([(r["name"], r["sourceSHA256"], r["sha256"]) for r in left["presentation"]]),
        "engineVersionSHA256": {"win32-x64": win_stamp, "darwin-arm64": app["engineVersionSHA256"]},
        "nativeSourceSHA256": native_source, "reviewedSources": win["build"]["reviewedSources"],
        "clients": len(left["presentation"]), "commonFiles": len(patches), "voiceFiles": len(voice),
        "windowsFeatures": len(features), "declaredFiles": len(declared),
    },
    "archives": {windows: setup["installerSHA256"], apple: mac["build"]["archiveSHA256"]},
    "macEntries": len(entries), "zipCRC": True,
    "documentFormatsReopened": sorted(document_tests["darwin"]["artifacts"]),
    "nativeProfile": {"source": left["release"], "definitions": left["profileRows"],
                      "moduleCount": left["packages"], "uniqueEntryFiles": entry_files,
                      "agentPresets": len(left["presets"]),
                      "manifests": len(left["bundles"]), "officePackages": len(left["office"]["pythonPackages"]),
                      "presetDisabled": left["disabledByProfile"], "conditional": left["conditional"],
                      "hostReplacedOrDisabled": left["disabledByHost"]},
}, sort_keys=True, separators=(",", ":")))
