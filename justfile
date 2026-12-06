# Local stack for the cloud console: the Resource Manager API over a throwaway
# Postgres, seeded with an estate shaped like infra/platform/groups.yaml.
# `just platform-dev --reset` drops the volume and seeds again.
platform-dev *args:
    bun apps/api/scripts/platform-dev.ts {{args}}
