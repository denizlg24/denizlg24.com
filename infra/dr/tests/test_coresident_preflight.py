import base64
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
PREFLIGHT = ROOT / 'infra/dr/remote/coresident-preflight'

# The probe hard-codes absolute host paths and refuses to run unless it is root.
# It is run as a copy with those prefixes moved under a private fake root and the
# root check satisfied; its logic is otherwise untouched.
HOST_PREFIX = re.compile(r'(?<![\w.~/-])/(mnt|opt|srv|etc|var/lib|usr/local|usr/lib)(?=/)')
ROOT_CHECK = '((EUID == 0))'

PI_ROOTS = (
    '/mnt/ssd/deniz-cloud', '/mnt/hdd/deniz-cloud', '/opt/deniz-cloud', '/srv/deniz-dr/pi',
    '/srv/deniz-cloud', '/mnt/hdd-disks', '/etc/deniz-cloud', '/var/lib/deniz-cloud',
    '/usr/local/lib/deniz-cloud', '/opt/markets-relay', '/opt/nutrition-api', '/etc/picron',
    '/var/lib/picron',
)
RETIRED_SAMBA_PATHS = ('/etc/samba/deniz-cloud-personal', '/etc/samba/deniz-cloud-storage.conf')
FORGE_UNITS = ('forge-agent', 'forge-caddy', 'forge-buildkit')
COLLIDING_PORTS = (3001, 3003, 3004, 5433, 6380, 6381, 7700, 27018)
DR_TEMPLATES = ('backup', 'heartbeat', 'r2-sync', 'r2-retention')
RUNTIME_PACKAGES = {
    'docker-ce': '5:27.3.1-1~ubuntu.24.04~noble',
    'docker-ce-cli': '5:27.3.1-1~ubuntu.24.04~noble',
    'docker-buildx-plugin': '0.17.1-1~ubuntu.24.04~noble',
    'docker-compose-plugin': '2.29.7-1~ubuntu.24.04~noble',
    'tailscale': '1.76.1',
    'cloudflared': '2024.9.1',
}
# What the Pi itself had installed when its snapshot recorded the baseline; none of
# it is on the Forge host until bootstrap adds what is missing.
PI_ONLY_PACKAGES = {
    'fuse3': '3.14.0-5build1', 'mergerfs': '2.40.2-1', 'restic': '0.16.4-1ubuntu0.1',
    'vim': '2:9.1.0016-1ubuntu7',
}
ADDITIVE_PACKAGES = ('restic', 'fuse3')
# Recorded by snapshots taken before Samba was removed; the probe no longer considers them.
RETIRED_SAMBA_PACKAGES = {
    'samba': '2:4.19.5+dfsg-4ubuntu9', 'samba-common-bin': '2:4.19.5+dfsg-4ubuntu9',
    'samba-vfs-modules': '2:4.19.5+dfsg-4ubuntu9', 'smbclient': '2:4.19.5+dfsg-4ubuntu9',
    'cifs-utils': '2:7.0-2build1', 'nftables': '1.0.9-1build1',
}



def modern_bash():
    # The probe runs on Ubuntu 24.04 (bash 5.2); bash 3.2, the macOS default,
    # rejects empty arrays under `set -u` and would fail for reasons the target never sees.
    for candidate in (shutil.which('bash'), '/opt/homebrew/bin/bash', '/usr/local/bin/bash', '/bin/bash'):
        if not candidate or not os.access(candidate, os.X_OK):
            continue
        probe = subprocess.run([candidate, '-c', 'echo "${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}"'],
                               capture_output=True, text=True)
        major, minor = (int(part) for part in probe.stdout.split())
        if (major, minor) >= (4, 4):
            return candidate
    return None


BASH = modern_bash()

READ_ONLY_SYSTEMCTL = {'is-active', 'is-enabled', 'is-failed', 'status', 'show', 'cat',
                       'list-units', 'list-unit-files', 'list-timers'}
READ_ONLY_DOCKER = {('info',), ('version',), ('ps',), ('inspect',), ('network', 'ls'),
                    ('network', 'inspect'), ('volume', 'ls'), ('volume', 'inspect'),
                    ('container', 'ls'), ('container', 'inspect'), ('image', 'ls')}

DEBIAN_COMPARE = r'''
import sys

def order(c):
    if c == '~':
        return -1
    if c.isalpha():
        return ord(c)
    return ord(c) + 256

def compare_part(a, b):
    i = j = 0
    while i < len(a) or j < len(b):
        diff = 0
        while (i < len(a) and not a[i].isdigit()) or (j < len(b) and not b[j].isdigit()):
            ac = order(a[i]) if i < len(a) and not a[i].isdigit() else 0
            bc = order(b[j]) if j < len(b) and not b[j].isdigit() else 0
            if ac != bc:
                return ac - bc
            i += 1
            j += 1
        while i < len(a) and a[i] == '0':
            i += 1
        while j < len(b) and b[j] == '0':
            j += 1
        while i < len(a) and a[i].isdigit() and j < len(b) and b[j].isdigit():
            if not diff:
                diff = ord(a[i]) - ord(b[j])
            i += 1
            j += 1
        if i < len(a) and a[i].isdigit():
            return 1
        if j < len(b) and b[j].isdigit():
            return -1
        if diff:
            return diff
    return 0

def split(version):
    epoch, _, rest = version.rpartition(':') if ':' in version else ('0', '', version)
    upstream, _, revision = rest.rpartition('-') if '-' in rest else (rest, '', '0')
    return int(epoch or 0), upstream, revision

def compare(a, b):
    ea, ua, ra = split(a)
    eb, ub, rb = split(b)
    if ea != eb:
        return ea - eb
    return compare_part(ua, ub) or compare_part(ra, rb)

a, op, b = sys.argv[2:5]
c = compare(a, b)
ok = {'lt': c < 0, 'le': c <= 0, 'eq': c == 0, 'ne': c != 0, 'ge': c >= 0, 'gt': c > 0,
      'lt-nl': c < 0, 'le-nl': c <= 0, 'ge-nl': c >= 0, 'gt-nl': c > 0, '<<': c < 0,
      '<=': c <= 0, '=': c == 0, '>=': c >= 0, '>>': c > 0}[op]
sys.exit(0 if ok else 1)
'''

# dpkg-query as it behaves on Ubuntu: -W/--show honours -f/--showformat (default
# '${binary:Package}\t${Version}\n'), -s/--status prints the status stanza, and a
# package the database has never heard of is "no packages found" with exit 1. A
# removed package whose configuration remains (`rc`) is still in the database:
# -W shows it, with its version, and only its status says it is not installed.
# The state file holds one `name version abbrev` line per package dpkg knows.
DPKG_QUERY = r'''
import os
import re
import sys

STATUS = {'ii': ('install', 'ok', 'installed'), 'rc': ('deinstall', 'ok', 'config-files')}
DEFAULT_FORMAT = '${binary:Package}\t${Version}\n'
ESCAPES = {'n': '\n', 't': '\t', 'r': '\r', '\\': '\\'}


def database():
    known = {}
    with open(os.path.join(os.environ['DR_TEST_STATE'], 'installed')) as handle:
        for line in handle:
            parts = line.split()
            if parts:
                known[parts[0]] = (parts[1], parts[2])
    return known


def unescape(text):
    return re.sub(r'\\(.)', lambda m: ESCAPES.get(m.group(1), '\\' + m.group(1)), text)


def fields(name, version, abbrev):
    want, eflag, status = STATUS[abbrev]
    return {'Package': name, 'binary:Package': name, 'Version': version, 'Architecture': 'amd64',
            'Status': f'{want} {eflag} {status}', 'db:Status-Abbrev': abbrev + ' ',
            'db:Status-Want': want, 'db:Status-Status': status, 'db:Status-Eflag': eflag}


def render(template, values):
    def field(match):
        value = values.get(match.group(1), '')
        if match.group(2):
            width = int(match.group(2))
            value = value.ljust(-width) if width < 0 else value.rjust(width)
        return value
    return re.sub(r'\$\{([^};]+)(?:;(-?\d+))?\}', field, unescape(template))


def main(argv):
    mode, template, packages, index = None, DEFAULT_FORMAT, [], 0
    while index < len(argv):
        arg = argv[index]
        index += 1
        if arg == '--':
            packages += argv[index:]
            break
        if arg in ('-W', '--show'):
            mode = 'show'
        elif arg in ('-s', '--status'):
            mode = 'status'
        elif arg in ('-f', '--showformat'):
            template = argv[index]
            index += 1
        elif arg.startswith('--showformat='):
            template = arg.split('=', 1)[1]
        elif arg.startswith('-f') and len(arg) > 2:
            # dpkg's option parser takes `-f=X` as `-f X` (lib/dpkg/options.c).
            template = arg[3:] if arg[2] == '=' else arg[2:]
        elif arg == '--no-pager':
            pass
        elif arg.startswith('-'):
            sys.stderr.write(f'dpkg-query: error: unknown option {arg}\n')
            return 2
        else:
            packages.append(arg)
    if mode is None:
        sys.stderr.write('dpkg-query: error: need an action option\n')
        return 2
    known = database()
    if mode == 'show' and not packages:
        packages = sorted(known)
    code = 0
    for package in packages:
        if package not in known:
            if mode == 'show':
                sys.stderr.write(f'dpkg-query: no packages found matching {package}\n')
            else:
                sys.stderr.write(f"dpkg-query: package '{package}' is not installed and no information "
                                 'is available\n')
            code = 1
            continue
        values = fields(package, *known[package])
        if mode == 'show':
            sys.stdout.write(render(template, values))
        else:
            sys.stdout.write(f"Package: {package}\nStatus: {values['Status']}\nArchitecture: amd64\n"
                             f"Version: {values['Version']}\n\n")
    return code


sys.exit(main(sys.argv[1:]))
'''

STUBS = {
    'systemctl': r'''#!/usr/bin/env bash
printf 'systemctl %s\n' "$*" >> "$DR_TEST_LOG"
verb='' unit='' quiet=false
for arg in "$@"; do
  case "$arg" in
    --quiet | -q) quiet=true ;;
    -*) ;;
    *) if [[ -z "$verb" ]]; then verb="$arg"; else unit="$arg"; fi ;;
  esac
done
[[ "$unit" == *.* ]] || unit="${unit}.service"
case "$verb" in
  is-active) state=active yes=active no=inactive code=3 ;;
  is-enabled) state=enabled yes=enabled no=disabled code=1 ;;
  *) exit 1 ;;
esac
if grep -Fxq -- "$unit" "$DR_TEST_STATE/$state"; then
  $quiet || echo "$yes"
  exit 0
fi
$quiet || echo "$no"
exit "$code"
''',
    'docker': r'''#!/usr/bin/env bash
printf 'docker %s\n' "$*" >> "$DR_TEST_LOG"
if [[ -e "$DR_TEST_STATE/docker-broken" ]]; then
  echo 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock.' >&2
  exit 1
fi
case "$1 ${2:-}" in
  ps* | 'container ls'*) listing=containers ;;
  'network ls'*) listing=networks ;;
  'volume ls'*) listing=volumes ;;
  *) listing='' ;;
esac
if [[ -n "$listing" && -e "$DR_TEST_STATE/docker-fail-$listing" ]]; then
  echo "Error response from daemon: listing $listing failed" >&2
  exit 1
fi
case "$1 ${2:-}" in
  info*) echo 'Server Version: 27.3.1' ;;
  ps* | 'container ls'*)
    if [[ "$*" == *Label* ]]; then cat "$DR_TEST_STATE/containers"
    else awk '{print $1}' "$DR_TEST_STATE/containers"; fi ;;
  'network ls'*) cat "$DR_TEST_STATE/networks" ;;
  'volume ls'*) cat "$DR_TEST_STATE/volumes" ;;
  *) exit 1 ;;
esac
''',
    'ss': r'''#!/usr/bin/env bash
printf 'ss %s\n' "$*" >> "$DR_TEST_LOG"
while read -r address; do
  [[ -n "$address" ]] && printf 'LISTEN 0      4096   %s   %s\n' "$address" '0.0.0.0:*'
done < "$DR_TEST_STATE/listening"
exit 0
''',
    'dpkg-query': '#!/usr/bin/env bash\nprintf \'dpkg-query %s\\n\' "$*" >> "$DR_TEST_LOG"\n'
                  'exec "$DR_TEST_PYTHON" "$DR_TEST_STATE/../dpkg_query.py" "$@"\n',
    'dpkg': '#!/usr/bin/env bash\nprintf \'dpkg %s\\n\' "$*" >> "$DR_TEST_LOG"\n'
            '[[ "$1" == --compare-versions ]] || exit 2\n'
            'exec "$DR_TEST_PYTHON" "$DR_TEST_STATE/../compare.py" "$@"\n',
    'mountpoint': r'''#!/usr/bin/env bash
printf 'mountpoint %s\n' "$*" >> "$DR_TEST_LOG"
if grep -Fxq -- "${*: -1}" "$DR_TEST_STATE/mountpoints"; then exit 0; fi
exit 32
''',
}


class Host:
    """A healthy Forge host with nothing of the Pi on it."""

    def __init__(self, work):
        self.work = work
        self.fs = work / 'fs'
        self.state = work / 'state'
        self.bin = work / 'bin'
        self.log = work / 'commands.log'
        for directory in (self.fs, self.state, self.bin):
            directory.mkdir()
        (work / 'compare.py').write_text(DEBIAN_COMPARE)
        (work / 'dpkg_query.py').write_text(DPKG_QUERY)
        for name, body in STUBS.items():
            (self.bin / name).write_text(body)
            (self.bin / name).chmod(0o755)
        self.active = {f'{unit}.service' for unit in FORGE_UNITS}
        self.active |= {f'deniz-dr-{template}@forge.timer' for template in DR_TEMPLATES}
        self.enabled = set(self.active)
        self.containers = ['forge-caddy forge', 'forge-agent ', 'forge-buildkit ',
                           'forge-web-7f3a forge-web', 'forge-redis-shortn forge-redis']
        self.networks = ['bridge', 'host', 'none', 'forge-apps']
        self.volumes = ['forge-buildkit-cache', 'forge-web_data']
        self.listening = ['0.0.0.0:22', '[::]:22', '0.0.0.0:80', '0.0.0.0:443', '[::]:443',
                          '127.0.0.1:4010', '127.0.0.53%lo:53']
        self.installed = dict(RUNTIME_PACKAGES)
        # Removed with their configuration left behind: dpkg status `rc`.
        self.config_remaining = {}
        self.recorded = {**RUNTIME_PACKAGES, **PI_ONLY_PACKAGES}
        self.docker_broken = False
        self.docker_failing = set()
        self.mountpoints = {'/mnt/ssd', '/mnt/hdd'}
        for directory in ('/etc/forge', '/mnt/ssd/forge-data', '/mnt/hdd/forge-archive', '/mnt/storage',
                          '/var/lib/deniz-dr/repositories/forge', '/opt/forge', '/srv/forge'):
            self.path(directory).mkdir(parents=True)
        self.path('/etc/forge/agent.env').write_text('FORGE=1\n')
        self.path('/etc/deniz-dr').mkdir(parents=True)
        self.path('/etc/deniz-dr/forge.env').write_text('DR_PROFILE=forge\n')
        self.path('/etc/fstab').write_text('')

    def path(self, absolute):
        return self.fs / absolute.lstrip('/')

    def write_state(self):
        files = {
            'active': sorted(self.active), 'enabled': sorted(self.enabled),
            'containers': self.containers, 'networks': self.networks, 'volumes': self.volumes,
            'listening': self.listening,
            'installed': [f'{name} {version} ii' for name, version in self.installed.items()]
                         + [f'{name} {version} rc' for name, version in self.config_remaining.items()],
            'mountpoints': sorted(str(self.fs) + path for path in self.mountpoints),
        }
        overlap = set(self.installed) & set(self.config_remaining)
        if overlap:
            raise AssertionError(f'a package cannot be both installed and rc: {sorted(overlap)}')
        for name, lines in files.items():
            (self.state / name).write_text(''.join(f'{line}\n' for line in lines))
        flags = {'docker-broken': self.docker_broken}
        flags.update({f'docker-fail-{listing}': listing in self.docker_failing
                      for listing in ('containers', 'networks', 'volumes')})
        for name, wanted in flags.items():
            flag = self.state / name
            if wanted:
                flag.write_text('')
            elif flag.exists():
                flag.unlink()

    def snapshot(self):
        entries = {}
        for directory, names, files in os.walk(self.fs):
            for name in names + files:
                path = Path(directory) / name
                info = path.lstat()
                link = os.readlink(path) if path.is_symlink() else None
                content = path.read_bytes() if path.is_file() and not path.is_symlink() else None
                entries[str(path.relative_to(self.fs))] = (info.st_mode, info.st_mtime_ns, link, content)
        return entries

    def run(self):
        self.write_state()
        source = PREFLIGHT.read_text()
        if ROOT_CHECK not in source:
            raise AssertionError('the probe no longer has the root check this harness satisfies')
        script = HOST_PREFIX.sub(lambda match: str(self.fs) + match.group(0),
                                 source.replace(ROOT_CHECK, '((1))', 1))
        packages = base64.b64encode(json.dumps(self.recorded).encode()).decode()
        env = {'PATH': f'{self.bin}:{os.environ["PATH"]}', 'HOME': str(self.work), 'LC_ALL': 'C',
               'DR_PACKAGES_B64': packages, 'DR_TEST_STATE': str(self.state),
               'DR_TEST_LOG': str(self.log), 'DR_TEST_PYTHON': sys.executable}
        if self.log.exists():
            self.log.unlink()
        result = subprocess.run([BASH, '-s'], input=script, capture_output=True, text=True,
                                env=env, cwd=self.work, timeout=120)
        lines = result.stdout.splitlines()
        if len(lines) != 1:
            raise AssertionError(f'expected one JSON line, got {lines!r}; stderr: {result.stderr}')
        report = json.loads(lines[0])
        return report


def mentions(messages, token):
    pattern = re.compile(re.escape(token) + r'(?:\.service)?(?![\w./@-])')
    return [message for message in messages if pattern.search(message)]


@unittest.skipUnless(BASH, 'needs bash 4.4 or newer, as on the Ubuntu target')
class CoresidentPreflightTests(unittest.TestCase):
    def setUp(self):
        work = Path(tempfile.mkdtemp(prefix='dr-coresident.'))
        self.addCleanup(shutil.rmtree, work, ignore_errors=True)
        self.host = Host(work)

    def probe(self):
        report = self.host.run()
        self.assertEqual(set(report), {'coresident', 'blockers', 'notes'})
        self.assertIs(report['coresident'], True)
        self.assertTrue(all(isinstance(item, str) for item in report['blockers']))
        self.assertTrue(all(isinstance(item, str) for item in report['notes']))
        return report

    def assert_blocked_by(self, token, report=None):
        report = report or self.probe()
        self.assertTrue(mentions(report['blockers'], token),
                        f'no blocker names {token!r}: {report["blockers"]}')
        return report

    def assert_clean(self):
        report = self.probe()
        self.assertEqual(report['blockers'], [])
        return report

    # Output shape and the healthy baseline

    def test_healthy_forge_host_has_no_blockers(self):
        self.assert_clean()

    def test_prints_exactly_one_json_line_even_with_blockers(self):
        self.host.active.discard('forge-agent.service')
        self.host.listening.append('0.0.0.0:5433')
        self.probe()

    # Forge presence

    def test_each_inactive_forge_unit_is_a_blocker(self):
        for unit in FORGE_UNITS:
            with self.subTest(unit=unit):
                self.host.active.discard(f'{unit}.service')
                try:
                    self.assert_blocked_by(unit)
                finally:
                    self.host.active.add(f'{unit}.service')

    def test_missing_forge_config_directory_is_a_blocker(self):
        shutil.rmtree(self.host.path('/etc/forge'))
        self.assert_blocked_by('/etc/forge')

    # Pi roots

    def test_absent_pi_roots_are_fine(self):
        for root in PI_ROOTS:
            self.assertFalse(self.host.path(root).exists())
        self.assert_clean()

    def test_empty_pi_roots_are_fine(self):
        for root in PI_ROOTS:
            self.host.path(root).mkdir(parents=True)
        self.assert_clean()

    def test_pi_roots_holding_only_lost_and_found_are_fine(self):
        for root in PI_ROOTS:
            (self.host.path(root) / 'lost+found').mkdir(parents=True)
        self.assert_clean()

    def test_each_populated_pi_root_is_a_blocker(self):
        for root in PI_ROOTS:
            self.host.path(root).mkdir(parents=True)
            (self.host.path(root) / 'data').write_text('x')
        report = self.probe()
        for root in PI_ROOTS:
            with self.subTest(root=root):
                self.assert_blocked_by(root, report)

    def test_a_dotfile_alone_makes_a_pi_root_populated(self):
        self.host.path('/opt/deniz-cloud').mkdir(parents=True)
        (self.host.path('/opt/deniz-cloud') / '.env').write_text('x')
        self.assert_blocked_by('/opt/deniz-cloud')

    def test_lost_and_found_beside_other_entries_is_still_populated(self):
        self.host.path('/etc/picron/lost+found').mkdir(parents=True)
        self.host.path('/etc/picron/jobs.json').write_text('[]')
        self.assert_blocked_by('/etc/picron')

    def test_each_pi_root_that_is_a_symlink_to_an_empty_directory_is_a_blocker(self):
        target = self.host.path('/srv/elsewhere')
        target.mkdir(parents=True)
        for root in PI_ROOTS:
            link = self.host.path(root)
            link.parent.mkdir(parents=True, exist_ok=True)
            link.symlink_to(target)
        report = self.probe()
        for root in PI_ROOTS:
            with self.subTest(root=root):
                self.assert_blocked_by(root, report)

    def test_each_pi_root_that_is_a_regular_file_is_a_blocker(self):
        for root in PI_ROOTS:
            file = self.host.path(root)
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text('x')
        report = self.probe()
        for root in PI_ROOTS:
            with self.subTest(root=root):
                self.assert_blocked_by(root, report)

    def test_populated_samba_share_root_is_ignored(self):
        share = self.host.path('/etc/samba/deniz-cloud-personal')
        share.mkdir(parents=True)
        (share / 'deniz.conf').write_text('[deniz]\npath = /mnt/hdd/deniz-cloud/personal\n')
        report = self.assert_clean()
        self.assertEqual(mentions(report['notes'], '/etc/samba/deniz-cloud-personal'), [])

    def test_samba_storage_config_file_is_ignored(self):
        config = self.host.path('/etc/samba/deniz-cloud-storage.conf')
        config.parent.mkdir(parents=True)
        config.write_text('[storage]\npath = /mnt/ssd/deniz-cloud/storage\n')
        report = self.assert_clean()
        self.assertEqual(mentions(report['notes'], '/etc/samba/deniz-cloud-storage.conf'), [])

    def test_retired_samba_paths_as_symlinks_or_files_are_ignored(self):
        target = self.host.path('/srv/elsewhere')
        target.mkdir(parents=True)
        personal, storage = (self.host.path(path) for path in RETIRED_SAMBA_PATHS)
        personal.parent.mkdir(parents=True)
        personal.symlink_to(target)
        storage.mkdir()
        (storage / 'leftover').write_text('x')
        report = self.assert_clean()
        for path in RETIRED_SAMBA_PATHS:
            with self.subTest(path=path):
                self.assertEqual(mentions(report['notes'], path), [])

    def test_populated_plain_directory_at_a_bind_mount_base_is_a_blocker(self):
        self.host.mountpoints.discard('/mnt/ssd')
        self.assert_blocked_by('/mnt/ssd')

    # Docker

    def test_pi_named_containers_are_blockers(self):
        for name in ('deniz-cloud-api-1', 'markets-relay-relay-1',
                     'deniz-dr-mongo-restore-1733200000', 'deniz-dr-redis-seed-1733200000'):
            with self.subTest(container=name):
                self.host.containers.append(f'{name} ')
                try:
                    self.assert_blocked_by(name)
                finally:
                    self.host.containers.pop()

    def test_containers_in_pi_compose_projects_are_blockers(self):
        for project in ('deniz-cloud', 'markets-relay', 'nutrition-api'):
            with self.subTest(project=project):
                self.host.containers.append(f'renamed-worker {project}')
                try:
                    self.assert_blocked_by('renamed-worker')
                finally:
                    self.host.containers.pop()

    def test_pi_networks_are_blockers(self):
        for name in ('deniz-cloud_default', 'markets-relay_default'):
            with self.subTest(network=name):
                self.host.networks.append(name)
                try:
                    self.assert_blocked_by(name)
                finally:
                    self.host.networks.pop()

    def test_pi_volumes_are_blockers(self):
        for name in ('deniz-cloud_postgres', 'markets-relay_cache'):
            with self.subTest(volume=name):
                self.host.volumes.append(name)
                try:
                    self.assert_blocked_by(name)
                finally:
                    self.host.volumes.pop()

    def test_forge_containers_networks_and_volumes_are_not_blockers(self):
        self.host.containers += ['forge-deploy-123 forge-deploy', 'forge-sandbox ']
        self.host.networks.append('forge-apps_internal')
        self.host.volumes.append('forge-registry')
        self.assert_clean()

    def test_unusable_docker_is_a_blocker(self):
        self.host.docker_broken = True
        report = self.probe()
        self.assertTrue([b for b in report['blockers'] if 'docker' in b.lower()], report['blockers'])

    def test_each_failing_docker_listing_is_a_blocker(self):
        # `docker info` still answers: only the one inventory command fails.
        for listing in ('containers', 'networks', 'volumes'):
            with self.subTest(listing=listing):
                self.host.docker_failing = {listing}
                try:
                    report = self.probe()
                    self.assertNotEqual(report['blockers'], [], f'a failing {listing} listing went unnoticed')
                finally:
                    self.host.docker_failing = set()

    def test_empty_docker_inventory_is_not_a_blocker(self):
        self.host.containers = []
        self.host.networks = []
        self.host.volumes = []
        self.assert_clean()

    def test_each_empty_docker_listing_alone_is_not_a_blocker(self):
        for listing in ('containers', 'networks', 'volumes'):
            with self.subTest(listing=listing):
                saved = getattr(self.host, listing)
                setattr(self.host, listing, [])
                try:
                    self.assert_clean()
                finally:
                    setattr(self.host, listing, saved)

    # Ports

    def assert_port_blocked(self, port, address):
        self.host.listening.append(address)
        report = self.probe()
        self.host.listening.pop()
        pattern = re.compile(rf'(?<!\d){port}(?!\d)')
        self.assertTrue([b for b in report['blockers'] if pattern.search(b)], f'{address}: {report["blockers"]}')

    def test_each_pi_port_listening_is_a_blocker(self):
        for port in COLLIDING_PORTS:
            with self.subTest(port=port):
                self.assert_port_blocked(port, f'0.0.0.0:{port}')

    def test_a_pi_port_is_a_blocker_on_any_listening_address(self):
        for address in ('127.0.0.1:5433', '[::]:5433', '*:5433', '100.101.185.49:5433'):
            with self.subTest(address=address):
                self.assert_port_blocked(5433, address)

    def test_other_ports_are_not_blockers(self):
        self.host.listening += ['0.0.0.0:443', '0.0.0.0:4010', '0.0.0.0:30010', '0.0.0.0:4450',
                                '[::]:13001', '127.0.0.1:5432', '0.0.0.0:27017', '0.0.0.0:6379']
        self.assert_clean()

    def test_smb_port_listening_is_not_a_blocker(self):
        self.host.listening += ['0.0.0.0:445', '[::]:445', '0.0.0.0:139']
        self.assert_clean()

    # Packages

    def test_missing_runtime_package_is_a_blocker(self):
        for package in RUNTIME_PACKAGES:
            with self.subTest(package=package):
                installed = self.host.installed.pop(package)
                try:
                    self.assert_blocked_by(package)
                finally:
                    self.host.installed[package] = installed

    def test_runtime_package_older_than_recorded_is_a_blocker(self):
        self.host.installed['docker-ce'] = '5:26.1.4-1~ubuntu.24.04~noble'
        self.assert_blocked_by('docker-ce')

    def test_runtime_package_with_a_lower_epoch_is_older(self):
        self.host.installed['docker-ce-cli'] = '28.0.0-1~ubuntu.24.04~noble'
        self.assert_blocked_by('docker-ce-cli')

    def test_runtime_prerelease_of_the_recorded_version_is_older(self):
        self.host.installed['tailscale'] = '1.76.1~rc1'
        self.assert_blocked_by('tailscale')

    def test_runtime_package_not_recorded_is_a_blocker(self):
        for package in RUNTIME_PACKAGES:
            with self.subTest(package=package):
                recorded = self.host.recorded.pop(package)
                try:
                    self.assert_blocked_by(package)
                finally:
                    self.host.recorded[package] = recorded

    def test_newer_runtime_package_is_only_a_note(self):
        self.host.installed['tailscale'] = '1.78.0'
        report = self.assert_clean()
        self.assertTrue(mentions(report['notes'], 'tailscale'), report['notes'])

    def test_runtime_versions_compare_numerically_not_as_text(self):
        self.host.installed['cloudflared'] = '2024.10.0'
        report = self.assert_clean()
        self.assertTrue(mentions(report['notes'], 'cloudflared'), report['notes'])

    def test_newer_additive_package_is_only_a_note(self):
        for package, newer in (('fuse3', '3.14.0-5build2'), ('restic', '0.17.3-1')):
            with self.subTest(package=package):
                self.host.installed[package] = newer
                try:
                    report = self.assert_clean()
                    self.assertTrue(mentions(report['notes'], package), report['notes'])
                finally:
                    del self.host.installed[package]

    def test_additive_packages_recorded_but_not_installed_are_not_blockers(self):
        for package in ADDITIVE_PACKAGES:
            self.assertNotIn(package, self.host.installed)
            self.assertIn(package, self.host.recorded)
        self.assert_clean()

    def test_additive_package_at_the_recorded_version_is_not_a_blocker(self):
        for package in ADDITIVE_PACKAGES:
            self.host.installed[package] = self.host.recorded[package]
        self.assert_clean()

    def test_additive_package_not_recorded_is_only_a_note(self):
        for package in ADDITIVE_PACKAGES:
            with self.subTest(package=package):
                recorded = self.host.recorded.pop(package)
                try:
                    report = self.assert_clean()
                    self.assertTrue(mentions(report['notes'], package), report['notes'])
                finally:
                    self.host.recorded[package] = recorded

    # A package removed with its configuration left (`rc`) is not installed.

    def test_runtime_package_in_rc_state_is_a_blocker(self):
        for package in RUNTIME_PACKAGES:
            with self.subTest(package=package):
                version = self.host.installed.pop(package)
                self.host.config_remaining[package] = version
                try:
                    self.assert_blocked_by(package)
                finally:
                    del self.host.config_remaining[package]
                    self.host.installed[package] = version

    def test_runtime_package_in_rc_state_reports_as_if_absent(self):
        version = self.host.installed.pop('docker-ce')
        absent = self.probe()
        self.host.config_remaining['docker-ce'] = version
        self.assertEqual(self.probe(), absent)

    def test_additive_package_in_rc_state_reports_as_if_absent(self):
        for package, newer in (('fuse3', '3.14.0-5build2'), ('restic', '0.17.3-1')):
            with self.subTest(package=package):
                self.assertNotIn(package, self.host.installed)
                absent = self.probe()
                self.host.config_remaining[package] = newer
                try:
                    report = self.probe()
                finally:
                    del self.host.config_remaining[package]
                self.assertEqual(report, absent)

    def test_additive_package_in_rc_state_at_an_older_version_is_not_a_blocker(self):
        self.host.config_remaining['restic'] = '0.15.0-1'
        self.assert_clean()

    def test_additive_package_installed_but_not_recorded_is_only_a_note(self):
        del self.host.recorded['fuse3']
        self.host.installed['fuse3'] = '3.14.0-5build1'
        report = self.assert_clean()
        self.assertTrue(mentions(report['notes'], 'fuse3'), report['notes'])

    # Retired Samba packages: never a blocker and never a note, whatever their state

    def assert_samba_packages_ignored(self):
        report = self.assert_clean()
        for package in RETIRED_SAMBA_PACKAGES:
            with self.subTest(package=package):
                self.assertEqual(mentions(report['notes'], package), [], report['notes'])

    def test_retired_samba_packages_recorded_but_not_installed_are_ignored(self):
        self.host.recorded.update(RETIRED_SAMBA_PACKAGES)
        self.assert_samba_packages_ignored()

    def test_retired_samba_packages_older_than_recorded_are_ignored(self):
        self.host.recorded.update(RETIRED_SAMBA_PACKAGES)
        self.host.installed.update({
            'samba': '2:4.19.4+dfsg-4ubuntu9', 'samba-common-bin': '2:4.19.4+dfsg-4ubuntu9',
            'samba-vfs-modules': '2:4.19.4+dfsg-4ubuntu9', 'smbclient': '1:4.19.5+dfsg-4ubuntu9',
            'cifs-utils': '2:6.14-1build1', 'nftables': '1.0.9-1build1~rc1',
        })
        self.assert_samba_packages_ignored()

    def test_retired_samba_packages_newer_than_recorded_are_ignored(self):
        self.host.recorded.update(RETIRED_SAMBA_PACKAGES)
        self.host.installed.update({
            'samba': '2:4.19.6+dfsg-4ubuntu9', 'samba-common-bin': '2:4.19.6+dfsg-4ubuntu9',
            'samba-vfs-modules': '2:4.20.0+dfsg-1', 'smbclient': '3:4.19.5+dfsg-4ubuntu9',
            'cifs-utils': '2:7.1-1', 'nftables': '1.1.0-1',
        })
        self.assert_samba_packages_ignored()

    def test_retired_samba_packages_installed_but_not_recorded_are_ignored(self):
        self.host.installed.update(RETIRED_SAMBA_PACKAGES)
        self.assert_samba_packages_ignored()

    def test_retired_samba_packages_neither_recorded_nor_installed_are_ignored(self):
        for package in RETIRED_SAMBA_PACKAGES:
            self.assertNotIn(package, self.host.recorded)
            self.assertNotIn(package, self.host.installed)
        self.assert_samba_packages_ignored()

    def test_host_still_carrying_samba_reports_only_its_real_blocker(self):
        self.host.recorded.update(RETIRED_SAMBA_PACKAGES)
        self.host.installed.update({'samba': '2:4.19.4+dfsg-4ubuntu9', 'smbclient': '2:4.19.5+dfsg-4ubuntu9'})
        self.host.listening += ['0.0.0.0:445', '[::]:445']
        share = self.host.path('/etc/samba/deniz-cloud-personal')
        share.mkdir(parents=True)
        (share / 'deniz.conf').write_text('[deniz]\n')
        self.host.path('/etc/samba/deniz-cloud-storage.conf').write_text('[storage]\n')
        self.host.listening.append('0.0.0.0:6380')
        report = self.probe()
        self.assertEqual(len(report['blockers']), 1, report['blockers'])
        self.assertTrue(re.search(r'(?<!\d)6380(?!\d)', report['blockers'][0]), report['blockers'])
        everything = report['blockers'] + report['notes']
        self.assertEqual([m for m in everything if re.search(r'samba|smbclient|cifs|nftables|(?<!\d)445(?!\d)', m)],
                         [], everything)

    # DR units

    def assert_pi_dr_instances_blocked(self, state):
        units = [f'deniz-dr-{template}@pi.{kind}' for template in DR_TEMPLATES for kind in ('timer', 'service')]
        getattr(self.host, state).update(units)
        report = self.probe()
        for unit in units:
            with self.subTest(unit=unit, state=state):
                self.assert_blocked_by(unit, report)

    def test_enabled_pi_dr_instances_are_blockers(self):
        self.assert_pi_dr_instances_blocked('enabled')

    def test_active_pi_dr_instances_are_blockers(self):
        self.assert_pi_dr_instances_blocked('active')

    def test_external_export_timer_is_a_blocker(self):
        for state in ('enabled', 'active'):
            with self.subTest(state=state):
                units = getattr(self.host, state)
                units.add('deniz-dr-external-export.timer')
                try:
                    self.assert_blocked_by('deniz-dr-external-export.timer')
                finally:
                    units.discard('deniz-dr-external-export.timer')

    def test_forge_dr_instances_are_not_blockers(self):
        for template in DR_TEMPLATES:
            for unit in (f'deniz-dr-{template}@forge.timer', f'deniz-dr-{template}@forge.service'):
                self.host.enabled.add(unit)
                self.host.active.add(unit)
        self.assert_clean()

    # One pass, read only

    def test_independent_problems_are_all_reported_in_one_run(self):
        self.host.active.discard('forge-caddy.service')
        self.host.listening.append('0.0.0.0:5433')
        self.host.path('/opt/markets-relay').mkdir(parents=True)
        self.host.path('/opt/markets-relay/compose.yml').write_text('x')
        self.host.volumes.append('deniz-cloud_redis')
        self.host.installed['docker-ce'] = '5:26.1.4-1~ubuntu.24.04~noble'
        self.host.enabled.add('deniz-dr-backup@pi.timer')
        report = self.probe()
        for token in ('forge-caddy', '5433', '/opt/markets-relay', 'deniz-cloud_redis', 'docker-ce',
                      'deniz-dr-backup@pi.timer'):
            self.assert_blocked_by(token, report)

    def test_probe_changes_nothing(self):
        for root in PI_ROOTS[:4]:
            self.host.path(root).mkdir(parents=True)
            (self.host.path(root) / 'data').write_text('x')
        self.host.containers.append('deniz-cloud-api-1 deniz-cloud')
        self.host.enabled.add('deniz-dr-heartbeat@pi.timer')
        self.host.installed['tailscale'] = '1.76.0'
        before = self.host.snapshot()
        self.probe()
        self.assertEqual(self.host.snapshot(), before)
        commands = self.host.log.read_text().splitlines()
        self.assertTrue(commands, 'the probe consulted none of the stubbed host commands')
        for line in commands:
            words = line.split()
            if words[0] == 'systemctl':
                verb = next(word for word in words[1:] if not word.startswith('-'))
                self.assertIn(verb, READ_ONLY_SYSTEMCTL, line)
            elif words[0] == 'docker':
                verbs = [word for word in words[1:] if not word.startswith('-')]
                self.assertTrue(any(tuple(verbs[:len(v)]) == v for v in READ_ONLY_DOCKER), line)
            elif words[0] == 'dpkg':
                self.assertEqual(words[1], '--compare-versions', line)


if __name__ == '__main__':
    unittest.main()
