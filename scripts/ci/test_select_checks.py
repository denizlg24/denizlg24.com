import unittest
from itertools import permutations

from scripts.ci.select_checks import select

ALL_CHECKS = {
    "build",
    "full_js",
    "macros_db",
    "macros_vision",
    "email_classifier",
    "sandbox_runtime",
    "envoy_cli",
    "ssh_server",
    "picron",
    "workflow_lint",
    "docker_prune",
    "speech",
    "terraform_provider",
}


def enabled(paths: list[str]) -> set[str]:
    return {name for name, value in select(paths).items() if value}


class SelectChecksTest(unittest.TestCase):
    def test_python_only(self):
        self.assertEqual(
            select(["apps/macros-vision/service.py"]),
            {"build": False, "full_js": False, "macros_db": False, "macros_vision": True, "email_classifier": False, "sandbox_runtime": False, "envoy_cli": False, "ssh_server": False, "picron": False, "workflow_lint": False, "docker_prune": False, "speech": False, "terraform_provider": False},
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

    def test_every_check_is_always_reported(self):
        for paths in (
            [],
            ["docs/guide.md"],
            ["apps/web/app/page.tsx"],
            ["apps/terraform-provider/main.go"],
            [".github/workflows/ci.yml"],
        ):
            with self.subTest(paths=paths):
                self.assertEqual(set(select(paths)), ALL_CHECKS)

    def test_no_changes_run_nothing(self):
        self.assertEqual(select([]), dict.fromkeys(ALL_CHECKS, False))

    def test_terraform_provider_files_run_only_its_check(self):
        for path in (
            "apps/terraform-provider/main.go",
            "apps/terraform-provider/internal/client/client.go",
            "apps/terraform-provider/go.mod",
            "apps/terraform-provider/go.sum",
            "apps/terraform-provider/Makefile",
            "apps/terraform-provider/.goreleaser.yml",
            "apps/terraform-provider/tests/group_test.go",
            "apps/terraform-provider/examples/basic/main.tf",
        ):
            with self.subTest(path=path):
                self.assertEqual(enabled([path]), {"terraform_provider"})

    def test_terraform_contract_sources_run_the_provider_and_the_build(self):
        for path in (
            "packages/schemas/src/platform/common.ts",
            "packages/schemas/src/platform/nested/resource.ts",
            "apps/dz/src/terraform/hcl.ts",
            "apps/dz/src/commands/tofu.ts",
            "apps/api/src/platform/console-routes.ts",
            "apps/api/src/platform/console-routes.integration.test.ts",
            "apps/api/scripts/platform-terraform-e2e.ts",
        ):
            with self.subTest(path=path):
                checks = select([path])
                self.assertIs(checks["terraform_provider"], True)
                self.assertIs(checks["build"], True)
                self.assertIs(checks["full_js"], False)

    def test_tofu_setup_action_runs_the_provider_and_workflow_lint(self):
        for path in (
            ".github/actions/setup-dz-tofu/action.yml",
            ".github/actions/setup-dz-tofu/install-tofu.sh",
        ):
            with self.subTest(path=path):
                self.assertEqual(enabled([path]), {"terraform_provider", "workflow_lint"})

    def test_ci_workflow_change_runs_terraform_provider(self):
        self.assertEqual(enabled([".github/workflows/ci.yml"]), ALL_CHECKS)

    def test_unrelated_paths_do_not_run_terraform_provider(self):
        for path in (
            "apps/dz/src/cli.ts",
            "apps/dz/src/test/tofu.test.ts",
            "apps/dz/package.json",
            "apps/api/src/app.ts",
            "apps/api/package.json",
            "packages/schemas/src/cloud/oauth.ts",
            "packages/schemas/package.json",
            "packages/cloud-core/src/index.ts",
            "packages/cloud-core/src/platform/index.ts",
            "apps/web/app/page.tsx",
            "apps/picron/go.mod",
            "apps/ssh-server/main.go",
            ".github/actions/setup-bun/action.yml",
            ".github/workflows/release-cloud.yml",
            "bun.lock",
            "package.json",
            "scripts/ci/select_checks.py",
        ):
            with self.subTest(path=path):
                self.assertIs(select([path])["terraform_provider"], False)

    def test_paths_that_only_resemble_terraform_sources_do_not_run_it(self):
        for path in (
            "apps/terraform-provider-docs/main.go",
            "packages/schemas/src/platform.ts",
            "packages/schemas/src/platform-legacy/common.ts",
            "apps/dz/src/terraform.ts",
            "apps/dz/src/commands/tofu.test.ts",
            "apps/dz/src/commands/tofu.tsx",
            "apps/dz/src/commands/tofu/plan.ts",
            "apps/api/src/platform.ts",
            "apps/api/scripts/platform-terraform-e2e.test.ts",
            "apps/api/scripts/platform-e2e.ts",
            ".github/actions/setup-dz-tofu-legacy/action.yml",
        ):
            with self.subTest(path=path):
                self.assertIs(select([path])["terraform_provider"], False)

    def test_terraform_markdown_runs_none(self):
        for path in (
            "apps/terraform-provider/README.md",
            "apps/terraform-provider/examples/basic/README.md",
            "packages/schemas/src/platform/README.md",
            "apps/dz/src/terraform/README.md",
            "apps/api/src/platform/AGENTS.md",
            ".github/actions/setup-dz-tofu/README.md",
        ):
            with self.subTest(path=path):
                self.assertEqual(enabled([path]), set())

    def test_markdown_beside_provider_code_does_not_suppress_the_check(self):
        for paths in permutations(["apps/terraform-provider/README.md", "apps/terraform-provider/main.go"]):
            with self.subTest(paths=paths):
                self.assertEqual(enabled(list(paths)), {"terraform_provider"})

    def test_provider_and_other_native_apps_run_the_union(self):
        paths = [
            "apps/terraform-provider/main.go",
            "apps/ssh-server/main.go",
            ".github/actions/setup-dz-tofu/action.yml",
            "docs/guide.md",
        ]
        for order in permutations(paths):
            with self.subTest(order=order):
                self.assertEqual(enabled(list(order)), {"terraform_provider", "ssh_server", "workflow_lint"})

    def test_mixed_change_runs_the_union_of_each_path_in_any_order(self):
        paths = [
            "apps/terraform-provider/internal/provider/group.go",
            "packages/schemas/src/platform/common.ts",
            "apps/macros/db/schema/definitions.ts",
            "apps/speech/uv.lock",
            "package.json",
        ]
        union = set().union(*(enabled([path]) for path in paths))
        self.assertLessEqual({"terraform_provider", "build", "macros_db", "speech", "full_js"}, union)
        for order in permutations(paths):
            with self.subTest(order=order):
                self.assertEqual(enabled(list(order)), union)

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

    def test_workspace_terraform_runs_none(self):
        for path in (
            "apps/web/infra/main.tf",
            "apps/stockwatcher/infra/variables.tf",
            "apps/picron/infra/main.tf",
            "apps/speech/infra/main.tf",
            "apps/terraform-provider/infra/main.tf",
        ):
            with self.subTest(path=path):
                self.assertEqual(enabled([path]), set())

    def test_workspace_terraform_does_not_suppress_other_paths(self):
        for paths in permutations(["apps/web/infra/main.tf", "apps/web/app/page.tsx", "apps/picron/main.go"]):
            with self.subTest(paths=paths):
                self.assertEqual(enabled(list(paths)), {"build", "picron"})

    def test_other_files_in_workspace_infra_count_as_the_app(self):
        for path, expected in {
            "apps/web/infra/workspace.json": {"build"},
            "apps/web/infra/main.tf.json": {"build"},
            "apps/picron/infra/workspace.json": {"picron"},
            "apps/web/infra/README.md": set(),
        }.items():
            with self.subTest(path=path):
                self.assertEqual(enabled([path]), expected)

    def test_terraform_elsewhere_counts_as_its_directory(self):
        for path, expected in {
            "apps/web/main.tf": {"build"},
            "apps/web/infra/modules/site/main.tf": {"build"},
            "apps/web/server/infra/main.tf": {"build"},
            "packages/ui/infra/main.tf": {"build"},
            "apps/terraform-provider/examples/main.tf": {"terraform_provider"},
            "infra/platform/main.tf": {"build", "full_js"},
        }.items():
            with self.subTest(path=path):
                self.assertEqual(enabled([path]), expected)

    def test_suffixed_workspace_terraform_runs_none(self):
        for paths in (
            ["apps/stockwatcher/infra-worker/main.tf"],
            ["apps/web/infra-2/variables.tf"],
            ["apps/picron/infra-eu-west-1/main.tf"],
            ["apps/terraform-provider/infra-x/main.tf"],
            ["apps/web/infra-worker/main.tf", "apps/web/infra-worker/outputs.tf", "apps/web/infra/main.tf"],
        ):
            with self.subTest(paths=paths):
                self.assertEqual(enabled(paths), set())

    def test_suffixed_workspace_terraform_does_not_suppress_other_paths(self):
        for paths in permutations(["apps/web/infra-worker/main.tf", "apps/web/app/page.tsx", "apps/picron/main.go"]):
            with self.subTest(paths=paths):
                self.assertEqual(enabled(list(paths)), {"build", "picron"})

    def test_suffixed_workspace_manifest_counts_like_the_one_in_infra(self):
        for app, expected in {"web": {"build"}, "picron": {"picron"}, "speech": {"speech"}}.items():
            with self.subTest(app=app):
                self.assertEqual(enabled([f"apps/{app}/infra/workspace.json"]), expected)
                self.assertEqual(enabled([f"apps/{app}/infra-worker/workspace.json"]), expected)

    def test_terraform_in_lookalike_directories_counts_as_its_directory(self):
        for path in (
            "apps/web/infrastructure/main.tf",
            "apps/web/infra_x/main.tf",
            "apps/web/infra-/main.tf",
            "apps/web/infra-Worker/main.tf",
            "apps/web/infra-worker/modules/site/main.tf",
            "apps/web/server/infra-worker/main.tf",
            "packages/ui/infra-x/main.tf",
        ):
            with self.subTest(path=path):
                self.assertEqual(enabled([path]), {"build"})


if __name__ == "__main__":
    unittest.main()
