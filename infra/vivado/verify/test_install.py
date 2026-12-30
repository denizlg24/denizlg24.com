"""What must hold when a Vivado release is replaced, checked from the outside.

An audit hook sees every rename, delete and write the script makes. That gives a copy of
the disk before each one (power loss), and a place to raise from (SIGTERM, I/O errors).
The states are checked in parallel processes.
"""
from collections import namedtuple
from concurrent.futures import ProcessPoolExecutor
import contextlib
import errno
import functools
import importlib.machinery
import importlib.util
import io
import multiprocessing
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import unittest
import warnings
from unittest.mock import patch

GIB = 1024 ** 3
real_run = subprocess.run
RELEASE_GIB = 61
IN_USE, OTHER, OLDEST, NEXT = '2026.1', '2025.2', '2024.1', '2027.1'
DEVICES = 'Artix-7 FPGAs,Install Devices for Kria SOMs and Starter Kits'
WRITES = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC
CHANGES = {'os.rename', 'os.remove', 'os.rmdir', 'os.mkdir', 'os.symlink', 'os.link', 'os.truncate'}
Usage = namedtuple('Usage', 'total used free')

on_change = None


def audit(event, args):
    global on_change
    if on_change is None:
        return
    if event == 'open':
        if isinstance(args[0], int) or not (args[2] or 0) & WRITES:
            return
    elif event not in CHANGES:
        return
    callback, on_change = on_change, None
    try:
        callback(event, args)
    finally:
        on_change = callback


sys.addaudithook(audit)


@contextlib.contextmanager
def watching(callback):
    global on_change
    before, on_change = on_change, callback
    try:
        yield
    finally:
        on_change = before


@functools.cache
def compiled(path):
    return compile(path.read_text(), str(path), 'exec')


def load(name):
    path = Path(__file__).resolve().parents[1] / name
    loader = importlib.machinery.SourceFileLoader(name, str(path))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(name, loader))
    exec(compiled(path), module.__dict__)
    return module


def write(path, text, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    path.chmod(mode)


def make_release(tools, version, label):
    release = tools / version
    write(release / 'Vivado/bin/vivado', f'vivado {version} {label}', 0o755)
    write(release / 'Vivado/data/parts/devices.txt', label)
    write(release / 'settings64.sh', f'{version} {label}')
    if not (release / 'latest').is_symlink():
        (release / 'latest').symlink_to('Vivado')
    write(tools / '.xinstall' / version / 'install.log', f'{version} {label}')


def tree(root):
    found = {}
    for path in sorted(root.rglob('*')):
        name = str(path.relative_to(root))
        if path.is_symlink():
            found[name] = ('link', os.readlink(path))
        elif path.is_dir():
            found[name] = ('dir',)
        else:
            text = path.read_text()
            found[name] = ('file', text.strip() if name in ('.ready', '.held') else text,
                           oct(path.stat().st_mode & 0o777))
    return found


def part(found, version):
    """The entries of one release, both its directory and its .xinstall record."""
    roots = (version, f'.xinstall/{version}')
    return {k: v for k, v in found.items() if any(k == r or k.startswith(r + '/') for r in roots)}


def tree_of(found, root):
    """The entries below one directory, named from there."""
    return {k[len(root) + 1:]: v for k, v in found.items() if k.startswith(root + '/')}


def take(root):
    """Everything below root, with modes and times."""
    files = {}
    for path in sorted(root.rglob('*')):
        name, stat = str(path.relative_to(root)), path.lstat()
        if path.is_symlink():
            files[name] = ('link', os.readlink(path), 0, 0)
        elif path.is_dir():
            files[name] = ('dir', b'', stat.st_mode & 0o777, stat.st_mtime_ns)
        else:
            files[name] = ('file', path.read_bytes(), stat.st_mode & 0o777, stat.st_mtime_ns)
    return files


def put(root, files):
    root.mkdir()
    for name, (kind, content, mode, _) in files.items():
        path = root / name
        if kind == 'link':
            path.symlink_to(content)
        elif kind == 'dir':
            path.mkdir()
        else:
            path.write_bytes(content)
            path.chmod(mode)
    for name, (kind, _, mode, when) in reversed(files.items()):
        if kind != 'link':
            os.utime(root / name, ns=(when, when))
        if kind == 'dir':
            (root / name).chmod(mode)


class Boom(Exception):
    pass


class World:
    """One host's disk, with the script pointed at it and its outside calls faked."""

    def __init__(self, root, free=200 * GIB):
        self.root = root
        self.script = load('install')
        s = self.script
        self.tools = root / 'opt/vivado'
        setup = root / 'setup'
        s.TOOLS, s.READY, s.HELD = self.tools, self.tools / '.ready', self.tools / '.held'
        s.SETUP, s.HOME = setup, setup / 'home'
        s.TOKEN = s.HOME / '.Xilinx/wi_authentication_key'
        s.CACHE, s.UNPACKED = setup / 'downloads', setup / 'unpacked'
        s.LICENSES = root / 'licenses'
        self.free = free
        self.calls = []
        self.commands = []
        self.verified = False
        self.unpacked = True
        self.installed = 'full'
        self.code = 0
        self.at = {}
        self.moment = lambda label: None

    def fill(self, ready=IN_USE):
        s = self.script
        for d in (self.tools, s.CACHE, s.LICENSES, s.HOME):
            d.mkdir(parents=True)
        self.prepare()
        make_release(self.tools, IN_USE, 'old')
        make_release(self.tools, OTHER, 'other')
        write(self.tools / 'xic/keep.txt', 'xic')
        write(self.tools / 'Downloads/keep.bin', 'download')
        if ready:
            write(s.READY, ready + '\n')
        return self

    def prepare(self):
        """The steps before a run: `unpack` and signing in. A run uses both up."""
        write(self.script.UNPACKED / 'xsetup', '#!/bin/sh\n', 0o755)
        write(self.script.TOKEN, 'token')

    def releases(self):
        return sum(1 for d in self.tools.iterdir() if d.is_dir() and (d / 'Vivado').exists())

    def disk_usage(self, path):
        if Path(path).is_relative_to(self.tools):
            free = self.free + (self.at_start - self.releases()) * RELEASE_GIB * GIB
        else:
            free = 900 * GIB
        return Usage(1000 * GIB, 1000 * GIB - free, free)

    def size(self, path):
        path = Path(path)
        return RELEASE_GIB * GIB if (path / 'Vivado').exists() else 0

    def fake(self, name, action=lambda *a: None):
        def called(*args):
            with watching(None):
                self.calls.append(name)
                self.moment(f'{name} starts')
                if name in self.at:
                    self.at[name]()
                result = action(*args)
                self.moment(f'{name} ends')
                return result
        return called

    def install(self, version):
        def action(command):
            self.commands.append(command)
            if self.installed != 'nothing':
                write(self.tools / version / 'Vivado/data/parts/devices.txt', 'new')
                write(self.tools / '.xinstall' / version / 'install.log', 'half')
                self.moment('installer half way')
            if self.installed == 'full':
                make_release(self.tools, version, 'new')
            return self.code
        return action

    def verify(self, version):
        self.verified = True

    def patched(self, version=IN_USE):
        self.at_start = self.releases()
        s, stack = self.script, contextlib.ExitStack()
        for name in ('configure', 'drain', 'refuse_open_sessions', 'check_station'):
            stack.enter_context(patch.object(s, name, self.fake(name)))
        stack.enter_context(patch.object(s, 'stream', self.fake('stream', self.install(version))))
        stack.enter_context(patch.object(s, 'verify', self.fake('verify', self.verify)))
        stack.enter_context(patch.object(s, 'container', lambda *o: ['container', *map(str, o)]))
        stack.enter_context(patch.object(s, 'size', self.size))
        stack.enter_context(patch.object(s.shutil, 'disk_usage', self.disk_usage))
        stack.enter_context(patch.object(s.sp, 'run', self.command))
        stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        stack.enter_context(contextlib.redirect_stderr(io.StringIO()))
        return stack

    def command(self, command, *args, **kwargs):
        self.commands.append(command)
        return subprocess.CompletedProcess(command, 0, '', '')

    def run(self, version=IN_USE, replace=True, on=None):
        self.prepare()
        if not self.unpacked:
            (self.script.UNPACKED / 'xsetup').unlink()
        with self.patched(version), watching(on):
            self.script.run(version, DEVICES, replace)

    def restore(self, on=None):
        with self.patched(), watching(on):
            self.script.restore()

    def main(self, *args):
        """The command itself. A lock it waits for, instead of refusing, ends in a TimeoutError."""
        def late(*_):
            raise TimeoutError('still waiting after 10 s')
        if args[0] == 'run':
            self.prepare()
        handlers = {s: signal.getsignal(s) for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP, signal.SIGALRM)}
        signal.signal(signal.SIGALRM, late)
        signal.alarm(10)
        try:
            with self.patched(args[1] if args[0] == 'run' else IN_USE), \
                    patch.object(sys, 'argv', ['install', *args]):
                self.script.main()
        finally:
            signal.alarm(0)
            for number, handler in handlers.items():
                signal.signal(number, handler)

    def reboot(self):
        """What the queue's service does when it starts."""
        s = self.script
        if s.HELD.exists() and (self.tools / s.HELD.read_text().strip() / 'Vivado/bin/vivado').exists():
            s.HELD.rename(s.READY)

    def tree(self):
        return tree(self.tools)


class State(namedtuple('State', 'moment files free old')):
    """A host's whole disk at one moment, kept in memory so that it can go to a worker."""


def distinct(states):
    """Moments that leave the same disk behave the same, so each disk is checked once, for all of them."""
    disks = {}
    for state in states:
        key = (state.free, repr(sorted((k, v[:3]) for k, v in state.files.items())), repr(sorted(state.old.items())))
        disks.setdefault(key, []).append(state)
    return [same[0]._replace(moment=' = '.join(s.moment for s in same)) for same in disks.values()]


pool = None


def workers():
    global pool
    if pool is None:
        pool = ProcessPoolExecutor(min(6, os.cpu_count()), multiprocessing.get_context('spawn'))
        unittest.addModuleCleanup(pool.shutdown)
    return pool


def work(cls, check, items):
    """In a worker: the wrong outcomes of each item, and what its check returned."""
    results = []
    for item in items:
        test = cls()
        test.setUp()
        try:
            value = getattr(test, check)(*item)
        finally:
            test.doCleanups()
        results.append((test.outcomes, value))
    return results


class InstallTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name).resolve()
        self.count = 0
        self.outcomes = {}

    def tearDown(self):
        if self.outcomes:
            self.fail(''.join(f'\n\n{len(moments)} x {outcome}\n  after: ' + '\n         '.join(moments)
                              for outcome, moments in self.outcomes.items()))

    @contextlib.contextmanager
    def case(self, **where):
        """Like subTest, but moments with the same wrong outcome are reported together."""
        try:
            yield
        except (Exception, SystemExit) as e:
            outcome = f'{type(e).__name__}: {e}'.replace(str(self.tmp), '')
            outcome = re.sub(r'/world-\d+', '', outcome)
            self.outcomes.setdefault(outcome, []).append(', '.join(f'{k}={v}' for k, v in where.items()))

    def spread(self, check, items):
        """Calls check(*item) for every item, in parallel processes, and returns what they return."""
        items = list(items)
        self.assertTrue(items)
        n = min(len(items), 2 * os.cpu_count())
        jobs = [workers().submit(work, type(self), check.__name__, items[i::n]) for i in range(n)]
        results = [None] * len(items)
        for i, job in enumerate(jobs):
            results[i::n] = job.result()
        for outcomes, _ in results:
            for outcome, moments in outcomes.items():
                self.outcomes.setdefault(outcome, []).extend(moments)
        return [value for _, value in results]

    def fresh(self):
        self.count += 1
        return self.tmp / f'world-{self.count}'

    def world(self, free=200 * GIB, ready=IN_USE, without=()):
        w = World(self.fresh(), free).fill(ready)
        for name in without:
            shutil.rmtree(w.tools / name)
        self.old = w.tree()
        return w

    def only_release(self, free):
        return self.world(free, without=(OTHER, f'.xinstall/{OTHER}'))

    def start(self, state):
        """A host whose disk is as it was in `state`."""
        self.old = state.old
        w = World(self.fresh(), state.free)
        put(w.root, state.files)
        return w

    def replaced(self, version=IN_USE):
        """The tree after `version` was replaced: as before, with the new copy in its place."""
        root = self.fresh()
        make_release(root, version, 'new')
        new = part(tree(root), version)
        kept = {k: v for k, v in self.old.items() if k not in part(self.old, version)}
        return {**kept, **new, '.ready': ('file', version, '0o644')}

    def without(self, *versions, ready=False):
        gone = set().union(*(part(self.old, v) for v in versions))
        return {k: v for k, v in self.old.items() if k not in gone and (ready or k != '.ready')}

    def same(self, w, expected, note=''):
        actual = w.tree()
        # The mode of .ready is not part of the contract.
        strip = lambda t: {k: v[:2] if k == '.ready' else v for k, v in t.items()}
        actual, expected = strip(actual), strip(expected)
        lines = [f'  {k}: expected {expected.get(k)}, found {actual.get(k)}'
                 for k in sorted(actual.keys() | expected.keys()) if actual.get(k) != expected.get(k)]
        if lines:
            self.fail('\n'.join([f'wrong files in TOOLS {note}', *lines[:14]]))

    def assert_old_in_use(self, w):
        """The release in use is whole and usable; a failed copy of another version may remain."""
        now = w.tree()
        self.assertEqual(now.get('.ready', ('', None))[1], IN_USE)
        self.assertNotIn('.held', now)
        self.assertEqual(part(now, IN_USE), part(self.old, IN_USE))
        self.assertEqual([k for k in now if k.endswith('.previous')], [])

    def crashes(self, w, version=IN_USE, replace=True, action=None, name=''):
        """Every state the disk goes through."""
        states = []

        def keep(label, torn=None):
            files = take(w.root)
            if torn:
                files[torn] = ('file', b'', 0o644, 0)
            states.append(State(f'{name}{len(states)}: {label}'.replace(str(w.root), ''), files, w.free, self.old))

        def before(event, args):
            keep(f'before {event} {[str(a) for a in args[:2]]}')
            if event == 'open' and Path(args[0]).is_relative_to(w.root):
                keep(f'during the write of {args[0]}', str(Path(args[0]).relative_to(w.root)))

        w.moment = keep
        try:
            if action:
                action(before)
            else:
                w.run(version, replace, on=before)
        except SystemExit:
            pass
        w.moment = lambda label: None
        keep('at the end')
        return distinct(states)

    def refused(self, w, **options):
        with self.assertRaises(SystemExit) as caught:
            w.run(**options)
        self.assertNotIn(caught.exception.code, (None, 0))


def stop():
    raise SystemExit(143)


class ReplaceSameVersionTest(InstallTest):
    def test_success_leaves_only_the_new_copy_in_use(self):
        w = self.world()
        w.run()
        self.same(w, self.replaced())
        self.assertEqual([c for c in w.calls if c in ('stream', 'verify')][-1], 'verify')

    def test_exactly_enough_room_keeps_the_old_copy(self):
        w = self.world(free=75 * GIB)
        w.code = 1
        self.refused(w)
        self.same(w, self.old)

    def test_old_copy_is_aside_whole_during_install_and_verify(self):
        w = self.world()
        seen = []

        def look():
            now = w.tree()
            seen.append(1)
            self.assertNotIn('.ready', now)
            self.assertNotIn('.held', now)
            aside = tree(w.tools / f'{IN_USE}.previous')
            for name, entry in tree_of(self.old, IN_USE).items():
                self.assertEqual(aside.get(name), entry, name)
            record = tree_of(self.old, f'.xinstall/{IN_USE}')
            self.assertTrue(any(tree_of(now, d) == record for d, entry in now.items() if entry == ('dir',)),
                            'the installer record of the old copy is nowhere')

        w.at = {'stream': look, 'verify': look}
        w.run()
        self.assertGreaterEqual(len(seen), 2)

    def test_installer_starts_without_the_old_copy_in_its_place(self):
        w = self.world()
        w.at = {'stream': lambda: self.assertEqual(part(w.tree(), IN_USE), {})}
        w.run()

    def test_queue_is_never_open_or_held_while_the_old_copy_is_aside(self):
        for code in (0, 1):
            w = self.world()
            w.code = code
            new = part(self.replaced(), IN_USE)
            for state in self.crashes(w):
                now = self.start(state).tree()
                aside = any(k.endswith('.previous') for k in now)
                new_in_use = now.get('.ready', ('', ''))[1] == IN_USE and part(now, IN_USE) == new
                with self.case(code=code, moment=state.moment):
                    if aside and not new_in_use:
                        self.assertNotIn('.held', now)
                        self.assertNotEqual(now.get('.ready', ('', ''))[1], IN_USE)

    def test_failed_installer_brings_the_old_copy_back(self):
        for code, installed in ((1, 'full'), (1, 'half'), (1, 'nothing'), (0, 'half'), (0, 'nothing'), (-15, 'half')):
            with self.case(code=code, installed=installed):
                w = self.world()
                w.code, w.installed = code, installed
                self.refused(w)
                self.same(w, self.old)

    def test_failed_verify_brings_the_old_copy_back(self):
        w = self.world()
        w.at = {'verify': lambda: sys.exit('the design did not build')}
        self.refused(w)
        self.same(w, self.old)

    def test_any_exception_in_a_step_brings_the_old_copy_back(self):
        steps = ('refuse_open_sessions', 'check_station', 'configure', 'drain', 'stream', 'verify')
        for step in steps:
            for error in (SystemExit(143), KeyboardInterrupt(), OSError(errno.EIO, 'I/O'), Boom()):
                with self.case(step=step, error=repr(error)):
                    w = self.world()

                    def fail():
                        raise error
                    w.at = {step: fail}
                    try:
                        w.run()
                    except (type(error), SystemExit):
                        pass
                    else:
                        self.fail('the error was swallowed')
                    self.assertIn(step, w.calls)
                    self.same(w, self.old)

    def changes(self, only, code=0, after=None):
        """How many changes a run makes to the disk."""
        w, seen = self.world(), []
        w.code = code
        count = lambda event, args: seen.append(1) if (not only or event == only) and (
            not after or after in w.calls) else None
        with contextlib.suppress(SystemExit):
            w.run(on=count)
        return len(seen)

    def test_stop_or_io_error_at_every_change_to_the_disk(self):
        self.spread(self.check_interrupted, [
            (kind, only, n) for kind, only in (('stop', None), ('I/O', 'os.rename'))
            for n in range(self.changes(only))])

    def check_interrupted(self, kind, only, n):
        error = SystemExit(143) if kind == 'stop' else OSError(errno.EIO, 'I/O')
        w = self.world()
        new = self.replaced()
        seen, hit = 0, None

        def before(event, args):
            nonlocal seen, hit
            if only and event != only:
                return
            seen += 1
            if seen == n + 1:
                hit = (f'{n}: {event} {args[0]}'.replace(str(w.root), ''),
                       w.tree().get('.ready', ('', ''))[1] == IN_USE and w.verified)
                raise error
        try:
            w.run(on=before)
        except BaseException as e:
            if e is not error and not isinstance(e, SystemExit):
                raise
        self.assertIsNotNone(hit)
        with self.case(error=kind, before=hit[0]):
            if hit[1]:
                w.restore()
                self.same(w, new, 'after restore')
            else:
                self.same(w, self.old)

    def test_stop_during_the_roll_back_can_be_restored(self):
        self.spread(self.check_stopped_roll_back,
                    [(n,) for n in range(self.changes(None, code=1, after='stream'))])

    def check_stopped_roll_back(self, n):
        w = self.world()
        w.code = 1
        seen, hit = 0, None

        def before(event, args):
            nonlocal seen, hit
            if 'stream' in w.calls:
                seen += 1
                if seen == n + 1:
                    hit = f'{n}: {event} {args[0]}'.replace(str(w.root), '')
                    raise SystemExit(143)
        with self.assertRaises(SystemExit):
            w.run(on=before)
        self.assertIsNotNone(hit)
        with self.case(before=hit):
            w.reboot()
            w.restore()
            self.same(w, self.old)

    def test_old_copy_without_an_installer_record_comes_back(self):
        w = self.world(without=(f'.xinstall/{IN_USE}',))
        w.code = 1
        self.refused(w)
        self.same(w, self.old)
        w.code = 0
        w.run()
        self.same(w, self.replaced())

    def test_same_version_without_replace_is_refused(self):
        for free in (200 * GIB, 20 * GIB):
            with self.case(free=free // GIB):
                w = self.world(free)
                self.refused(w, replace=False)
                self.same(w, self.old)
                self.assertNotIn('stream', w.calls)


class PowerLossTest(InstallTest):
    def expected(self, w):
        """The new copy stays once .ready names it; before that the old one comes back."""
        now, new = w.tree(), self.replaced()
        in_use = now.get('.ready', ('', ''))[1] == IN_USE and part(now, IN_USE) == part(new, IN_USE)
        return new if in_use else self.old

    def scenarios(self):
        states = []
        for name, code, installed, without in (
                ('success, ', 0, 'full', ()), ('failed, ', 1, 'half', ()), ('no binary, ', 0, 'half', ()),
                ('success without a record, ', 0, 'full', (f'.xinstall/{IN_USE}',)),
                ('failed without a record, ', 1, 'half', (f'.xinstall/{IN_USE}',))):
            w = self.world(without=without)
            w.code, w.installed = code, installed
            states += self.crashes(w, name=name)
        return [(state,) for state in distinct(states)]

    def test_restore_after_power_loss_at_every_moment(self):
        self.spread(self.check_restore, self.scenarios())

    def check_restore(self, state):
        for reboot in (True, False):
            with self.case(moment=state.moment, reboot=reboot):
                w = self.start(state)
                expected = self.expected(w)
                if reboot:
                    w.reboot()
                w.restore()
                self.same(w, expected)
                w.restore()
                self.same(w, expected, 'after a second restore')

    def test_the_queue_never_opens_on_a_bad_copy_after_a_reboot(self):
        self.spread(self.check_reboot, self.scenarios())

    def check_reboot(self, state):
        with self.case(moment=state.moment):
            w = self.start(state)
            w.reboot()
            if w.tree().get('.ready', ('', ''))[1] == IN_USE:
                self.assertIn(part(w.tree(), IN_USE), (part(self.old, IN_USE), part(self.replaced(), IN_USE)))

    def test_power_loss_during_restore(self):
        found = {}
        for states in self.spread(self.crash_restore, self.scenarios()):
            for expected, state in states:
                found.setdefault(repr(expected), (expected, []))[1].append(state)
        self.spread(self.check_second_restore, [
            (expected, state) for expected, states in found.values() for state in distinct(states)])

    def crash_restore(self, state):
        w = self.start(state)
        expected = self.expected(w)
        w.reboot()
        first = state.moment.split(' = ')[0]
        return [(expected, second) for second in self.crashes(w, action=w.restore, name=f'{first}, then ')]

    def check_second_restore(self, expected, state):
        with self.case(moment=state.moment):
            w = self.start(state)
            w.reboot()
            w.restore()
            self.same(w, expected)

    def test_next_install_after_power_loss_keeps_the_old_copy_safe(self):
        self.spread(self.check_next_install, self.scenarios())

    def check_next_install(self, state):
        expected = self.expected(self.start(state))
        with self.case(moment=state.moment, then='fails'):
            w = self.start(state)
            w.reboot()
            w.code = 1
            self.refused(w)
            self.same(w, expected)
        with self.case(moment=state.moment, then='succeeds'):
            w = self.start(state)
            w.reboot()
            w.run()
            self.same(w, self.replaced())

    def test_a_refused_run_after_power_loss_has_already_recovered(self):
        self.spread(self.check_refused_run, self.scenarios())

    def check_refused_run(self, state):
        expected = self.expected(self.start(state))
        for why in ('no replace', 'open session', 'bad station', 'nothing unpacked'):
            with self.case(moment=state.moment, refused=why):
                w = self.start(state)
                w.reboot()
                w.at = {'open session': {'refuse_open_sessions': stop},
                        'bad station': {'check_station': stop}}.get(why, {})
                w.unpacked = why != 'nothing unpacked'
                self.refused(w, replace=why != 'no replace')
                self.assertNotIn('stream', w.calls)
                self.same(w, expected)

    def test_recovery_makes_the_room_for_the_next_install(self):
        # 80 GiB were free. The half-installed copy took 61 of them.
        w = self.world(80 * GIB)
        for state in self.crashes(w):
            if 'installer half way' in state.moment or 'stream ends' in state.moment:
                with self.case(moment=state.moment):
                    w = self.start(state)
                    w.free, w.code = 19 * GIB, 1
                    w.reboot()
                    self.refused(w)
                    self.same(w, self.old)

    def test_next_install_of_another_version_after_power_loss(self):
        self.spread(self.check_next_version, self.scenarios())

    def check_next_version(self, state):
        expected = self.expected(self.start(state))
        for code in (0, 1):
            with self.case(moment=state.moment, then='fails' if code else 'succeeds'):
                w = self.start(state)
                w.reboot()
                w.code = code
                if code:
                    self.refused(w, version=NEXT)
                else:
                    w.run(NEXT)
                now, release = w.tree(), part(expected, IN_USE)
                ready = now.get('.ready', ('', None))[1]
                whole = 'whole' if part(now, IN_USE) == release else \
                    'the wrong copy or damaged' if part(now, IN_USE) else 'gone'
                known = {*self.old, *self.replaced(), *part(self.replaced(NEXT), NEXT), '.xinstall'}
                self.assertEqual((f'{IN_USE} is {whole}', f'.ready names {ready}', [k for k in now if k not in known]),
                                 (f'{IN_USE} is whole', f'.ready names {IN_USE if code else NEXT}', []))

    def test_restore_with_nothing_to_restore_changes_nothing(self):
        for ready in (IN_USE, None):
            with self.case(ready=ready):
                w = self.world(ready=ready)
                w.restore()
                self.same(w, self.old)
        w = self.world()
        shutil.rmtree(w.tools)
        w.tools.mkdir()
        w.restore()
        self.assertEqual(w.tree(), {})


class LittleRoomTest(InstallTest):
    LITTLE = 75 * GIB - 1

    def test_the_only_release_is_deleted_before_the_download(self):
        for version in (IN_USE, NEXT):
            for free in (self.LITTLE, 20 * GIB):
                with self.case(version=version, free=free / GIB):
                    w = self.only_release(free)
                    w.at = {'stream': lambda: self.same(w, self.without(IN_USE), 'at the download')}
                    w.run(version)
                    new = self.replaced(version)
                    if version != IN_USE:
                        new = {k: v for k, v in new.items() if k not in part(self.old, IN_USE)}
                    self.same(w, new)

    def aged(self, free):
        """Two unused releases, the older one also being older on the disk."""
        w = World(self.fresh(), free).fill()
        make_release(w.tools, OLDEST, 'oldest')
        for age, version in enumerate((IN_USE, OTHER, OLDEST)):
            for path in (w.tools / version, w.tools / '.xinstall' / version):
                for p in (*path.rglob('*'), path):
                    when = 1_790_000_000 - age * 10_000_000
                    os.utime(p, (when, when), follow_symlinks=False)
        self.old = w.tree()
        return w

    def test_unused_releases_go_first_and_only_as_many_as_needed(self):
        # Each release gives back 61 GiB and an install needs 75.
        for free, gone in ((14 * GIB, (OLDEST,)), (14 * GIB - 1, (OLDEST, OTHER)), (0, (OLDEST, OTHER))):
            for version in (IN_USE, NEXT):
                for code in (0, 1):
                    with self.case(version=version, free=free / GIB, code=code):
                        w = self.aged(free)
                        w.code = code

                        def look():
                            now = w.tree()
                            left = [v for v in (OLDEST, OTHER) if part(now, v)]
                            self.assertEqual(left, [v for v in (OLDEST, OTHER) if v not in gone], 'unused releases left')
                            old = tree_of(now, IN_USE if version == NEXT else f'{IN_USE}.previous')
                            self.assertEqual({k: old.get(k) for k in tree_of(self.old, IN_USE)},
                                             tree_of(self.old, IN_USE), 'the release in use')
                        w.at = {'stream': look}
                        if code == 0:
                            w.run(version)
                            new = self.replaced(version)
                            self.same(w, {k: v for k, v in new.items() if not any(k in part(self.old, g) for g in gone)})
                        else:
                            self.refused(w, version=version)
                            self.assert_old_in_use(w)
                            if version == IN_USE:
                                self.same(w, self.without(*gone, ready=True))

    def test_the_release_in_use_goes_too_if_the_unused_ones_are_not_enough(self):
        for version in (IN_USE, NEXT):
            for code in (0, 1):
                with self.case(version=version, code=code):
                    w = self.world(14 * GIB - 1)
                    w.code = code
                    w.at = {'stream': lambda: self.same(w, self.without(IN_USE, OTHER), 'at the download')}
                    if code == 0:
                        w.run(version)
                        self.assertEqual(w.tree()['.ready'][1], version)
                    else:
                        self.refused(w, version=version)
                        self.assertNotIn('.ready', w.tree())
                        self.assertNotIn('.held', w.tree())

    def test_failure_after_the_delete_leaves_no_release_in_use(self):
        for version in (IN_USE, NEXT):
            for code, installed, at in ((1, 'half', {}), (0, 'nothing', {}), (0, 'full', {'verify': stop})):
                with self.case(version=version, code=code, installed=installed):
                    w = self.only_release(20 * GIB)
                    w.code, w.installed, w.at = code, installed, at
                    self.refused(w, version=version)
                    now = w.tree()
                    self.assertNotIn('.ready', now)
                    self.assertNotIn('.held', now)
                    self.assertFalse(any(k.endswith('.previous') for k in now))
                    self.assertIn('xic/keep.txt', now)
                    self.assertIn('Downloads/keep.bin', now)
                    if version != IN_USE:
                        self.assertEqual(part(now, IN_USE), {})

    def test_failed_check_does_not_cost_any_release(self):
        for version in (IN_USE, NEXT):
            for step in ('refuse_open_sessions', 'check_station', 'configure', 'drain'):
                with self.case(version=version, step=step):
                    w = self.world(20 * GIB)
                    w.at = {step: stop}
                    self.refused(w, version=version)
                    self.assertIn(step, w.calls)
                    self.same(w, self.old)

    def test_without_replace_it_is_refused_before_anything_changes(self):
        for free in (self.LITTLE, 20 * GIB, 0):
            with self.case(free=free / GIB):
                w = self.world(free)
                self.refused(w, version=NEXT, replace=False)
                self.same(w, self.old)
                self.assertNotIn('stream', w.calls)

    def test_power_loss_never_opens_the_queue_on_a_damaged_copy(self):
        items = []
        for version in (IN_USE, NEXT):
            for code in (0, 1):
                w = self.only_release(20 * GIB)
                w.code = code
                items += [(version, code, state) for state in self.crashes(w, version)]
        self.spread(self.check_damaged, items)

    def check_damaged(self, version, code, state):
        w = self.start(state)
        new = self.replaced(version)
        with self.case(version=version, code=code, moment=state.moment):
            for step in (w.reboot, w.restore, w.restore):
                step()
                now = w.tree()
                in_use = now.get('.ready', ('', ''))[1]
                if in_use == version and code == 0:
                    self.assertIn(part(now, version), (part(new, version), part(self.old, version)))
                elif in_use:
                    self.assertEqual(part(now, in_use), part(self.old, in_use))

    def test_power_loss_after_deleting_an_unused_release_keeps_the_one_in_use(self):
        items = []
        for version in (IN_USE, NEXT):
            w = self.world(20 * GIB)
            items += [(version, state) for state in self.crashes(w, version)]
        self.spread(self.check_unused_deleted, items)

    def check_unused_deleted(self, version, state):
        with self.case(version=version, moment=state.moment):
            w = self.start(state)
            now, new = w.tree(), part(self.replaced(version), version)
            done = now.get('.ready', ('', ''))[1] == version and part(now, version) == new
            w.reboot()
            w.restore()
            if done:
                # With two whole releases, `.held` may still give the queue back to the other one.
                self.assertEqual(part(w.tree(), version), new)
                if w.tree()['.ready'][1] != version:
                    self.assert_old_in_use(w)
            else:
                self.assert_old_in_use(w)


class AnotherVersionTest(InstallTest):
    def test_both_exist_after_success_and_the_new_one_is_in_use(self):
        for replace in (True, False):
            for free in (200 * GIB, 75 * GIB):
                with self.case(replace=replace, free=free // GIB):
                    w = self.world(free)
                    w.run(NEXT, replace)
                    self.same(w, self.replaced(NEXT))

    def test_queue_is_held_for_the_release_in_use_during_the_install(self):
        w = self.world()

        def look():
            now = w.tree()
            self.assertNotIn('.ready', now)
            self.assertEqual(now['.held'][1], IN_USE)
            self.assertEqual(part(now, IN_USE), part(self.old, IN_USE))
        w.at = {'stream': look, 'verify': look}
        w.run(NEXT, False)

    def assert_nothing_lost(self, w):
        self.assert_old_in_use(w)
        now = w.tree()
        for k, v in self.old.items():
            if k != '.ready':
                self.assertEqual(now.get(k), v, k)

    def test_failure_leaves_the_release_in_use_and_a_rerun_works(self):
        for replace in (True, False):
            for code, installed, at in ((1, 'half', {}), (0, 'nothing', {}), (0, 'full', {'verify': stop}),
                                        (0, 'full', {'stream': stop}), (0, 'full', {'drain': stop})):
                with self.case(replace=replace, code=code, installed=installed, at=list(at)):
                    w = self.world()
                    w.code, w.installed, w.at = code, installed, at
                    self.refused(w, version=NEXT, replace=replace)
                    self.assert_nothing_lost(w)
                    w.code, w.installed, w.at = 0, 'full', {}
                    w.run(NEXT, replace)
                    self.same(w, self.replaced(NEXT))

    def test_restore_after_power_loss_opens_a_whole_release(self):
        self.spread(self.check_restore, [(state,) for state in self.crashes(self.world(), NEXT)])

    def check_restore(self, state):
        with self.case(moment=state.moment):
            w = self.start(state)
            w.reboot()
            w.restore()
            if w.tree().get('.ready', ('', ''))[1] == NEXT:
                self.same(w, self.replaced(NEXT))
            else:
                self.assert_nothing_lost(w)


class CommandLineTest(InstallTest):
    def setUp(self):
        super().setUp()
        # The command keeps its lock until the process ends, and here the process goes on.
        warnings.filterwarnings('ignore', r'unclosed file .*\.lock', ResourceWarning)

    RESTORE = '''
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from test_install import World
try:
    World(Path(sys.argv[2])).main('restore')
except SystemExit as e:
    print('done' if e.code in (None, 0) else 'refused')
else:
    print('done')
'''

    def half_way(self):
        return next(s for s in self.crashes(self.world()) if 'installer half way' in s.moment)

    def rest(self, w):
        """Everything outside TOOLS, but for the lock itself."""
        return {k: v[:3] for k, v in take(w.root).items()
                if not k.startswith('opt/vivado/') and k not in ('setup', 'setup/.lock')}

    def restore_elsewhere(self, w):
        """`install restore` in another process."""
        done = real_run([sys.executable, '-B', '-c', self.RESTORE, str(Path(__file__).parent), str(w.root)],
                        stdin=subprocess.DEVNULL, capture_output=True, text=True)
        self.assertEqual(done.stderr, '')
        return done.stdout.strip()

    def test_restore_does_what_restore_does_and_nothing_else(self):
        w = self.start(self.half_way())
        before = self.rest(w)
        w.main('restore')
        self.same(w, self.old)
        self.assertEqual(self.rest(w), before)
        self.assertEqual((w.calls, w.commands), ([], []))
        w.main('restore')
        self.same(w, self.old, 'after a second restore')

    def test_restore_with_nothing_to_restore_changes_nothing(self):
        w = self.world()
        before = self.rest(w)
        w.main('restore')
        self.same(w, self.old)
        self.assertEqual(self.rest(w), before)
        self.assertEqual((w.calls, w.commands), ([], []))

    def test_restore_is_refused_while_an_install_holds_the_lock(self):
        for version in (IN_USE, NEXT):
            with self.case(version=version):
                w = self.world()
                answers = []

                def look():
                    before = self.rest(w), w.tree()
                    answers.append(self.restore_elsewhere(w))
                    self.assertEqual((self.rest(w), w.tree()), before)
                w.at = {'configure': look, 'stream': look, 'verify': look}
                w.main('run', version, '--devices', DEVICES, '--replace')
                self.assertGreaterEqual(len(answers), 3)
                self.assertEqual(set(answers), {'refused'})
                self.same(w, self.replaced(version))

    def test_a_lock_file_nobody_holds_does_not_stop_restore(self):
        w = self.start(self.half_way())
        write(w.script.SETUP / '.lock', '')
        self.assertEqual(self.restore_elsewhere(w), 'done')
        self.same(w, self.old)

    def test_sigterm_during_a_run_brings_the_old_copy_back(self):
        for step in ('stream', 'verify'):
            with self.case(step=step):
                w = self.world()
                w.at = {step: lambda: os.kill(os.getpid(), signal.SIGTERM)}
                with self.assertRaises(SystemExit):
                    w.main('run', IN_USE, '--devices', DEVICES, '--replace')
                self.same(w, self.old)


class SequenceTest(InstallTest):
    def test_failure_then_power_loss_then_success_then_a_new_version(self):
        w = self.world()
        w.code = 1
        self.refused(w)
        w.code = 0
        half = self.start(next(s for s in self.crashes(w) if 'half way' in s.moment))
        half.reboot()
        half.restore()
        self.same(half, self.old)
        half.run()
        self.same(half, self.replaced())
        self.old = half.tree()
        half.run(NEXT, False)
        self.same(half, self.replaced(NEXT))


if __name__ == '__main__':
    unittest.main()
