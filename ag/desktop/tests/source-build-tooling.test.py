"""Prepared focused AG tooling tests. NOT executed in the source preparation.

Run only this file in a newly assigned bounded operation, from a host permitting
real symlinks. Fixtures are AG-owned temporary files; no product source is loaded.
"""
import base64
import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


def load(name):
    path = Path(__file__).resolve().parents[1] / 'tools' / (name + '.py')
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


material = load('source_materialization')
workspace = load('source_workspace')


class MaterializationTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory(prefix='ag-source-fixture-')
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.name)
        self.data = {'a.cmd': b'@echo off\nexit /b\n', '.gitattributes': b'*.cmd text eol=crlf\n', 'plain.txt': b'unchanged\n'}
        self.inventory = {'sourceId': 'a' * 40, 'kind': 'source', 'files': {}}
        for name, data in self.data.items():
            (self.root / name).write_bytes(data)
            self.inventory['files'][name] = {'mode': '100644', 'size': len(data), 'sha256': material.digest(data)}
        target = b'plain.txt'
        self.inventory['files']['alias'] = {'mode': '120000', 'size': len(target), 'sha256': material.digest(target)}
        (self.root / 'alias').write_bytes(target)
        self.contract = {'sourceCommit': 'a' * 40,
                         'links': {'alias': {'canonicalBase64': base64.b64encode(target).decode()}},
                         'commands': {'a.cmd': {'canonicalBase64': base64.b64encode(self.data['a.cmd']).decode()}},
                         'attributes': {'.gitattributes': {}}}

    def compare(self, mode='canonical', scope='tracked'):
        return material.inspect(self.root, self.inventory, self.contract, mode, scope)

    def real_link(self):
        (self.root / 'alias').unlink()
        (self.root / 'alias').symlink_to('plain.txt')

    def test_placeholder_is_blocked_even_when_target_bytes_exact(self):
        report = self.compare()
        self.assertFalse(report['comparisonPass'])
        self.assertIn('placeholder-BLOCKED', [p['state'] for p in report['paths']])

    def test_real_link_and_canonical_bytes_pass_comparison_only(self):
        self.real_link()
        report = self.compare()
        self.assertTrue(report['comparisonPass'])
        self.assertFalse(report['buildReady'])

    def test_exact_declared_crlf_passes_checkout(self):
        self.real_link()
        (self.root / 'a.cmd').write_bytes(self.data['a.cmd'].replace(b'\n', b'\r\n'))
        self.assertTrue(self.compare('checkout')['comparisonPass'])
        self.assertFalse(self.compare('canonical')['comparisonPass'])

    def test_checkout_requires_crlf_not_arbitrary_normalized_match(self):
        self.real_link()
        self.assertFalse(self.compare('checkout')['comparisonPass'])

    def test_mixed_line_endings_and_double_cr_are_rejected(self):
        self.real_link()
        for data in (b'@echo off\r\nexit /b\n', b'@echo off\r\r\nexit /b\r\n'):
            with self.subTest(data=data):
                (self.root / 'a.cmd').write_bytes(data)
                self.assertFalse(self.compare('checkout')['comparisonPass'])

    def test_one_byte_command_corruption_is_rejected(self):
        self.real_link()
        (self.root / 'a.cmd').write_bytes(b'@echo on\r\nexit /b\r\n')
        self.assertFalse(self.compare('checkout')['comparisonPass'])

    def test_other_file_crlf_is_never_normalized(self):
        self.real_link()
        (self.root / 'plain.txt').write_bytes(b'unchanged\r\n')
        self.assertFalse(self.compare()['comparisonPass'])

    def test_wrong_symlink_target_rejected(self):
        (self.root / 'alias').unlink()
        (self.root / 'alias').symlink_to('a.cmd')
        self.assertFalse(self.compare()['comparisonPass'])

    def test_linked_parent_refused(self):
        (self.root / 'dir').symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            material.physical(self.root, 'dir/plain.txt')

    def test_changed_special_path_set_requires_new_contract(self):
        inventory = copy.deepcopy(self.inventory)
        inventory['files']['new.cmd'] = inventory['files']['a.cmd']
        with self.assertRaises(ValueError):
            material.validate_contract(self.contract, inventory)

    def test_forged_contract_blob_rejected(self):
        self.contract['commands']['a.cmd']['canonicalBase64'] = base64.b64encode(b'forged').decode()
        with self.assertRaises(ValueError):
            self.compare()

    def test_external_hash_is_required(self):
        path = self.root / 'input.json'
        path.write_text(json.dumps(self.contract), encoding='utf8')
        with self.assertRaises(ValueError):
            material.pinned_json(path, '0' * 64)

    def test_traversal_and_windows_escape_refused(self):
        for name in ('../x', '/x', 'a/../b', 'C:/x', 'a\\b', 'a//b', './x'):
            with self.subTest(name=name), self.assertRaises(ValueError):
                material.relative(name)

    def test_special_scope_never_promotes(self):
        self.real_link()
        report = self.compare(scope='special')
        self.assertTrue(report['comparisonPass'])
        self.assertFalse(report['buildReady'])
        self.assertEqual(report['checked'], 3)


class WorkspaceTests(unittest.TestCase):
    def manifests(self):
        return {'package.json': {'name': 'root', 'private': True, 'devDependencies': {'builder': '3.2.1'}},
                'apps/desktop/package.json': {'name': 'desktop', 'private': True, 'devDependencies': {'tool': 'workspace:*'}},
                'packages/build/tool/package.json': {'name': 'tool', 'dependencies': {'external': '^1'}},
                'website/package.json': {'name': 'site', 'private': True},
                'ag/desktop/package.json': {'name': 'ag-private'}}

    def test_full_workspace_retains_root_private_dev_and_website(self):
        result = workspace.summarize(self.manifests(), ['apps/*', 'packages/*/*', 'website'])
        self.assertEqual(set(result['packages']), {'root', 'desktop', 'tool', 'site'})
        self.assertIn('desktop', result['privateSourcePackages'])
        self.assertIn('builder', result['externalRequests'])
        self.assertTrue(any(e['dependency'] == 'tool' and e['section'] == 'devDependencies' for e in result['edges']))

    def test_future_pattern_addition_exposes_new_private_package(self):
        manifests = self.manifests()
        manifests['new/place/package.json'] = {'name': 'future', 'private': True}
        result = workspace.summarize(manifests, ['new/*'])
        self.assertIn('future', result['privateSourcePackages'])

    def test_future_unknown_workspace_yaml_fails_closed(self):
        for text in ('packages: [apps/*]', 'packages:\n  - "apps/*"', 'packages:\n  - !apps/desktop', 'packages:\n  - apps/**'):
            with self.subTest(text=text), self.assertRaises(ValueError):
                workspace.package_patterns(text)

    def test_workspace_pattern_does_not_match_nested_fixture(self):
        self.assertFalse(workspace.matches('apps/desktop/tests/fixture', 'apps/*'))

    def test_missing_workspace_dependency_fails(self):
        with self.assertRaises(ValueError):
            workspace.summarize(self.manifests(), ['apps/*'])

    def test_registry_request_sharing_workspace_name_retains_request(self):
        manifests = self.manifests()
        manifests['apps/desktop/package.json']['dependencies'] = {'tool': '^9'}
        result = workspace.summarize(manifests, ['apps/*', 'packages/*/*'])
        self.assertTrue(any(e['request'] == '^9' and e['workspaceIdentity'] for e in result['edges']))


if __name__ == '__main__':
    unittest.main()
