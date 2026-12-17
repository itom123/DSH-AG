"""Read-only upstream review and AG source-integrity gates. No install or JS execution."""
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path
from source_workspace import source_workspace

ROOT = Path(__file__).resolve().parents[3]
AG = 'ag/desktop/'
EXPECTED = {
    'origin': 'https://github.com/itom123/DSH-AG.git',
    'upstream': 'https://github.com/deepseek-ai/deepseek-harness.git',
}


def git(*args):
    """Read Git data, with a bounded process lifetime and no shell."""
    return subprocess.check_output(['git', '-C', str(ROOT), *args], timeout=60)


def tree(ref):
    """Return regular blob and symlink metadata without following filesystem links."""
    result = {}
    for row in git('ls-tree', '-r', '-z', ref).split(b'\0'):
        if row:
            meta, path = row.split(b'\t', 1)
            mode, kind, oid = meta.decode().split()
            result[path.decode()] = (mode, kind, oid)
    return result


def blob(ref, path):
    return git('show', ref + ':' + path)


def read_json(ref, path):
    return json.loads(blob(ref, path))


def package_catalog(ref, paths):
    """Read candidate manifests with one Git process, without workspace execution."""
    result = {}
    process = subprocess.Popen(['git', '-C', str(ROOT), 'cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        for path in paths:
            if not path.endswith('/package.json') or not path.startswith(('packages/', 'vendor/', 'apps/', 'native/system/')) or '/tests/' in path or '/fixtures/' in path:
                continue
            process.stdin.write((ref + ':' + path + '\n').encode())
            process.stdin.flush()
            size = int(process.stdout.readline().split()[2])
            value = json.loads(process.stdout.read(size))
            if process.stdout.read(1) != b'\n':
                raise ValueError('Truncated manifest')
            if 'name' in value:
                if value['name'] in result:
                    raise ValueError('Duplicate source package: ' + value['name'])
                result[value['name']] = (path, value)
    finally:
        process.stdin.close()
        process.stdout.close()
        process.wait(timeout=10)
    return result


def check_ref(ref):
    if not re.fullmatch('[0-9a-f]{40}', ref):
        raise ValueError('Require a full immutable commit SHA')
    if git('rev-parse', ref + '^{commit}').decode().strip() != ref:
        raise ValueError('Not a commit')


def check_remotes():
    for name, expected in EXPECTED.items():
        if git('remote', 'get-url', name).decode().strip().removesuffix('.git') != expected.removesuffix('.git'):
            raise ValueError('Unexpected remote: ' + name)


def verify(base):
    """Reject upstream edits in history, index, worktree, and untracked paths."""
    check_ref(base)
    check_remotes()
    git('merge-base', '--is-ancestor', base, 'HEAD')
    original = tree(base)
    if any(path.startswith(AG) for path in original):
        raise ValueError('AG prefix already present in base; review ownership')
    for commit in git('rev-list', base + '..HEAD').decode().splitlines():
        parents = git('show', '-s', '--format=%P', commit).decode().split()
        if len(parents) != 1:
            raise ValueError('AG history must be linear; review sync base separately')
        records = git('diff-tree', '--no-commit-id', '--name-status', '-r', '--no-renames', commit).decode().splitlines()
        for record in records:
            status, path = record.split('\t', 1)
            if not path.startswith(AG):
                raise ValueError('History touches upstream: ' + path)
    current = tree('HEAD')
    if {p: v for p, v in current.items() if not p.startswith(AG)} != original:
        raise ValueError('Upstream Git tree differs from selected base')
    for record in git('status', '--porcelain=v1', '-z', '--untracked-files=all').split(b'\0'):
        if record and not record[3:].decode().startswith(AG):
            raise ValueError('Non-AG worktree/index path: ' + record[3:].decode())
    for path, (mode, kind, oid) in current.items():
        if path.startswith(AG) and mode not in ('100644', '100755'):
            raise ValueError('AG symlink or submodule: ' + path)
    directory = ROOT / AG
    for path in directory.rglob('*'):
        if path.is_symlink() or path.is_junction():
            raise ValueError('AG link escapes review: ' + str(path))
    if (directory / 'node_modules').exists():
        raise ValueError('Run source-only gate in a clean source checkout')
    return {'base': base, 'head': git('rev-parse', 'HEAD').decode().strip(), 'upstreamTrackedPaths': len(original), 'upstreamUnchanged': True, 'scope': 'Git source only; not runtime parity or release approval'}


def source_plan(candidate):
    """Resolve workspace dependencies from exact source; never substitute registry versions."""
    check_ref(candidate)
    all_paths = tree(candidate)
    packages = package_catalog(candidate, all_paths)
    roots = json.loads((ROOT / AG / 'dependency-roots.json').read_text(encoding='utf8'))
    wanted = list(roots['sourcePackages'])
    resolved = {}
    external = {}
    while wanted:
        name = wanted.pop()
        if name in resolved:
            continue
        if name not in packages:
            raise ValueError('Missing source package: ' + name)
        path, value = packages[name]
        directory = path.rsplit('/', 1)[0]
        resolved[name] = {'directory': directory, 'versionLabelOnly': value.get('version'), 'tree': git('rev-parse', candidate + ':' + directory).decode().strip(), 'manifestBlob': all_paths[path][2], 'private': value.get('private', False), 'scripts': value.get('scripts', {}), 'license': value.get('license'), 'dependencies': {}}
        for section in ('dependencies', 'optionalDependencies', 'peerDependencies'):
            for dependency, version in value.get(section, {}).items():
                resolved[name]['dependencies'][dependency] = {'requested': version, 'section': section, 'sourceWorkspace': dependency in packages}
                if dependency in packages:
                    wanted.append(dependency)
                else:
                    external.setdefault(dependency, []).append({'consumer': name, 'requested': version, 'section': section})
    controls = {}
    for path, (mode, kind, oid) in all_paths.items():
        if path in ('pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json') or path.startswith('patches/'):
            controls[path] = {'blob': oid, 'sha256': hashlib.sha256(blob(candidate, path)).hexdigest()}
    build_manifests = {path: read_json(candidate, path) for path in ('package.json', 'apps/desktop/package.json', 'apps/web/package.json')}
    return {'sourceCommit': candidate, 'sourceTree': git('rev-parse', candidate + '^{tree}').decode().strip(), 'root': read_json(candidate, 'package.json'), 'sourceBuildManifests': build_manifests, 'packages': resolved, 'externalRequests': external, 'sourceControls': controls, 'agToolchainRequests': roots['toolchain'], 'sourceWorkspaceBuild': source_workspace(candidate, git, all_paths, blob), 'artifactPolicy': 'Selected stock distribution is the unchanged full official source workspace with its lock, declared patches, private packages and build/dev dependencies. Public release packs omit private packages and cannot close the AG desktop graph. Consumer tarballs/fresh npm resolution are separate identities, never substitutes for this workspace. Record every resolved external, patch, peer/platform/native artifact and runtime byte before AG consumption.', 'state': 'plan-only; no build, tarballs, lock or runtime parity receipt exists'}


def review(base, candidate):
    """Report changed API and trust inputs before a manual candidate port."""
    check_ref(base)
    check_ref(candidate)
    check_remotes()
    git('merge-base', '--is-ancestor', base, candidate)
    paths = git('diff', '--name-only', '--no-renames', base, candidate).decode().splitlines()
    trust = [p for p in paths if p.startswith(('.github/', 'patches/', '.agents/')) or p.endswith(('AGENTS.md', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml')) or p.startswith('scripts/')]
    seams = ('packages/llm/', 'packages/api/session-controller/', 'packages/experimental/session-auto-resume/', 'packages/sdk/', 'apps/desktop/src/', 'packages/client/')
    return {'base': base, 'candidate': candidate, 'changedPaths': paths, 'trustReviewPaths': trust, 'apiReviewPaths': [p for p in paths if p.startswith(seams)], 'upstreamNewAGPrefix': [p for p in tree(candidate) if p.startswith(AG)], 'candidateRoot': read_json(candidate, 'package.json'), 'promotion': 'withheld; re-port AG additions onto candidate in a new local branch, rerun source and runtime guards, rebuild the entire exact-source closure; no automatic merge or publication'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('verify', 'source-plan', 'review'))
    parser.add_argument('--base', default=json.loads((ROOT / AG / 'upstream-pin.json').read_text())['sourceCommit'])
    parser.add_argument('--candidate')
    args = parser.parse_args()
    if args.action == 'verify':
        result = verify(args.base)
    elif args.action == 'source-plan':
        result = source_plan(args.candidate or args.base)
    else:
        if not args.candidate:
            parser.error('review requires --candidate FULL_SHA')
        result = review(args.base, args.candidate)
    print(json.dumps(result, indent=2, ensure_ascii=True))


if __name__ == '__main__':
    main()
