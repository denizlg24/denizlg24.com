import unittest

from scripts.ci.select_checks import select


class SelectChecksTest(unittest.TestCase):
    def test_python_only(self):
        self.assertEqual(
            select(["apps/macros-vision/service.py"]),
            {"build": False, "full_js": False, "macros_db": False, "macros_vision": True, "email_classifier": False, "sandbox_runtime": False, "envoy_cli": False, "ssh_server": False, "picron": False, "workflow_lint": False, "docker_prune": False, "speech": False},
        )

    def test_database_and_javascript(self):
        checks = select(["apps/macros/db/schema/definitions.ts"])
        self.assertTrue(checks["build"])
        self.assertFalse(checks["full_js"])
        self.assertTrue(checks["macros_db"])
        self.assertFalse(checks["macros_vision"])

    def test_bun_lockfile_skips_python_and_rust(self):
        checks = select(["bun.lock"])
        self.assertTrue(checks["build"])
        self.assertFalse(checks["full_js"])
        self.assertTrue(checks["macros_db"])
        self.assertFalse(checks["macros_vision"])
        self.assertFalse(checks["email_classifier"])
        self.assertFalse(checks["sandbox_runtime"])
        self.assertFalse(checks["envoy_cli"])
        self.assertFalse(checks["ssh_server"])
        self.assertFalse(checks["workflow_lint"])

    def test_root_manifest_runs_full_javascript(self):
        checks = select(["package.json"])
        self.assertTrue(checks["full_js"])

    def test_non_javascript_apps_use_their_own_checks(self):
        cases = {
            "apps/email-classifier/main.py": "email_classifier",
            "apps/ssh-server/main.go": "ssh_server",
            "apps/sandbox/runtime/sandbox-file.py": "sandbox_runtime",
            "apps/sandbox/runtime.Dockerfile": "sandbox_runtime",
        }
        for path, expected in cases.items():
            with self.subTest(path=path):
                checks = select([path])
                self.assertTrue(checks[expected])
                self.assertFalse(checks["build"])
                self.assertEqual(sum(checks.values()), 1)

    def test_ci_workflow_change_runs_all(self):
        self.assertTrue(all(select([".github/workflows/ci.yml"]).values()))

    def test_workflow_change_lints_workflows(self):
        checks = select([".github/workflows/release-cloud.yml"])
        self.assertTrue(checks["workflow_lint"])
        self.assertFalse(checks["build"])

    def test_ci_script_runs_its_own_tests_only(self):
        self.assertFalse(any(select(["scripts/ci/select_checks.py"]).values()))

    def test_root_script_runs_full_javascript(self):
        checks = select(["scripts/clean-next-dev-types.mjs"])
        self.assertTrue(checks["build"])
        self.assertTrue(checks["full_js"])

    def test_dependency_and_dockerfile_changes_verify_prunes(self):
        for path in ("bun.lock", "apps/web/package.json", "apps/stockwatcher/Dockerfile.worker", ".dockerignore"):
            self.assertTrue(select([path])["docker_prune"], path)
        self.assertFalse(select(["apps/web/app/page.tsx"])["docker_prune"])

    def test_picron_is_off_by_default(self):
        self.assertIn("picron", select([]))
        self.assertFalse(select([])["picron"])
        self.assertFalse(select(["apps/web/app/page.tsx"])["picron"])

    def test_picron_paths_run_picron_only_among_build_checks(self):
        for path in ("apps/picron/internal/server/api.go", "apps/picron/go.mod", "apps/picron/cmd/picron/main.go"):
            with self.subTest(path=path):
                checks = select([path])
                self.assertTrue(checks["picron"])
                self.assertFalse(checks["build"])
                self.assertFalse(checks["full_js"])
                self.assertFalse(checks["ssh_server"])

    def test_picron_markdown_runs_none(self):
        self.assertFalse(any(select(["apps/picron/README.md"]).values()))
        self.assertFalse(any(select(["apps/picron/AGENTS.md"]).values()))

    def test_ci_workflow_change_runs_picron(self):
        self.assertTrue(select([".github/workflows/ci.yml"])["picron"])

    def test_ssh_server_does_not_run_picron(self):
        checks = select(["apps/ssh-server/main.go"])
        self.assertTrue(checks["ssh_server"])
        self.assertFalse(checks["picron"])
        self.assertEqual([key for key, value in checks.items() if value], ["ssh_server"])

    def test_picron_and_ssh_server_together_run_both(self):
        checks = select(["apps/picron/internal/server/api.go", "apps/ssh-server/main.go"])
        self.assertTrue(checks["picron"])
        self.assertTrue(checks["ssh_server"])
        self.assertFalse(checks["build"])

    def test_docs_only_runs_none(self):
        self.assertFalse(any(select(["docs/guide.md"]).values()))
        self.assertFalse(any(select(["apps/ssh-server/README.md"]).values()))
        self.assertFalse(any(select(["apps/macros-mobile/AGENTS.md"]).values()))


    def test_speech_service_runs_its_own_check(self):
        for path in (
            "apps/speech/src/speech/app.py",
            "apps/speech/tests/test_text.py",
            "apps/speech/pyproject.toml",
            "apps/speech/uv.lock",
        ):
            with self.subTest(path=path):
                checks = select([path])
                self.assertTrue(checks["speech"])
                self.assertFalse(checks["build"])

    def test_speech_is_off_by_default(self):
        for path in ("apps/web/app/page.tsx", "apps/macros-vision/service.py", "bun.lock"):
            with self.subTest(path=path):
                self.assertIs(select([path])["speech"], False)

    def test_speech_markdown_runs_none(self):
        self.assertFalse(any(select(["apps/speech/AGENTS.md"]).values()))
        self.assertFalse(any(select(["apps/speech/README.md"]).values()))

    def test_ci_workflow_change_runs_speech(self):
        checks = select([".github/workflows/ci.yml"])
        self.assertTrue(checks["speech"])
        self.assertTrue(checks["build"])

    def test_platform_infra_runs_full_javascript_only(self):
        for path in (
            "infra/platform/groups.yaml",
            "infra/platform/groups.json",
            "infra/platform/nested/deeper/values.yaml",
            "infra/platform/Makefile",
        ):
            with self.subTest(path=path):
                checks = select([path])
                self.assertEqual({key for key, value in checks.items() if value}, {"build", "full_js"})

    def test_platform_infra_markdown_runs_none(self):
        for path in ("infra/platform/README.md", "infra/platform/nested/notes.md"):
            with self.subTest(path=path):
                self.assertFalse(any(select([path]).values()))

    def test_platform_infra_markdown_does_not_suppress_a_sibling_file(self):
        for paths in (
            ["infra/platform/README.md", "infra/platform/groups.yaml"],
            ["infra/platform/groups.yaml", "infra/platform/README.md"],
        ):
            with self.subTest(paths=paths):
                checks = select(paths)
                self.assertEqual({key for key, value in checks.items() if value}, {"build", "full_js"})

    def test_other_infra_and_lookalike_paths_run_none(self):
        for path in (
            "infra/dr/lib/mongo-verifier.sh",
            "infra/compose/docker-compose.pi.yml",
            "infra/platform-notes.txt",
            "infra/platform.yaml",
            "infra/platforms/groups.yaml",
            "infra/dr/platform/groups.yaml",
        ):
            with self.subTest(path=path):
                self.assertFalse(any(select([path]).values()))

    def test_platform_infra_adds_to_the_checks_of_other_paths(self):
        for paths in (
            ["infra/platform/groups.yaml", "apps/picron/main.go"],
            ["apps/picron/main.go", "infra/platform/groups.yaml"],
        ):
            with self.subTest(paths=paths):
                checks = select(paths)
                self.assertEqual({key for key, value in checks.items() if value}, {"build", "full_js", "picron"})


if __name__ == "__main__":
    unittest.main()
