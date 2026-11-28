#!/usr/bin/env python3
"""Check retained release evidence offline. Never fetch, dispatch, or deploy."""

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys


REPO = 'Xuaps/independent-circuit-editor'
WORKFLOW = '.github/workflows/delivery.yml'
REF = 'refs/heads/main'
RECEIPT_KEYS = {'schema', 'repo', 'workflow', 'ref', 'event', 'runId', 'runAttempt',
                'sourceSha', 'manifestSha', 'gates'}
GREEN = {'verify': 'success', 'deploy': 'success', 'hostedSmoke': 'success'}
MANIFEST = 'build-manifest.json'


class Blocked(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Blocked(reason)


def is_hex(value, width):
    return type(value) is str and re.fullmatch(rf'[0-9a-f]{{{width}}}', value) is not None


def sha(data):
    return hashlib.sha256(data).hexdigest()


def checked_path(value):
    """Check existing path components without following a symlink."""
    path = Path(value).absolute()
    require('..' not in path.parts, 'unsafe-local-path')
    item = Path(path.anchor)
    for part in path.parts[1:]:
        item /= part
        require(not stat.S_ISLNK(item.lstat().st_mode), 'linked-local-path')
    return path


def read_regular(path, maximum):
    path = checked_path(path)
    require(stat.S_ISREG(path.lstat().st_mode), 'unexpected-file-type')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as file:
        mode = os.fstat(file.fileno())
        require(stat.S_ISREG(mode.st_mode) and mode.st_size <= maximum, 'unexpected-file-size')
        data = file.read(maximum + 1)
    require(len(data) <= maximum, 'unexpected-file-size')
    return data


def document(raw, reason):
    def unique(pairs):
        result = dict(pairs)
        require(len(result) == len(pairs), reason)
        return result
    try:
        obj = json.loads(raw.decode('utf-8'), object_pairs_hook=unique)
    except (ValueError, RecursionError):
        raise Blocked(reason) from None
    require(type(obj) is dict, reason)
    return obj


def check_receipt(raw, trusted_digest, source, run_id, attempt):
    require(is_hex(trusted_digest, 64) and is_hex(source, 40), 'trusted-identities-required')
    require(sha(raw) == trusted_digest, 'receipt-digest')
    receipt = document(raw, 'receipt-schema')
    require(receipt.keys() == RECEIPT_KEYS and type(receipt['schema']) is int
            and receipt['schema'] == 1, 'receipt-schema')
    require((receipt['repo'], receipt['workflow'], receipt['ref'], receipt['event'])
            == (REPO, WORKFLOW, REF, 'push'), 'receipt-origin')
    require(receipt['gates'] == GREEN, 'receipt-not-green')
    require(receipt['sourceSha'] == source, 'source-identity')
    for key, expected in (('runId', run_id), ('runAttempt', attempt)):
        require(type(expected) is type(receipt[key]) is int and expected > 0
                and receipt[key] == expected, 'run-identity')
    require(is_hex(receipt['manifestSha'], 64), 'manifest-identity')
    return receipt


def safe_entry(name):
    return type(name) is str and name != MANIFEST and len(name) <= 256 and all(
        re.fullmatch(r'[a-zA-Z0-9_-][a-zA-Z0-9_.-]*', part) for part in name.split('/')
    )


def check_artifact(root, receipt):
    root = checked_path(root)
    require(root.is_dir(), 'artifact-directory')
    raw = read_regular(root / MANIFEST, 256 * 1024)
    require(sha(raw) == receipt['manifestSha'], 'manifest-digest')
    manifest = document(raw, 'manifest-schema')
    require(manifest.keys() == {'schema', 'sourceRevision', 'node', 'files'}
            and type(manifest['schema']) is int and manifest['schema'] == 1, 'manifest-schema')
    require(manifest['sourceRevision'] == receipt['sourceSha'], 'manifest-source')
    require(type(manifest['files']) is list and 0 < len(manifest['files']) <= 128, 'manifest-inventory')
    entries = {}
    for row in manifest['files']:
        require(type(row) is dict and row.keys() == {'path', 'bytes', 'sha256'}, 'manifest-entry')
        name = row['path']
        require(safe_entry(name) and name not in entries, 'manifest-path')
        require(type(row['bytes']) is int and 0 <= row['bytes'] <= 32 * 1024 * 1024
                and is_hex(row['sha256'], 64), 'manifest-entry')
        entries[name] = row
    require('index.html' in entries, 'missing-html-shell')

    expected = set(entries) | {MANIFEST}
    dirs = {str(p) for name in expected for p in PurePosixPath(name).parents if str(p) != '.'}
    require(not (dirs & expected), 'manifest-path-collision')
    found = set()
    pending = [root]
    while pending:
        with os.scandir(pending.pop()) as children:
            for child in children:
                path = Path(child.path)
                relative = path.relative_to(root).as_posix()
                mode = child.stat(follow_symlinks=False).st_mode
                if relative in dirs:
                    require(stat.S_ISDIR(mode), 'artifact-directory-type')
                    pending.append(path)
                else:
                    require(relative in expected and stat.S_ISREG(mode), 'artifact-inventory')
                    found.add(relative)
    require(found == expected, 'artifact-inventory')
    for name, row in entries.items():
        raw = read_regular(root / name, row['bytes'])
        require(len(raw) == row['bytes'] and sha(raw) == row['sha256'], 'artifact-file-digest')
    return len(entries)


def check_ancestry(repo, source, trusted_main, git):
    """Caller must supply a trusted local clone and independently verified main SHA."""
    repo = checked_path(repo)
    require(repo.is_dir(), 'git-repository')
    require(is_hex(source, 40) and is_hex(trusted_main, 40), 'trusted-main-required')
    require(os.path.isabs(git), 'git-tool-unavailable')
    executable = checked_path(git)
    require(stat.S_ISREG(executable.lstat().st_mode) and os.access(executable, os.X_OK), 'git-tool-unavailable')
    env = {'PATH': os.defpath, 'GIT_OPTIONAL_LOCKS': '0', 'GIT_NO_REPLACE_OBJECTS': '1',
           'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull,
           'GIT_ALLOW_PROTOCOL': '', 'GIT_TERMINAL_PROMPT': '0', 'GIT_NO_LAZY_FETCH': '1'}

    def read_git(*args):
        # A trusted native binary can live under a different filename; Git
        # dispatches by argv[0]. Do not invoke a HOME-dependent shell shim.
        return subprocess.run(['git', '--no-pager', '-C', str(repo), *args], executable=executable,
                              env=env, capture_output=True, timeout=10)

    origin = read_git('remote', 'get-url', 'origin')
    require(origin.returncode == 0 and origin.stdout == f'https://github.com/{REPO}.git\n'.encode(), 'git-origin')
    observed = read_git('show-ref', '--verify', '--hash', 'refs/remotes/origin/main')
    require(observed.returncode == 0 and observed.stdout == f'{trusted_main}\n'.encode(), 'trusted-main-mismatch')
    main_kind = read_git('cat-file', '-t', trusted_main)
    require(main_kind.returncode == 0 and main_kind.stdout == b'commit\n', 'trusted-main-not-commit')

    # Legacy grafts can change the parent graph even when replace refs are off.
    common_location = read_git('rev-parse', '--path-format=absolute', '--git-common-dir')
    raw = common_location.stdout.removesuffix(b'\n')
    # Validate bytes before decoding: universal newlines could hide a literal CR.
    require(common_location.returncode == 0 and common_location.stdout == raw + b'\n'
            and not any(c in raw for c in (b'\n', b'\r', b'\x00')), 'git-graft-location-unavailable')
    common = Path(os.fsdecode(raw))
    require(common.is_absolute(), 'git-graft-location-unavailable')
    common = checked_path(common)
    require(common.is_dir(), 'git-graft-location-unavailable')
    # Resolve the directory, not the graft path: even a dangling marker blocks.
    graft = common / 'info' / 'grafts'
    try:
        checked_path(graft.parent)
        graft.lstat()
    except FileNotFoundError:
        pass
    else:
        raise Blocked('git-grafts-present')

    kind = read_git('cat-file', '-t', source)
    require(kind.returncode == 0 and kind.stdout == b'commit\n', 'source-not-available-commit')
    ancestry = read_git('merge-base', '--is-ancestor', source, trusted_main)
    require(ancestry.returncode != 1, 'source-not-main-ancestor')
    require(ancestry.returncode == 0, 'git-ancestry-unavailable')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('receipt', 'artifact', 'repo'):
        parser.add_argument(f'--{name}', required=True, type=Path)
    parser.add_argument('--git', required=True, help='absolute path to a trusted native Git binary')
    for name in ('receipt-sha256', 'source', 'trusted-main'):
        parser.add_argument(f'--{name}', required=True)
    parser.add_argument('--run', required=True, type=int)
    parser.add_argument('--attempt', required=True, type=int)
    args = parser.parse_args(argv)
    try:
        receipt = check_receipt(read_regular(args.receipt, 8192), args.receipt_sha256,
                                args.source, args.run, args.attempt)
        count = check_artifact(args.artifact, receipt)
        check_ancestry(args.repo, args.source, args.trusted_main, args.git)
    except Blocked as error:
        print(f'BLOCKED {error}', file=sys.stderr)
        return 2
    except (OSError, subprocess.SubprocessError):
        print('BLOCKED evidence-unavailable', file=sys.stderr)
        return 2
    print(json.dumps({'status': 'eligible-for-owner-decision', 'sourceSha': args.source,
                      'trustedMainSha': args.trusted_main, 'manifestSha': receipt['manifestSha'],
                      'fileCount': count, 'runId': args.run, 'runAttempt': args.attempt}))
    return 0


if __name__ == '__main__':
    sys.exit(main())
