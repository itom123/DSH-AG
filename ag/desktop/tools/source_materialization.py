"""Read-only canonical/checkout comparison. Never grants build or runtime admission.

Contract and inventory hashes must be pinned outside the inspected checkout.
No Git filters, source imports, normalization, repair, or package scripts run.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import stat


def digest(data):
    return hashlib.sha256(data).hexdigest()


def pinned_json(path, expected):
    data = Path(path).read_bytes()
    if digest(data) != expected:
        raise ValueError('External input hash mismatch: ' + str(path))
    return json.loads(data)


def relative(name):
    path = PurePosixPath(name)
    if not name or path.is_absolute() or str(path) != name or any(p in ('.', '..') or ':' in p or '\\' in p for p in path.parts):
        raise ValueError('Noncanonical inventory path: ' + name)
    return path.parts


def reparse(info):
    return bool(getattr(info, 'st_file_attributes', 0) & 0x400)


def stamp(info):
    # Reading can update atime; it is deliberately excluded. Identity and writes are not.
    return (info.st_dev, info.st_ino, info.st_mode, info.st_nlink,
            info.st_size, info.st_mtime_ns, info.st_ctime_ns,
            getattr(info, 'st_file_attributes', 0), getattr(info, 'st_reparse_tag', 0))


def physical(root, name):
    path = root
    for part in relative(name)[:-1]:
        path = path / part
        info = path.lstat()
        if not stat.S_ISDIR(info.st_mode) or reparse(info):
            raise ValueError('Linked or non-directory parent: ' + name)
    return path / relative(name)[-1]


def ordinary_bytes(path):
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or reparse(before) or before.st_nlink != 1:
        raise ValueError('Require ordinary single-link file: ' + str(path))
    with path.open('rb') as stream:
        opened = os.fstat(stream.fileno())
        if stamp(before) != stamp(opened):
            raise ValueError('File changed before open: ' + str(path))
        data = stream.read()
        after_open = os.fstat(stream.fileno())
    if stamp(before) != stamp(after_open) or stamp(before) != stamp(path.lstat()):
        raise ValueError('File changed while reading: ' + str(path))
    return data, before


def validate_contract(contract, inventory):
    if contract['sourceCommit'] != inventory['sourceId'] or inventory['kind'] != 'source':
        raise ValueError('Wrong canonical source identity')
    entries = inventory['files']
    links = {p for p, row in entries.items() if row['mode'] == '120000'}
    commands = {p for p in entries if p.endswith('.cmd')}
    if set(contract['links']) != links or set(contract['commands']) != commands:
        raise ValueError('Special path set changed; regenerate and review contract')
    if set(contract['attributes']) != {p for p in entries if PurePosixPath(p).name == '.gitattributes'}:
        raise ValueError('Attribute scope changed; review required')
    for group in ('links', 'commands'):
        for name, record in contract[group].items():
            data = base64.b64decode(record['canonicalBase64'], validate=True)
            if digest(data) != entries[name]['sha256'] or len(data) != entries[name]['size']:
                raise ValueError('Contract differs from canonical inventory: ' + name)
            if group == 'commands' and b'\r' in data:
                raise ValueError('Pinned canonical command must contain LF only')
    return entries


def inspect_path(root, name, row, contract, mode):
    path = physical(root, name)
    info = path.lstat()
    if row['mode'] == '120000':
        canonical = base64.b64decode(contract['links'][name]['canonicalBase64'], validate=True)
        if stat.S_ISLNK(info.st_mode):
            target = os.readlink(path).encode('utf8')
            if stamp(info) != stamp(path.lstat()):
                raise ValueError('Link changed while reading: ' + name)
            # Do not open/follow the target or accept junctions as links.
            valid = target == canonical
            return {'path': name, 'valid': valid, 'state': 'symlink-exact' if valid else 'symlink-target-mismatch'}
        data, _ = ordinary_bytes(path)
        return {'path': name, 'valid': False, 'state': 'placeholder-BLOCKED' if data == canonical else 'link-corruption', 'sha256': digest(data)}
    data, info = ordinary_bytes(path)
    expected_hash, expected_size = row['sha256'], row['size']
    state = 'canonical-exact'
    if name in contract['commands'] and mode == 'checkout':
        canonical = base64.b64decode(contract['commands'][name]['canonicalBase64'], validate=True)
        # Exact forward conversion for these pinned paths only. No reverse normalization.
        expected = canonical.replace(b'\n', b'\r\n')
        expected_hash, expected_size = digest(expected), len(expected)
        state = 'declared-crlf-exact'
    valid = len(data) == expected_size and digest(data) == expected_hash
    if not valid:
        state = 'materialization-mismatch'
    if os.name != 'nt' and bool(info.st_mode & 0o111) != (row['mode'] == '100755'):
        valid, state = False, 'executable-mode-mismatch'
    return {'path': name, 'valid': valid, 'state': state,
            'canonicalSha256': row['sha256'], 'expectedSha256': expected_hash, 'actualSha256': digest(data)}


def inspect(root, inventory, contract, mode, scope):
    root = Path(root).absolute()
    # Do not resolve a link into a different tree and then call it the requested root.
    for parent in (root, *root.parents):
        info = parent.lstat()
        if not stat.S_ISDIR(info.st_mode) or reparse(info):
            raise ValueError('Root ancestry must be ordinary directories')
    entries = validate_contract(contract, inventory)
    names = set(entries) if scope == 'tracked' else set(contract['links']) | set(contract['commands']) | set(contract['attributes'])
    rows = []
    for name in sorted(names):
        try:
            rows.append(inspect_path(root, name, entries[name], contract, mode))
        except (OSError, ValueError) as error:
            rows.append({'path': name, 'valid': False, 'state': 'read-refused', 'reason': str(error)})
    passed = all(row['valid'] for row in rows)
    return {'sourceCommit': contract['sourceCommit'], 'mode': mode, 'scope': scope,
            'checked': len(rows), 'comparisonPass': passed, 'buildReady': False,
            'limits': 'Tracked paths only; extra paths, Git history/index, AG pin, runtime/artifacts and admission require independent gates. Quiescent snapshot required; not race-proof against a concurrent hostile writer.',
            'paths': rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', required=True)
    parser.add_argument('--inventory', required=True)
    parser.add_argument('--contract', required=True)
    parser.add_argument('--contract-sha256', required=True)
    parser.add_argument('--mode', choices=('canonical', 'checkout'), required=True)
    parser.add_argument('--scope', choices=('special', 'tracked'), default='special')
    args = parser.parse_args()
    try:
        contract = pinned_json(args.contract, args.contract_sha256)
        inventory = pinned_json(args.inventory, contract['inventorySha256'])
        result = inspect(args.root, inventory, contract, args.mode, args.scope)
        print(json.dumps(result, indent=2))
        return 0 if result['comparisonPass'] else 1
    except (ValueError, KeyError, OSError) as error:
        print(json.dumps({'comparisonPass': False, 'buildReady': False, 'error': str(error)}))
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
