import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'apps/cherry-seed/src'
APP_IMAGE = ROOT / 'deploy/cherry-seed/app-image'
PEOPLE = APP_IMAGE / 'portraits'
PORTRAIT_LINE = 'COPY --from=portraits . public/images/people/\n'


def referenced_portraits():
    names = set()
    for path in SRC.rglob('*.ts*'):
        text = path.read_text(encoding='utf-8')
        names.update(re.findall(r'/images/people/([a-z-]+)\.webp', text))
    front = (SRC / 'components/FrontSections.tsx').read_text(encoding='utf-8')
    names.update(re.findall(r'^\s*(?:\{ id: "[a-z-]+", )?img: "([a-z-]+)"', front, re.M))
    return names


class PortraitTests(unittest.TestCase):
    def test_every_referenced_portrait_is_shipped_as_webp(self):
        names = referenced_portraits()
        self.assertGreaterEqual(len(names), 11)
        for name in sorted(names):
            data = (PEOPLE / f'{name}.webp').read_bytes()
            self.assertEqual((data[:4], data[8:12]), (b'RIFF', b'WEBP'), name)

    def test_the_app_image_is_the_apps_own_dockerfile_plus_the_portraits(self):
        ours = (APP_IMAGE / 'Dockerfile').read_text(encoding='utf-8')
        theirs = (ROOT / 'apps/cherry-seed/Dockerfile').read_text(encoding='utf-8')
        body = ''.join(line for line in ours.splitlines(keepends=True)[4:] if line != PORTRAIT_LINE)
        self.assertEqual(ours.count(PORTRAIT_LINE), 1)
        self.assertEqual(body, theirs)

    def test_the_exported_app_is_not_changed_for_the_portraits(self):
        self.assertFalse((ROOT / 'apps/cherry-seed/public/images/people').exists())


if __name__ == '__main__':
    unittest.main()
