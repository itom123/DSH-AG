"""Small synthetic checks; no process creation, profiles, network or installers."""
import importlib.util
import json
from pathlib import Path
import plistlib
import sys
import unittest
import xml.etree.ElementTree as XML

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import installer as core
import observe
import upgrade_lab
spec = importlib.util.spec_from_file_location('installer_mac', HERE.parent / 'installer-mac.py')
wrapper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wrapper)


class Packaging(unittest.TestCase):
    def test_legacy_recognition_is_not_update_trust(self):
        for ed, identity in core.EDITIONS.items():
            observed = dict(path='/Applications/' + identity.app, bundleId=identity.bundle)
            self.assertEqual(upgrade_lab.recognize(ed, observed)['state'], 'recognized-legacy-hold')
            self.assertFalse(upgrade_lab.recognize(ed, observed)['automaticUpdate'])
            self.assertEqual(upgrade_lab.recognize(ed, dict(observed, receiptId='wrong'))['state'], 'conflict')
            self.assertEqual(upgrade_lab.recognize(ed, dict(observed, path='/tmp/copy.app'))['state'], 'conflict')

    def test_both_components(self):
        for ed, identity in core.EDITIONS.items():
            component = plistlib.loads(core.component(ed, '0.8.1'))
            self.assertEqual(component, [dict(RootRelativeBundlePath=identity.app, BundleIsRelocatable=False,
                BundleIsVersionChecked=True, BundleHasStrictIdentifier=True, BundleOverwriteAction='upgrade')])
            dist = XML.fromstring(core.distribution(ed, '0.8.1'))
            self.assertEqual(dist.find('product').get('id'), identity.bundle)
            self.assertEqual(dist.find('.//must-close/app').get('id'), identity.bundle)
            self.assertEqual(dist.find('options').get('require-scripts'), 'false')
            self.assertNotIn('script', [e.tag for e in dist])
            self.assertIn(b'AG_&gt;', wrapper.presentation(ed, '0.8.1'))
            self.assertNotIn(b'<script', wrapper.presentation(ed, '0.8.1'))

    def test_layout_and_negative_controls(self):
        for edition, identity in core.EDITIONS.items():
            # Miniature native-style XML, never evidence of a real PKG.
            dist = core.distribution(edition, '0.8.1').replace(b'>app.pkg<', b'>#app.pkg<')
            info = (f'<pkg-info identifier="{identity.receipt}" version="0.8.1" auth="root" '
                    'install-location="/Applications" relocatable="false"><payload/>'
                    f'<bundle id="{identity.bundle}" path="./{identity.app}" CFBundleVersion="0.8.1"/>' +
                    ''.join(f'<{tag}><bundle id="{identity.bundle}"/></{tag}>'
                            for tag in ('bundle-version', 'upgrade-bundle', 'strict-identifier')) + '</pkg-info>').encode()
            self.assertEqual(observe.layout(dist, info, edition, '0.8.1')['overwrite'], 'upgrade')
            for bad in [info.replace(b'auth="root"', b'auth="none"'),
                        info.replace(b'relocatable="false"', b'relocatable="true"'),
                        info.replace(b'</pkg-info>', b'<scripts/></pkg-info>'),
                        info.replace(b'install-location="/Applications"', b'install-location="/tmp"')]:
                with self.assertRaises(ValueError):
                    observe.layout(dist, bad, edition, '0.8.1')
            for bad in [dist.replace(b'#app.pkg', b'https://evil.invalid/a.pkg'),
                        dist.replace(b'require-scripts="false"', b'require-scripts="true"'),
                        dist.replace(b'</installer-gui-script>', b'<installation-check script="x"/></installer-gui-script>')]:
                with self.assertRaises(ValueError):
                    observe.layout(bad, info, edition, '0.8.1')

    def test_release_bootstrap(self):
        data = dict(schema=1, product='ag-desktop', edition='personal', channel='stable',
                    target='darwin-arm64', version='0.8.1', build=11, install_id='a1' * 16)
        self.assertEqual(observe.release(json.dumps(data), 'personal', '0.8.1')['build'], 11)
        for update in [dict(build=True), dict(build=0), dict(build=2 ** 53), dict(edition='managed'),
                       dict(target='darwin-x64'), dict(install_id='unknown'), dict(extra=True)]:
            with self.assertRaises(ValueError):
                observe.release(json.dumps(dict(data, **update)), 'personal', '0.8.1')
        with self.assertRaises(ValueError):
            observe.release('{}', 'personal', '0.8.1')

    def test_steps_have_no_install_or_keys(self):
        for edition in core.EDITIONS:
            pins = dict(edition=edition, version='0.8.1', archiveSHA='ab' * 32, reportSHA='cd' * 32,
                        asarSHA='ef' * 32, commit='ab' * 20, tree='cd' * 20)
            commands = core.steps(Path('/scratch/owned'), Path('/scratch/media'), pins)
            self.assertEqual(len(commands), 6)
            self.assertEqual([Path(c[0]).name for c in commands],
                             ['ditto', 'codesign', 'pkgbuild', 'productbuild', 'pkgutil', 'codesign'])
            self.assertNotIn('--sign', str(commands))
            self.assertNotIn('/usr/sbin/installer', str(commands))
            self.assertNotIn('security', str(commands))


if __name__ == '__main__':
    unittest.main(verbosity=2)
