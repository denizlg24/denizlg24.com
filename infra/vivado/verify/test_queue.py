import importlib.machinery
import io
import json
from pathlib import Path
import tarfile
import tempfile
import types
import unittest
from unittest.mock import patch


def load(name):
    loader = importlib.machinery.SourceFileLoader(name, str(Path(__file__).resolve().parents[1] / name))
    module = types.ModuleType(name)
    loader.exec_module(module)
    return module


class QueueTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.server = load('vivado-forge')
        self.server.JOBS = Path(tmp.name)

    def send(self, filename, kind=tarfile.REGTYPE):
        source = io.BytesIO()
        source.write(b'["-mode","batch"]\n')
        with tarfile.open(fileobj=source, mode='w:gz') as tar:
            info = tarfile.TarInfo(filename)
            info.type = kind
            tar.addfile(info)
        source.seek(0)
        with patch.object(self.server.sys, 'stdin', types.SimpleNamespace(buffer=source)), \
                patch.object(self.server, 'emit') as emit:
            self.server.submit()
            return emit.call_args.args[0]

    def test_submit_cancel(self):
        r = self.send('generated/top.sv')
        self.assertEqual(self.server.records(), [r])
        d = self.server.job(r['id'])
        self.assertTrue((d / 'work/generated/top.sv').is_file())
        with patch.object(self.server, 'emit'):
            self.server.main('cancel', r['id'])
        self.assertTrue((d / 'cancel').exists())

    def test_invalid_uploads(self):
        for name, kind in [('../oops', tarfile.REGTYPE), ('/unwanted', tarfile.REGTYPE),
                           ('link', tarfile.SYMTYPE), ('linked', tarfile.LNKTYPE)]:
            with self.assertRaises(ValueError):
                self.send(name, kind)
        self.assertEqual(list(self.server.JOBS.iterdir()), [])

    def test_reject_invalid_id(self):
        with self.assertRaises(ValueError):
            self.server.job('../work')

    def test_failed_job_logs(self):
        d = self.server.job(self.send('check.v')['id'])
        self.server.update(d, status='failed', code=1)
        self.assertEqual(json.loads((d/'state.json').read_text())['status'], 'failed')


if __name__ == '__main__':
    unittest.main()
