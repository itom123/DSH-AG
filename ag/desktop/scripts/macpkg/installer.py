"""Post-seal macOS package assembly for the existing build owner. Python 3.9+.
No process creation, installation, cleanup, signing, or remote operations.
The owner supplies checked native tool execution and independent input hashes.
"""
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import stat
import sys
import xml.etree.ElementTree as XML


@dataclass(frozen=True)
class Edition:
    product: str
    bundle: str
    entry: str
    report: str

    @property
    def app(self):
        return self.product + '.app'

    @property
    def receipt(self):
        return self.bundle + '.pkg'

    def stem(self, version):
        return self.product.replace(' ', '-') + '-' + version + '-mac-arm64'


EDITIONS = {
    'personal': Edition('AG Desktop', 'org.getag.desktop', 'ag-desktop', 'mac-package.json'),
    'managed': Edition('AG Desktop Managed', 'org.getag.desktop.managed', 'ag-desktop-managed',
                       'mac-managed-package.json')
}
MI = 1 << 20


def need(value, code):
    if not value:
        raise ValueError(code)


def identity(edition, version):
    need(edition in EDITIONS, 'edition')
    need(type(version) is str and re.fullmatch(r'(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}', version, re.ASCII), 'version')
    return EDITIONS[edition]


def raw(data):
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def is_digest(value):
    return type(value) is str and re.fullmatch('[a-f0-9]{64}', value) and len(set(value)) > 1


def from_seal(edition, custody, digest):
    """digest must be independently retained by the owner, never read from the candidate."""
    need(is_digest(digest) and sha(custody)==digest, 'custody-pin')
    r = json.loads(custody)
    need(r['edition']==edition and all(r.get(k) is True for k in ('complete','crcOK','localReopen')), 'custody')
    spec = EDITIONS[edition]
    match = re.fullmatch(re.escape(spec.product.replace(' ','-')) + r'-(\d+\.\d+\.\d+)-mac-arm64\.zip',r['archive'])
    need(match, 'archive-name')
    pins = dict(edition=edition,version=match[1],commit=r['commit'],tree=r['tree'],
                archiveSHA=r['verified']['zip'],reportSHA=r['verified']['record'],asarSHA=r['verified']['asar'])
    pins_ok(pins)
    return pins


def component(edition, version):
    spec = identity(edition, version)
    # Exactly one outer bundle. No helper is separately relocatable or installable.
    return plistlib.dumps([dict(
        RootRelativeBundlePath=spec.app, BundleIsRelocatable=False,
        BundleIsVersionChecked=True, BundleHasStrictIdentifier=True,
        BundleOverwriteAction='upgrade'
    )])


def distribution(edition, version):
    spec = identity(edition, version)
    root = XML.Element('installer-gui-script', {'minSpecVersion': '2'})
    elt = XML.SubElement
    elt(root, 'title').text = spec.product
    elt(root, 'options', {'customize':'never', 'require-scripts':'false', 'hostArchitectures':'arm64'})
    elt(root, 'domains', enable_anywhere='false', enable_currentUserHome='false', enable_localSystem='true')
    elt(elt(elt(root, 'volume-check'), 'allowed-os-versions'), 'os-version', min='15.0')
    elt(root, 'product', id=spec.bundle, version=version)
    elt(elt(root, 'choices-outline'), 'line', choice='app')
    elt(elt(root, 'choice', id='app', visible='false', start_selected='true'), 'pkg-ref', id=spec.receipt)
    elt(root, 'pkg-ref', id=spec.receipt, version=version, onConclusion='none').text = 'app.pkg'
    elt(elt(elt(root, 'pkg-ref', id=spec.receipt), 'must-close'), 'app', id=spec.bundle)
    return XML.tostring(root, encoding='utf-8', xml_declaration=True)


def pins_ok(pins):
    need(set(pins) == {'edition','version','archiveSHA','reportSHA','asarSHA','commit','tree'}, 'binding-fields')
    spec = identity(pins['edition'], pins['version'])
    need(all(is_digest(pins[k]) for k in ('archiveSHA','reportSHA','asarSHA')), 'binding-sha')
    need(all(re.fullmatch('[a-f0-9]{40}', pins[k]) and len(set(pins[k])) > 1 for k in ('commit','tree')), 'source')
    return spec


def checked_report(pins, data):
    spec = pins_ok(pins)
    need(sha(data) == pins['reportSHA'], 'report-pin')
    report = json.loads(data)
    expected = dict(id=spec.bundle, entry=spec.entry, version=pins['version'], arch='arm64',
                    minimum='15.0', archive=spec.stem(pins['version'])+'.zip')
    need(all(report.get(k)==v for k,v in expected.items()), 'report-edition')
    need(all(report.get(k) is True for k in ('strict','fuses','reopened')), 'report-verification')
    need(all(is_digest(report.get(k)) for k in ('tree','executable','asarHash','main')), 'report-hashes')
    need(all(type(report.get(k)) is int and report[k]>0 for k in ('count','bytes','links')), 'report-inventory')
    need(report.get('signature') and type(report.get('notarized')) is bool, 'report-signing')
    return report


def directory(path):
    need(path.is_absolute() and path.resolve(strict=True) == path and stat.S_ISDIR(path.lstat().st_mode), 'directory')
    return path


def regular(path, cap):
    s = path.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_size<=cap, 'file')
    return s


def small(path, limit=MI):
    regular(path, limit)
    with path.open('rb') as f:
        b = f.read(limit+1)
    need(len(b)<=limit, 'size')
    return b


def put(path, data):
    with path.open('xb') as f:
        f.write(data)
    need(small(path)==data, 'written')


def filehash(path, tick):
    s = regular(path, 3*1024*MI)
    h = hashlib.sha256()
    with path.open('rb') as f:
        for n in range(3073):
            b = f.read(MI)
            if not b:
                break
            if n and n%16==0:
                tick()
            h.update(b)
        need(f.tell()==s.st_size and os.path.samestat(os.fstat(f.fileno()), s), 'changed')
    return h.hexdigest()


def measure(app, tick):
    # Same relative names, UTF-16 sort order, symlink targets and executable bits as verify-mac.mjs.
    directory(app)
    h = hashlib.sha256()
    files = links = size = 0
    def visit(path, depth):
        nonlocal files, links, size
        need(depth<=96, 'depth')
        for name in sorted(os.listdir(path), key=lambda n:n.encode('utf-16-be')):
            child = path/name
            label = child.relative_to(app).as_posix()
            info = child.lstat()
            if stat.S_ISDIR(info.st_mode):
                visit(child, depth+1)
                continue
            if stat.S_ISLNK(info.st_mode):
                target = os.readlink(child)
                need(not os.path.isabs(target) and app in child.resolve(strict=True).parents, 'link')
                links += 1
                row = [label,target]
            else:
                need(stat.S_ISREG(info.st_mode) and info.st_size<=512*MI and not info.st_mode&0o6000,'member')
                files += 1
                size += info.st_size
                row=[label,info.st_size,info.st_mode&0o111,filehash(child,tick)]
            need(files+links<=140000 and size<=3072*MI, 'inventory-budget')
            if (files+links)%128==0:
                tick()
            h.update(raw(row))
    visit(app,0)
    return dict(tree=h.hexdigest(),count=files,links=links,bytes=size)


def check_app(root, pins, report, tick):
    spec = pins_ok(pins)
    need(os.listdir(directory(root))==[spec.app], 'single-root')
    app = directory(root/spec.app)
    observed = measure(app,tick)
    need(all(report[k]==v for k,v in observed.items()), 'app-tree')
    contents = directory(app/'Contents')
    meta = plistlib.loads(small(contents/'Info.plist'))
    need(meta.get('CFBundleIdentifier')==spec.bundle and meta.get('CFBundleExecutable')==spec.product and
         meta.get('CFBundleVersion')==meta.get('CFBundleShortVersionString')==pins['version'] and
         meta.get('LSMinimumSystemVersion')=='15.0', 'bundle')
    need(meta.get('ElectronAsarIntegrity')=={'Resources/app.asar':{'algorithm':'SHA256','hash':report['asarHash']}}, 'integrity')
    need(filehash(contents/'Resources/app.asar',tick)==pins['asarSHA'] and
         filehash(contents/'MacOS'/spec.product,tick)==report['executable'], 'app-binaries')
    return app


def check_xml(dist, info, pins):
    spec = pins_ok(pins)
    root = XML.fromstring(dist)
    pkg = XML.fromstring(info)
    need(root.tag=='installer-gui-script' and not root.findall('.//script') and not root.findall('.//relocate/bundle'), 'distribution')
    need(root.find('options').get('hostArchitectures')=='arm64' and
         root.find('volume-check/allowed-os-versions/os-version').get('min')=='15.0', 'platform')
    need(root.find('domains').attrib==dict(enable_anywhere='false',enable_currentUserHome='false',enable_localSystem='true'), 'domain')
    refs=root.findall('.//pkg-ref')
    need(refs and all(x.get('id')==spec.receipt for x in refs), 'receipt')
    need([x.get('id') for x in root.findall('.//must-close/app')]==[spec.bundle], 'must-close')
    need(pkg.get('relocatable','false')=='false', 'relocation')
    need(pkg.tag=='pkg-info' and pkg.get('identifier')==spec.receipt and pkg.get('version')==pins['version']
         and pkg.get('install-location')=='/Applications', 'target')
    need(not pkg.findall('.//scripts') and not pkg.findall('.//relocate/bundle') and
         not pkg.findall('.//update-bundle/bundle'), 'script-or-relocation')
    bundles=pkg.findall('./bundle')
    need(len(bundles)==1 and bundles[0].get('id')==spec.bundle and
         bundles[0].get('path','').removeprefix('./')==spec.app and
         bundles[0].get('CFBundleVersion')==pins['version'], 'outer-bundle')
    for name in ('bundle-version','upgrade-bundle','strict-identifier'):
        need([x.get('id') for x in pkg.findall('./'+name+'/bundle')]==[spec.bundle], name)


def steps(job, media, pins):
    spec = pins_ok(pins)
    name = spec.stem(pins['version'])
    payload=job/'payload'
    pkg=job/(name+'.pkg')
    opened=job/'expanded'
    signcheck=lambda app:('/usr/bin/codesign','--verify','--deep','--strict',str(app))
    return [
        ('/usr/bin/ditto','-x','-k',str(media/(name+'.zip')),str(payload)),
        signcheck(payload/spec.app),
        ('/usr/bin/pkgbuild','--root',str(payload),'--component-plist',str(job/'component.plist'),
         '--install-location','/Applications','--identifier',spec.receipt,'--version',pins['version'],
         '--ownership','recommended',str(job/'app.pkg')),
        ('/usr/bin/productbuild','--distribution',str(job/'Distribution.xml'),'--package-path',str(job),str(pkg)),
        ('/usr/sbin/pkgutil','--expand-full',str(pkg),str(opened)),
        signcheck(opened/'app.pkg'/'Payload'/spec.app)
    ]


def build(parent, media, edition, custody, digest, run, tick):
    """Only for the authorized native owner. run(tuple_of_argv, private_cwd) must attest successful exit."""
    need(sys.platform=='darwin' and platform.machine()=='arm64' and os.geteuid()!=0, 'native-only')
    pins=from_seal(edition,custody,digest)
    parent,media=directory(Path(parent)),directory(Path(media))
    need(parent!=media and parent not in media.parents and media not in parent.parents,'separate')
    need(parent.stat().st_uid==os.geteuid() and stat.S_IMODE(parent.stat().st_mode)==0o700, 'private')
    spec=pins_ok(pins)
    job=parent/('reinstall-'+pins['edition']+'-'+os.urandom(12).hex())
    job.mkdir(mode=0o700)
    report=checked_report(pins,small(media/spec.report))
    archive=media/report['archive']
    tick()
    need(filehash(archive,tick)==pins['archiveSHA'], 'archive-pin')
    put(job/'component.plist',component(pins['edition'],pins['version']))
    put(job/'Distribution.xml',distribution(pins['edition'],pins['version']))
    argv=steps(job,media,pins)
    def use(n):
        tick()
        need(run(argv[n],job) is True,'native-step-'+str(n))
        tick()
    use(0)
    check_app(job/'payload',pins,report,tick)
    use(1)
    use(2)
    use(3)
    target=job/(spec.stem(pins['version'])+'.pkg')
    fingerprint=filehash(target,tick)
    use(4)
    opened=directory(job/'expanded')
    need(set(os.listdir(opened))=={'Distribution','app.pkg'}, 'package-members')
    item=directory(opened/'app.pkg')
    need(set(os.listdir(item))=={'Bom','PackageInfo','Payload'}, 'component-members')
    check_xml(small(opened/'Distribution'),small(item/'PackageInfo'),pins)
    check_app(item/'Payload',pins,report,tick)
    use(5)
    need(filehash(target,tick)==fingerprint and filehash(archive,tick)==pins['archiveSHA'], 'source-drift')
    receipt=dict(input=pins,custodySHA=digest,packageSHA=fingerprint,package=target.name,receiptID=spec.receipt,
                 application='/Applications/'+spec.app,tree=report['tree'],appSignature=report['signature'],
                 packageSigned=False,installationTested=False,release=False,scope='private-package-only')
    put(job/'result.json',raw(receipt)+b'\n')
    return job,receipt
