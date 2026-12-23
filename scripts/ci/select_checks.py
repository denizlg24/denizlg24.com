#!/usr/bin/env python3
"""Select independent CI jobs from NUL-delimited paths supplied by git diff."""

import re
import sys


def select(paths: list[str]) -> dict[str, bool]:
    checks = {
        "build": False,
        "full_js": False,
        "macros_db": False,
        "macros_vision": False,
        "speech": False,
        "email_classifier": False,
        "sandbox_runtime": False,
        "envoy_cli": False,
        "ssh_server": False,
        "picron": False,
        "terraform_provider": False,
        "workflow_lint": False,
        "docker_prune": False,
    }
    for path in paths:
        if path.endswith(".md"):
            continue
        if path.startswith((".github/workflows/", ".github/actions/")):
            checks["workflow_lint"] = True
        name = path.rsplit("/", 1)[-1]
        if (
            path in {"bun.lock", ".dockerignore", "scripts/verify-docker-prune.sh"}
            or name == "package.json"
            or (path.startswith("apps/") and name.startswith("Dockerfile"))
        ):
            checks["docker_prune"] = True
        # The provider mirrors these, and its e2e drives them through the real API.
        if path.startswith((
            ".github/actions/setup-dz-tofu/",
            "apps/api/src/platform/",
            "apps/dz/src/terraform/",
            "packages/schemas/src/platform/",
        )) or path in {"apps/api/scripts/platform-terraform-e2e.ts", "apps/dz/src/commands/tofu.ts"}:
            checks["terraform_provider"] = True
        if path == ".github/workflows/ci.yml":
            for name in (
                "build", "macros_db", "macros_vision", "speech", "email_classifier",
                "sandbox_runtime", "envoy_cli", "ssh_server", "picron", "terraform_provider",
                "docker_prune",
            ):
                checks[name] = True
            checks["full_js"] = True
            continue
        if path == "package.json":
            checks["build"] = True
            checks["full_js"] = True
            checks["macros_db"] = True
            continue
        if path == "bun.lock":
            # turbo diffs the lockfile per workspace, so --affected already
            # narrows this to the packages whose dependencies moved.
            checks["build"] = True
            checks["macros_db"] = True
            continue
        if path.startswith("scripts/ci/"):
            continue
        # terraform.yml formats and plans these; no JavaScript check reads them.
        if re.fullmatch(r"apps/[^/]+/infra(-[a-z0-9-]+)?/[^/]+\.tf", path):
            continue
        if path.startswith("apps/macros-vision/"):
            checks["macros_vision"] = True
        elif path.startswith("apps/speech/"):
            checks["speech"] = True
        elif path.startswith("apps/email-classifier/"):
            checks["email_classifier"] = True
        elif path.startswith("apps/ssh-server/"):
            checks["ssh_server"] = True
        elif path.startswith("apps/picron/"):
            checks["picron"] = True
        elif path.startswith("apps/terraform-provider/"):
            checks["terraform_provider"] = True
        elif path.startswith("apps/sandbox/runtime/") or path == "apps/sandbox/runtime.Dockerfile":
            checks["sandbox_runtime"] = True
        elif path.startswith("apps/envoy-cli/"):
            checks["envoy_cli"] = True
        elif path.startswith("apps/") or path.startswith("packages/"):
            checks["build"] = True

        if path.startswith(("apps/macros/db/", "apps/macros/drizzle/")) or path == "apps/macros/drizzle.config.ts":
            checks["macros_db"] = True
        # packages/schemas tests this manifest, and turbo cannot see that from the path.
        if path.startswith("infra/platform/"):
            checks["build"] = True
            checks["full_js"] = True
        if path.startswith("scripts/") or path in {"turbo.json", "biome.json", "biome.jsonc", "tsconfig.json"}:
            checks["build"] = True
            checks["full_js"] = True
    return checks


if __name__ == "__main__":
    paths = [path.decode() for path in sys.stdin.buffer.read().split(b"\0") if path]
    for name, enabled in select(paths).items():
        print(f"{name}={str(enabled).lower()}")
