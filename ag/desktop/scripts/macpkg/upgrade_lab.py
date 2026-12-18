"""Isolated rehearsal inputs and preservation checks, never a live installer.

Caller supplies fresh private scratch. No real account, credential, Keychain,
profile discovery, migration, app launch or rollback is performed here.
"""
import hashlib
import json
from pathlib import Path
import re
import installer as core


def recognize(edition, observed):
    spec = core.EDITIONS[edition]
    if observed.get('path') != '/Applications/' + spec.app or observed.get('bundleId') != spec.bundle:
        return dict(state='conflict', automaticUpdate=False)
    if observed.get('receiptId') not in (None, spec.receipt):
        return dict(state='conflict', automaticUpdate=False)
    # Identity recognition is not publisher trust. A legacy ZIP install may
    # have no receipt/build and must not be assigned an invented build number.
    build = observed.get('build')
    ready = (type(build) is int and 0 < build <= 9007199254740991 and
             isinstance(observed.get('installId'), str) and
             re.fullmatch('[0-9a-f]{32}', observed['installId']) is not None and
             all(observed.get(k) is True for k in ('publisherAuthenticated', 'deepStrict', 'notarized')))
    return dict(state='recognized' if ready else 'recognized-legacy-hold', automaticUpdate=bool(ready))


def inventory(root):
    root = core.directory(Path(root))
    result = {}
    for path in sorted(root.rglob('*')):
        core.need(not path.is_symlink(), 'lab-link')
        if path.is_file():
            result[path.relative_to(root).as_posix()] = hashlib.sha256(core.small(path)).hexdigest()
    return result


def prepare(parent):
    parent = core.directory(Path(parent))
    root = parent / ('ag-upgrade-lab-' + __import__('os').urandom(12).hex())
    root.mkdir(mode=0o700)
    for edition, spec in core.EDITIONS.items():
        profile = root / 'profiles' / spec.product
        profile.mkdir(parents=True, mode=0o700)
        fixtures = {
            'Local State': {'synthetic': True, 'edition': edition},
            'Preferences': {'theme': 'dark', 'locale': 'zh-CN'},
            'sessions/example.json': {'synthetic': True, 'turns': ['hello', 'retained']},
            'drafts/example.json': {'synthetic': True, 'text': 'unfinished draft'},
            'attachments/example.txt': 'synthetic attachment',
            'plugins/config.json': {'synthetic': True, 'enabled': []},
            'connectors/config.json': {'synthetic': True, 'accounts': []},
            'projects/example.txt': 'synthetic project'
        }
        for name, value in fixtures.items():
            path = profile / name
            path.parent.mkdir(parents=True, exist_ok=True)
            core.put(path, (json.dumps(value, sort_keys=True) + '\n').encode())
    before = inventory(root / 'profiles')
    plan = dict(schema=1, synthetic=True, state='prepared-not-installed', before=before,
                neverRestore=['credentials', 'revoked employee grants', 'old authorisation state'],
                rollback='Restore only verified prior application in isolated native test volume; preserve new user files',
                requiredCases=['first install', 'ZIP predecessor without receipt', 'same-version different build',
                               'version upgrade', 'wrong bundle at target', 'other edition coexistence',
                               'user cancellation', 'busy DSH session', 'failed draft flush',
                               'insufficient rollback space', 'installer failure', 'power interruption recovery',
                               'receipt/app mismatch', 'restart identity mismatch', 'employee withdrawal'])
    core.put(root / 'plan.json', core.raw(plan) + b'\n')
    return root, plan


def verify_preservation(root):
    root = core.directory(Path(root))
    plan = json.loads(core.small(root / 'plan.json'))
    core.need(plan.get('synthetic') is True and plan.get('schema') == 1, 'lab-plan')
    after = inventory(root / 'profiles')
    core.need(after == plan['before'], 'profile-changed')
    return dict(synthetic=True, preserved=len(after), nativeUpgradeAccepted=False)
