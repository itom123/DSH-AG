"""Native observations for the protected broker helper; no installation.

Invoke only with a protected immutable app/PKG lease. JSON output is not a
trust boundary by itself. The broker authenticates helper IPC and lease scope.
"""
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import xml.etree.ElementTree as XML
import installer as core


def command(exe, *args):
    result = subprocess.run((exe,) + args, stdin=subprocess.DEVNULL, capture_output=True, check=True)
    core.need(len(result.stdout) + len(result.stderr) <= 2 * core.MI, 'tool-output')
    return (result.stdout + result.stderr).decode('utf-8', errors='strict')


def trust_app(app, team):
    # Verify against independently compiled AG policy, never the app's own Team.
    core.need(re.fullmatch('[A-Z0-9]{10}', team), 'publisher-policy')
    # Exact common-name suffix varies by legal publisher name. codesign -R pins
    # team+Apple chain; the independently parsed authority pins certificate role.
    command('/usr/bin/codesign', '--verify', '--deep', '--strict',
            '-R=anchor apple generic and certificate leaf[subject.OU] = "' + team + '"', str(app))
    details = command('/usr/bin/codesign', '--display', '--verbose=4', str(app))
    core.need(re.search(r'^TeamIdentifier=' + team + r'$', details, re.M) and
              re.search(r'^Authority=Developer ID Application: .+ \(' + team + r'\)$', details, re.M),
              'application-authority')
    core.need(re.search(r'^CodeDirectory .*flags=.*\bruntime\b', details, re.M), 'hardened-runtime')
    command('/usr/bin/xcrun', 'stapler', 'validate', str(app))
    assessment = command('/usr/sbin/spctl', '--assess', '--type', 'execute', '--verbose=4', str(app))
    core.need(re.search(r'^source=Notarized Developer ID$', assessment, re.M), 'notarization')
    return dict(teamId=team, signer='Developer ID Application', signatureValid=True,
                notarized=True, systemAccepted=True, deepStrict=True, hardenedRuntime=True)


def release(raw, edition, version):
    data = json.loads(raw)
    core.need(set(data) == {'schema', 'product', 'edition', 'channel', 'target', 'version', 'build', 'install_id'},
              'release-fields')
    core.need(data['schema'] == 1 and data['product'] == 'ag-desktop' and data['edition'] == edition and
              data['channel'] == 'stable' and data['target'] == 'darwin-arm64' and data['version'] == version and
              type(data['build']) is int and 0 < data['build'] <= 9007199254740991 and
              type(data['install_id']) is str and re.fullmatch('[a-f0-9]{32}', data['install_id']), 'release-identity')
    return data


def app(path, edition, team, tick):
    path = core.directory(Path(path))
    spec = core.EDITIONS[edition]
    core.need(path.name == spec.app, 'app-name')
    signing = trust_app(path, team)
    contents = path / 'Contents'
    info = plistlib.loads(core.small(contents / 'Info.plist'))
    version = info.get('CFBundleShortVersionString')
    core.identity(edition, version)
    core.need(info.get('CFBundleIdentifier') == spec.bundle and info.get('CFBundleExecutable') == spec.product and
              info.get('CFBundleVersion') == version and info.get('LSMinimumSystemVersion') == '15.0', 'app-identity')
    command('/usr/bin/lipo', str(contents / 'MacOS' / spec.product), '-verify_arch', 'arm64')
    # Must be written BEFORE AG app signing. Legacy Mac204 lacks it and is held.
    metadata = release(core.small(contents / 'Resources' / 'ag-release.json'), edition, version)
    measured = core.measure(path, tick)
    trust_app(path, team)
    return dict(path='/Applications/' + spec.app, canonical=True, bundleId=spec.bundle,
                entry=spec.entry, version=version, build=metadata['build'], installId=metadata['install_id'],
                channel='stable', arch='arm64', minOS='15.0', treeSha256=measured['tree'], **signing)


def layout(dist, info, edition, version):
    spec = core.identity(edition, version)
    # Reuse all historical identity, overwrite, relocation and version gates.
    pins = dict(edition=edition, version=version, archiveSHA='ab' * 32, reportSHA='cd' * 32,
                asarSHA='ef' * 32, commit='ab' * 20, tree='cd' * 20)
    core.check_xml(dist, info, pins)
    root, component = XML.fromstring(dist), XML.fromstring(info)
    core.need(all('script' not in key.lower() or (item.tag == 'options' and key == 'require-scripts' and value == 'false')
                  for item in root.iter() for key, value in item.attrib.items()),
              'distribution-script')
    for tag in ('options', 'domains', 'volume-check', 'product', 'choices-outline', 'choice'):
        core.need(len(root.findall(tag)) == 1, 'distribution-duplicate')
    allowed = {'title', 'options', 'domains', 'volume-check', 'product', 'choices-outline', 'choice',
               'pkg-ref', 'welcome', 'background', 'background-darkAqua'}
    core.need(all(item.tag in allowed for item in root) and
              root.find('options').attrib == dict(customize='never', **{'require-scripts': 'false'},
                                                hostArchitectures='arm64') and
              root.find('product').attrib == dict(id=spec.bundle, version=version), 'distribution-options')
    refs = root.findall('./pkg-ref')
    core.need([e.text for e in refs if e.text and e.text.strip()] == ['#app.pkg'] and
              all(e.get('version', version) == version for e in refs), 'single-component')
    core.need(component.get('auth') == 'root' and component.find('payload') is not None and
              not component.findall('.//atomic-update-bundle/bundle'), 'authorization')
    return dict(productId=spec.bundle, receiptId=spec.receipt, version=version, arch='arm64', minOS='15.0',
                location='/Applications', mustClose=spec.bundle, systemOnly=True, requiresAuthorization=True,
                componentCount=1, scriptFree=True, onlyTargetBundle=True, relocatable=False,
                strictIdentifier=True, versionChecked=True, overwrite='upgrade')


def package(path, expanded, edition, team, tick):
    path, expanded = Path(path), Path(expanded)
    core.need(not expanded.exists() and expanded.parent.resolve(strict=True) == expanded.parent, 'expansion')
    core.need(re.fullmatch('[A-Z0-9]{10}', team), 'publisher-policy')
    before = core.filehash(path, tick)
    length = path.stat().st_size
    details = command('/usr/sbin/pkgutil', '--check-signature', str(path))
    core.need(re.search(r'Developer ID Installer: [^\n]+ \(' + team + r'\)', details), 'installer-authority')
    command('/usr/bin/xcrun', 'stapler', 'validate', str(path))
    assessment = command('/usr/sbin/spctl', '--assess', '--type', 'install', '--verbose=4', str(path))
    core.need(re.search(r'^source=Notarized Developer ID$', assessment, re.M), 'installer-notarization')
    command('/usr/sbin/pkgutil', '--expand-full', str(path), str(expanded))
    core.need(set(os.listdir(expanded)) in ({'Distribution', 'app.pkg'},
                                          {'Distribution', 'app.pkg', 'Resources'}), 'package-members')
    item = core.directory(expanded / 'app.pkg')
    core.need(set(os.listdir(item)) == {'Bom', 'PackageInfo', 'Payload'}, 'component-members')
    payload = core.directory(item / 'Payload')
    core.need(os.listdir(payload) == [core.EDITIONS[edition].app], 'single-root')
    observed = app(payload / core.EDITIONS[edition].app, edition, team, tick)
    pkg = layout(core.small(expanded / 'Distribution'), core.small(item / 'PackageInfo'),
                 edition, observed['version'])
    core.need(core.filehash(path, tick) == before and path.stat().st_size == length, 'artifact-changed')
    # sameArtifact is deliberately supplied ONLY by the protected native lease
    # adapter after it checks the held fd/object again. Never assert it here.
    pkg.update(sha256=before, bytes=length, teamId=team, signer='Developer ID Installer',
               signatureValid=True, notarized=True, systemAccepted=True)
    return dict(pkg=pkg, app=observed)
