"""Plan the COMPLETE official workspace, including build/dev/private inputs.

Read Git objects only. No resolver, YAML loader, upstream imports or build execution.
Accept only the simple packages stanza used by the selected upstream. Changed YAML
syntax is a review blocker, never a reason to silently omit workspace packages.
"""
import fnmatch
import hashlib
import json
from pathlib import PurePosixPath
import re


def package_patterns(text):
    lines = text.splitlines()
    if not lines or lines[0] != 'packages:':
        raise ValueError('Review changed workspace YAML syntax')
    result = []
    for line in lines[1:]:
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        if not line.startswith(' '):
            break
        match = re.fullmatch(r'  - ([A-Za-z0-9_./*-]+)', line)
        if not match or '**' in match[1] or '..' in match[1].split('/'):
            raise ValueError('Review unsupported workspace pattern: ' + line)
        result.append(match[1])
    if not result:
        raise ValueError('Empty workspace')
    return result


def matches(directory, pattern):
    left, right = directory.split('/'), pattern.split('/')
    return len(left) == len(right) and all(fnmatch.fnmatchcase(a, b) for a, b in zip(left, right))


def summarize(manifests, patterns):
    packages, external, edges = {}, {}, []
    for path, value in manifests.items():
        directory = str(PurePosixPath(path).parent)
        if path != 'package.json' and not any(matches(directory, pattern) for pattern in patterns):
            continue
        name = value['name']
        if name in packages:
            raise ValueError('Duplicate workspace name: ' + name)
        packages[name] = {'directory': directory, 'private': value.get('private', False),
                          'versionLabelOnly': value.get('version'), 'scripts': value.get('scripts', {})}
    for path, value in manifests.items():
        directory = str(PurePosixPath(path).parent)
        if value.get('name') not in packages or packages[value['name']]['directory'] != directory:
            continue
        for section in ('dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'):
            for name, request in value.get(section, {}).items():
                edge = {'consumer': value['name'], 'dependency': name, 'section': section,
                        'request': request, 'workspaceIdentity': name in packages}
                if request.startswith('workspace:') and name not in packages:
                    raise ValueError('Missing workspace identity: ' + name)
                # Registry requests sharing a workspace name are not silently rewritten.
                edges.append(edge)
                if name not in packages:
                    external.setdefault(name, []).append(edge)
    return {'packages': packages, 'edges': edges, 'externalRequests': external,
            'privateSourcePackages': sorted(n for n, p in packages.items() if p['private']),
            'closure': 'Whole declared workspace plus root, ALL dependency sections. Requests only; lock snapshots/overrides/peer/platform/native/artifact resolution still required.'}


def source_workspace(candidate, git, all_paths, blob):
    patterns = package_patterns(blob(candidate, 'pnpm-workspace.yaml').decode('utf8'))
    paths = [p for p in all_paths if p == 'package.json' or (p.endswith('/package.json') and any(matches(p.rsplit('/', 1)[0], pattern) for pattern in patterns))]
    manifests = {path: json.loads(blob(candidate, path)) for path in paths}
    result = summarize(manifests, patterns)
    for name, package in result['packages'].items():
        directory = package['directory']
        manifest = 'package.json' if directory == '.' else directory + '/package.json'
        package['manifestBlob'] = all_paths[manifest][2]
        package['manifestSha256'] = hashlib.sha256(blob(candidate, manifest)).hexdigest()
        package['tree'] = git('rev-parse', candidate + ('^{tree}' if directory == '.' else ':' + directory)).decode().strip()
    result['patterns'] = patterns
    return result
