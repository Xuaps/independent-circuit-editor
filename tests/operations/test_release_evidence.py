import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[2] / 'scripts' / 'check-release-evidence.py'
SPEC = importlib.util.spec_from_file_location('release_evidence', SCRIPT)
e = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(e)
SOURCE = '1' * 40
OTHER = '2' * 40


def dump(data):
    return json.dumps(data, sort_keys=True).encode()


class ReleaseEvidenceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.artifact = self.root / 'ui'
        (self.artifact / 'assets').mkdir(parents=True)
        self.files = {'index.html': b'own synthetic shell', 'assets/app.js': b'own synthetic js'}
        for name, data in self.files.items():
            (self.artifact / name).write_bytes(data)
        self.manifest = {'schema': 1, 'sourceRevision': SOURCE, 'node': 'v22.23.5', 'files': [
            {'path': name, 'bytes': len(data), 'sha256': e.sha(data)}
            for name, data in sorted(self.files.items())]}
        self.receipt = {'schema': 1, 'repo': e.REPO, 'workflow': e.WORKFLOW, 'ref': e.REF,
                        'event': 'push', 'runId': 17, 'runAttempt': 2, 'sourceSha': SOURCE,
                        'gates': e.GREEN}
        self.receipt_path = self.root / 'release-receipt.json'
        self.write_manifest()

    def write_manifest(self):
        raw = dump(self.manifest)
        (self.artifact / e.MANIFEST).write_bytes(raw)
        self.receipt['manifestSha'] = e.sha(raw)
        self.receipt_path.write_bytes(dump(self.receipt))

    def test_exact_receipt_and_files(self):
        r = self.receipt_path.read_bytes()
        self.assertEqual(e.check_receipt(r, e.sha(r), SOURCE, 17, 2), self.receipt)
        self.assertEqual(e.check_artifact(self.artifact, self.receipt), 2)

    def test_receipt_requires_independent_raw_digest(self):
        r = self.receipt_path.read_bytes()
        with self.assertRaisesRegex(e.Blocked, '^trusted-identities-required$'):
            e.check_receipt(r, '', SOURCE, 17, 2)
        with self.assertRaisesRegex(e.Blocked, '^receipt-digest$'):
            e.check_receipt(r + b'\n', e.sha(r), SOURCE, 17, 2)

    def test_wrong_origin_or_nongreen_receipt(self):
        for fields, code in [({'repo': 'other/repo'}, 'receipt-origin'),
                ({'ref': 'refs/heads/topic'}, 'receipt-origin'),
                ({'event': 'workflow_dispatch'}, 'receipt-origin'),
                ({'workflow': '.github/workflows/wrong.yml'}, 'receipt-origin'),
                ({'gates': e.GREEN | {'hostedSmoke': 'skipped'}}, 'receipt-not-green')]:
            with self.subTest(fields=fields):
                r = dump(self.receipt | fields)
                with self.assertRaisesRegex(e.Blocked, f'^{code}$'):
                    e.check_receipt(r, e.sha(r), SOURCE, 17, 2)

    def test_wrong_attempt_or_duplicate_field(self):
        r = self.receipt_path.read_bytes()
        with self.assertRaisesRegex(e.Blocked, '^run-identity$'):
            e.check_receipt(r, e.sha(r), SOURCE, 17, 3)
        r = r[:-1] + b', "runAttempt": 2}'
        with self.assertRaisesRegex(e.Blocked, '^receipt-schema$'):
            e.check_receipt(r, e.sha(r), SOURCE, 17, 2)

    def test_json_equivalent_manifest_drift_fails(self):
        p = self.artifact / e.MANIFEST
        p.write_bytes(p.read_bytes() + b'\n')
        with self.assertRaisesRegex(e.Blocked, '^manifest-digest$'):
            e.check_artifact(self.artifact, self.receipt)

    def test_same_length_shell_drift_fails(self):
        shell = self.artifact / 'index.html'
        shell.write_bytes(b'X' + shell.read_bytes()[1:])
        with self.assertRaisesRegex(e.Blocked, '^artifact-file-digest$'):
            e.check_artifact(self.artifact, self.receipt)

    def test_unexpected_or_linked_artifact_entry_rejected(self):
        extra = self.artifact / 'extra.js'
        extra.write_text('not listed')
        with self.assertRaisesRegex(e.Blocked, '^artifact-inventory$'):
            e.check_artifact(self.artifact, self.receipt)
        extra.unlink()
        shell = self.artifact / 'index.html'
        shell.unlink()
        outside = self.root / 'outside.html'
        outside.write_bytes(self.files['index.html'])
        shell.symlink_to(outside)
        with self.assertRaisesRegex(e.Blocked, '^artifact-inventory$'):
            e.check_artifact(self.artifact, self.receipt)

    def test_path_traversal_rejected_with_matching_manifest_digest(self):
        self.manifest['files'][0]['path'] = '../index.html'
        self.write_manifest()
        with self.assertRaisesRegex(e.Blocked, '^manifest-path$'):
            e.check_artifact(self.artifact, self.receipt)

    def own_git_graph(self, name='fixture.git'):
        git = os.environ.get('ROLLBACK_TEST_GIT') or shutil.which('git')
        self.assertIsNotNone(git, 'set ROLLBACK_TEST_GIT to the trusted native Git executable')
        repo = self.root / name
        env = {'PATH': os.defpath, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull,
               'GIT_ALLOW_PROTOCOL': '', 'GIT_AUTHOR_NAME': 'Synthetic fixture',
               'GIT_AUTHOR_EMAIL': 'fixture@example.invalid', 'GIT_COMMITTER_NAME': 'Synthetic fixture',
               'GIT_COMMITTER_EMAIL': 'fixture@example.invalid'}

        def own_git(*args, stdin=''):
            return subprocess.run(['git', *args], executable=git, env=env, input=stdin,
                                  text=True, capture_output=True, check=True, timeout=10).stdout.strip()

        own_git('init', '--bare', str(repo))
        git_here = lambda *args, stdin='': own_git('-C', str(repo), *args, stdin=stdin)
        git_here('config', 'remote.origin.url', f'https://github.com/{e.REPO}.git')
        tree = git_here('mktree')
        prior = git_here('commit-tree', tree, stdin='own prior\n')
        main = git_here('commit-tree', tree, '-p', prior, stdin='own current\n')
        outside = git_here('commit-tree', tree, stdin='own unrelated\n')
        git_here('update-ref', 'refs/remotes/origin/main', main)
        return git, repo, git_here, prior, main, outside

    def test_git_grafts_cannot_forge_ancestry(self):
        git, repo, _, _, main, outside = self.own_git_graph()
        # The selected source is unrelated in the actual immutable commit graph.
        (repo / 'info').mkdir(exist_ok=True)
        grafts = repo / 'info' / 'grafts'
        grafts.write_text(f'{main} {outside}\n')
        with self.assertRaisesRegex(e.Blocked, '^git-grafts-present$'):
            e.check_ancestry(repo, outside, main, git)
        grafts.unlink()
        grafts.symlink_to(self.root / 'missing-grafts')
        with self.assertRaisesRegex(e.Blocked, '^git-grafts-present$'):
            e.check_ancestry(repo, outside, main, git)

    def test_common_directory_path_cannot_be_newline_normalized(self):
        git, repo, _, _, main, outside = self.own_git_graph('fixture.git\r')
        # A decoy without the final CR must not hide the actual graft file.
        (self.root / 'fixture.git' / 'info').mkdir(parents=True)
        (repo / 'info').mkdir(exist_ok=True)
        (repo / 'info' / 'grafts').write_text(f'{main} {outside}\n')
        with self.assertRaisesRegex(e.Blocked, '^git-graft-location-unavailable$'):
            e.check_ancestry(repo, outside, main, git)

    def test_remote_tracking_ref_must_not_peel_a_tag(self):
        git, repo, git_here, prior, main, _ = self.own_git_graph()
        tag = git_here('mktag', stdin=(f'object {main}\ntype commit\ntag own-fixture\n'
            'tagger Synthetic fixture <fixture@example.invalid> 1700000000 +0000\n\nown tag\n'))
        # Give the input graph the exact malicious loose ref, not main's commit.
        (repo / 'refs' / 'remotes' / 'origin' / 'main').write_text(f'{tag}\n')
        with self.assertRaisesRegex(e.Blocked, '^trusted-main-mismatch$'):
            e.check_ancestry(repo, prior, main, git)
        with self.assertRaisesRegex(e.Blocked, '^trusted-main-not-commit$'):
            e.check_ancestry(repo, prior, tag, git)

    def test_actual_offline_git_ancestry_on_own_synthetic_objects(self):
        git, repo, _, prior, main, outside = self.own_git_graph()
        e.check_ancestry(repo, prior, main, git)
        with self.assertRaisesRegex(e.Blocked, '^source-not-main-ancestor$'):
            e.check_ancestry(repo, outside, main, git)
        with self.assertRaisesRegex(e.Blocked, '^trusted-main-mismatch$'):
            e.check_ancestry(repo, prior, outside, git)

        self.manifest['sourceRevision'] = self.receipt['sourceSha'] = prior
        self.write_manifest()
        argv = ['--receipt', str(self.receipt_path), '--artifact', str(self.artifact), '--repo', str(repo),
                '--git', git, '--source', prior, '--trusted-main', main, '--run', '17', '--attempt', '2',
                '--receipt-sha256', e.sha(self.receipt_path.read_bytes())]
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertEqual(e.main(argv), 0)
        self.assertEqual(json.loads(output.getvalue())['status'], 'eligible-for-owner-decision')
        self.receipt_path.unlink()
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors):
            self.assertEqual(e.main(argv), 2)
        self.assertEqual(errors.getvalue(), 'BLOCKED evidence-unavailable\n')
