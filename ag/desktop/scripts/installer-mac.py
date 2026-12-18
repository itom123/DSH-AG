"""Headless, local-only PKG assembly. Run AFTER the approved native ZIP seal.

Reuses the actual macpkgpread113/macpkgm111 assembler without changing it.
No installation, signing, Keychain, network, cleanup or app launch.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import time
import xml.etree.ElementTree as XML

sys.path.insert(0, str(Path(__file__).resolve().parent / 'macpkg'))
import installer as core


def presentation(edition, version):
    spec = core.identity(edition, version)
    # Native Installer owns progress, cancellation, authorisation and focus.
    # No scripts, remote content, custom permission prompts or fake progress.
    return ('''<!doctype html><html lang="en"><meta charset="utf-8">
<style>body{background:#000;color:#fff;font:15px -apple-system,sans-serif;
padding:36px;line-height:1.55}h1{font:64px Menlo,monospace;letter-spacing:-5px}
small{color:#aaa}</style><h1>AG_&gt;</h1><p>''' + spec.product + '''</p>
<p>Install or upgrade AG_&gt; in Applications. Quit this edition before continuing.</p>
<p>安装或覆盖升级 AG_&gt;。请先退出本版本。</p>
<p>Your sessions, projects and preferences remain in their existing data location.
Existing account and organisation permissions still apply.</p>
<p>会话、项目与偏好设置保留在现有数据位置。原有账户与组织权限继续适用。</p>
<small>Powered by DSH · ''' + version + '''</small></html>''').encode('utf-8')


def build(parent, media, edition, custody, digest, run, tick):
    core.need(sys.platform == 'darwin' and platform.machine() == 'arm64' and os.geteuid() != 0,
              'native-only')
    pins = core.from_seal(edition, custody, digest)
    parent, media = core.directory(Path(parent)), core.directory(Path(media))
    core.need(parent != media and parent not in media.parents and media not in parent.parents, 'separate')
    core.need(parent.stat().st_uid == os.geteuid() and parent.stat().st_mode & 0o777 == 0o700, 'private')
    spec = core.pins_ok(pins)
    report = core.checked_report(pins, core.small(media / spec.report))
    archive = media / report['archive']
    core.need(core.filehash(archive, tick) == pins['archiveSHA'], 'archive-pin')
    job = parent / ('reinstall-' + edition + '-' + os.urandom(12).hex())
    job.mkdir(mode=0o700)
    resources = job / 'resources'
    resources.mkdir(mode=0o700)
    welcome = presentation(edition, pins['version'])
    core.put(resources / 'welcome.html', welcome)
    core.put(job / 'component.plist', core.component(edition, pins['version']))
    dist = XML.fromstring(core.distribution(edition, pins['version']))
    XML.SubElement(dist, 'welcome', file='welcome.html', **{'mime-type': 'text/html'})
    core.put(job / 'Distribution.xml', XML.tostring(dist, encoding='utf-8', xml_declaration=True))
    commands = core.steps(job, media, pins)
    commands[3] = commands[3][:-1] + ('--resources', str(resources), commands[3][-1])

    def use(index):
        tick()
        core.need(run(commands[index], job) is True, 'native-step-' + str(index))
        tick()

    use(0)
    core.check_app(job / 'payload', pins, report, tick)
    use(1)
    use(2)
    use(3)
    target = job / (spec.stem(pins['version']) + '.pkg')
    fingerprint = core.filehash(target, tick)
    use(4)
    expanded = core.directory(job / 'expanded')
    core.need(set(os.listdir(expanded)) == {'Distribution', 'app.pkg', 'Resources'}, 'package-members')
    component = core.directory(expanded / 'app.pkg')
    core.need(set(os.listdir(component)) == {'Bom', 'PackageInfo', 'Payload'}, 'component-members')
    core.check_xml(core.small(expanded / 'Distribution'), core.small(component / 'PackageInfo'), pins)
    observed = XML.fromstring(core.small(expanded / 'Distribution'))
    core.need([e.attrib for e in observed.findall('welcome')] ==
              [{'file': 'welcome.html', 'mime-type': 'text/html'}], 'presentation')
    # Actual productbuild resource layout is a native acceptance gate; refuse
    # alternate layouts instead of silently skipping the resource check.
    core.need(os.listdir(expanded / 'Resources') == ['welcome.html'] and
              core.small(expanded / 'Resources' / 'welcome.html') == welcome, 'resources')
    core.check_app(component / 'Payload', pins, report, tick)
    use(5)
    core.need(core.filehash(target, tick) == fingerprint and
              core.filehash(archive, tick) == pins['archiveSHA'], 'source-drift')
    receipt = dict(input=pins, custodySHA=digest, packageSHA=fingerprint, package=target.name,
                   receiptID=spec.receipt, application='/Applications/' + spec.app,
                   tree=report['tree'], appSignature=report['signature'], packageSigned=False,
                   installationTested=False, release=False, scope='private-package-only',
                   presentation='STRIKE-static-native-installer', automaticUpdateEligible=False)
    core.put(job / 'result.json', core.raw(receipt) + b'\n')
    return job, receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--edition', choices=core.EDITIONS, required=True)
    parser.add_argument('--parent', type=Path, required=True)
    parser.add_argument('--media', type=Path, required=True)
    parser.add_argument('--custody', type=Path, required=True)
    parser.add_argument('--custody-sha256', required=True,
                        help='Independently retained raw-byte seal digest, never candidate-selected')
    args = parser.parse_args()
    os.umask(0o077)
    deadline = time.monotonic() + 1800

    def tick():
        core.need(time.monotonic() < deadline, 'deadline')
        core.need(not (args.parent / 'STOP').exists(), 'stop')
        core.need(shutil.disk_usage(args.parent).free >= 7 * 1024 ** 3, 'space-floor')

    def run(argv, cwd):
        # Call only inside the existing exclusive native supervisor. This
        # wrapper deliberately does not pretend to implement its health gate.
        result = subprocess.run(argv, cwd=cwd, stdin=subprocess.DEVNULL, check=True)
        return result.returncode == 0

    job, receipt = build(args.parent, args.media, args.edition, core.small(args.custody),
                         args.custody_sha256, run, tick)
    print(json.dumps(dict(job=str(job), **receipt), sort_keys=True))


if __name__ == '__main__':
    main()
