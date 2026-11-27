import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'apps/cherry-seed/src'
PEOPLE = ROOT / 'apps/cherry-seed/public/images/people'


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


if __name__ == '__main__':
    unittest.main()
