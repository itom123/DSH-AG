"""Read AG test text without importing it; reject known core-manipulation paths.

This is a lexical regression gate, not a JavaScript parser or a runtime integrity
proof. Findings always fail; there are no per-file exceptions or baseline waivers.
Overlays are read-only inputs in assembly order, relative to the repository root.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re

SUFFIXES = {'.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx'}
STOCK = re.compile(r'AG_STOCK|node_modules|stock\s*\(|vendor\s*\(|import\.meta\.resolve\(\s*[\'\"]@(?:deepseek-ai/dsh|earendil-works/pi-ai)')
EVALUATE = re.compile(r'\b(?:new\s+)?Function\s*\(|\b(?:runInNewContext|runInContext|runInThisContext|compileFunction|eval)\s*\(|\bnew\s+(?:\w+\.)?Script\s*\(')
TRANSFORMS = re.compile(r'(?:ui-copy|workbench-ui|project-directory|indicator-ui|approval-ui|voice-copy|media-choice|plugin-guides|extension-artwork)\.mjs')

def findings(path, text):
    """Return source locations for prohibited test techniques; inspect text only."""
    issues = []
    def add(rule, match):
        if match:
            issues.append(dict(path=path, line=text.count('\n', 0, match.start()) + 1, rule=rule))
    stock = STOCK.search(text)
    if stock:
        add('stock-source-evaluation-or-extraction', EVALUATE.search(text))
        add('stock-client-transform', TRANSFORMS.search(text))
        add('stock-loader-interception', re.search(r'\bregister(?:Hooks)?\s*\(', text) if 'node:module' in text else None)
        add('stock-source-compilation', re.search(r'\b(?:build|transform)\s*\(', text) if re.search(r'(?:/src/|\.tmp-upstream|entryPoints)', text) else None)
    if 'node:module' in text and re.search(r'@deepseek-ai/dsh|/dsh-', text):
        add('stock-loader-interception', re.search(r'\bregister(?:Hooks)?\s*\(', text))
    add('detached-stock-method', re.search(r'\b(?:BasicCompactionEngine|ReactLoopAgent|SessionCommandController|ScheduleRuntime)\.prototype\b', text))
    add('private-stock-export-injection', re.search(r'export\s*\{\s*(?:mapStopReason|ReactLoopAgent|resolveProfiles|SessionCommandController|ScheduleRuntime)\b', text))
    add('internal-installed-module-import', re.search(r'(?:\bimport|\bload)\s*\(\s*[\'\"][^\'\"]*node_modules/[^\'\"]+\.(?:js|ts)[\'\"]', text))
    return issues

def scan(root, overlays):
    files = {}
    for layer in [root, *overlays]:
        tests = layer / 'ag/desktop/tests'
        for path in sorted(tests.rglob('*')):
            if path.is_symlink():
                raise ValueError('test symlink requires review: ' + str(path))
            if path.is_file() and path.suffix in SUFFIXES:
                files[path.relative_to(layer).as_posix()] = path
    issues = []
    identities = []
    for relative, path in sorted(files.items()):
        data = path.read_bytes()
        issues.extend(findings(relative, data.decode('utf-8-sig')))
        identities.append(dict(path=relative, sha256=hashlib.sha256(data).hexdigest()))
    return dict(kind='static-lexical-only', status='FAIL' if issues else 'PASS',
                scanned_files=len(files), findings=issues, files=identities,
                limitations='No JS parsing, alias/data-flow analysis, runtime execution, behavior acceptance or dependency identity proof. Review new executable constructs and supported API usage separately.')

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('--overlay', type=Path, action='append', default=[])
    args = parser.parse_args()
    result = scan(args.root, args.overlay)
    print(json.dumps(result, indent=2))
    return 1 if result['findings'] else 0

if __name__ == '__main__':
    raise SystemExit(main())
