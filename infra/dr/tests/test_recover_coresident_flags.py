import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
RECOVER = ROOT / 'infra/dr/recover'
HOST = 'root@203.0.113.10'
SNAPSHOT = ['--snapshot', 'latest']
BASE = [*SNAPSHOT, '--source', 'drive']
NETWORK_TOOLS = ('ssh', 'scp', 'sftp', 'rsync', 'curl', 'wget', 'restic', 'rclone', 'aws',
                 'hcloud', 'doctl', 'tailscale', 'nc')


class RecoverCoresidentFlagTests(unittest.TestCase):
    """Flag combinations are refused before the config is read or anything is contacted.

    The config path given never exists: an invocation that gets past flag validation
    therefore stops at the config check and names that path, while a refusal must not.
    """

    def setUp(self):
        self.work = Path(tempfile.mkdtemp(prefix='dr-coresident-flags.'))
        self.addCleanup(subprocess.run, ['rm', '-rf', str(self.work)])
        self.bin = self.work / 'bin'
        self.bin.mkdir()
        self.log = self.work / 'contacted.log'
        for tool in NETWORK_TOOLS:
            stub = self.bin / tool
            stub.write_text(f'#!/usr/bin/env bash\necho "{tool} $*" >> "{self.log}"\nexit 1\n')
            stub.chmod(0o755)
        (self.work / 'home').mkdir()
        self.config = self.work / 'private' / 'recover.env'

    def run_recover(self, *args):
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(('DR_', 'AWS_', 'HCLOUD_'))}
        env.update(PATH=f'{self.bin}:{os.environ["PATH"]}', HOME=str(self.work / 'home'))
        result = subprocess.run([str(RECOVER), '--config', str(self.config), *args],
                                capture_output=True, text=True, env=env, cwd=self.work,
                                stdin=subprocess.DEVNULL, timeout=120)
        return result.returncode, result.stdout + result.stderr

    def contacted(self):
        return self.log.read_text() if self.log.exists() else ''

    def assert_refused(self, *args):
        code, output = self.run_recover(*args)
        self.assertNotEqual(code, 0, f'accepted {args}:\n{output}')
        self.assertNotIn(str(self.config), output,
                         f'{args} reached the config before being refused:\n{output}')
        self.assertEqual(self.contacted(), '')

    def assert_passes_validation(self, *args):
        code, output = self.run_recover(*args)
        self.assertNotEqual(code, 0)
        self.assertIn(str(self.config), output,
                      f'{args} was stopped before reaching the config:\n{output}')
        self.assertEqual(self.contacted(), '')

    def test_coresident_refuses_the_forge_profile(self):
        self.assert_refused('--profile', 'forge', *BASE, '--coresident', '--no-cutover', '--host', HOST)

    def test_forge_profile_without_coresident_passes_flag_validation(self):
        self.assert_passes_validation('--profile', 'forge', *BASE, '--no-cutover', '--host', HOST)

    def test_coresident_refuses_the_combined_profile(self):
        self.assert_refused('--profile', 'all', *BASE, '--coresident', '--no-cutover', '--host', HOST)

    def test_combined_profile_without_coresident_passes_flag_validation(self):
        self.assert_passes_validation('--profile', 'all', *BASE, '--no-cutover', '--host', HOST)

    def test_coresident_refuses_a_provisioned_hetzner_target(self):
        self.assert_refused('--profile', 'pi', *BASE, '--coresident', '--no-cutover',
                            '--provider', 'hetzner', '--region', 'nbg1', '--size', 'recommended')

    def test_hetzner_target_without_coresident_passes_flag_validation(self):
        self.assert_passes_validation('--profile', 'pi', *BASE, '--no-cutover',
                                      '--provider', 'hetzner', '--region', 'nbg1', '--size', 'recommended')

    def test_coresident_pi_restore_requires_no_cutover(self):
        self.assert_refused('--profile', 'pi', *BASE, '--coresident', '--host', HOST)

    def test_coresident_pi_restore_with_no_cutover_passes_flag_validation(self):
        self.assert_passes_validation('--profile', 'pi', *BASE, '--coresident', '--no-cutover', '--host', HOST)

    def test_plain_pi_restore_may_include_cutover(self):
        self.assert_passes_validation('--profile', 'pi', *BASE, '--host', HOST)

    def test_coresident_plan_does_not_require_no_cutover(self):
        self.assert_passes_validation('--profile', 'pi', *BASE, '--coresident', '--plan')

    def test_coresident_simulation_does_not_require_no_cutover(self):
        self.assert_passes_validation('--profile', 'pi', *BASE, '--coresident', '--simulate')

    # Where the snapshots are read from

    def test_source_drive_passes_flag_validation(self):
        self.assert_passes_validation('--profile', 'pi', *SNAPSHOT, '--source', 'drive', '--host', HOST)

    def test_source_may_be_omitted(self):
        self.assert_passes_validation('--profile', 'pi', *SNAPSHOT, '--host', HOST)

    def test_source_icloud_passes_flag_validation(self):
        self.assert_passes_validation('--profile', 'pi', *SNAPSHOT, '--source', 'icloud', '--host', HOST)

    def test_source_r2_is_a_usage_error(self):
        args = ('--profile', 'pi', *SNAPSHOT, '--source', 'r2', '--host', HOST)
        self.assert_refused(*args)
        code, output = self.run_recover(*args)
        self.assertEqual(code, 2, output)


if __name__ == '__main__':
    unittest.main()
