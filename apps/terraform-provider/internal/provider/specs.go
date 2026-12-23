package provider

const (
	nameDesc = "Resource name, unique per group and type: ^[a-z][a-z0-9-]{1,62}$."
	siteDesc = "Name of the site this belongs to."
)

func serverProp() propAttr {
	return propAttr{name: "server", json: "server", codec: stringCodec{}, mode: modeOptionalComputed, replace: true,
		desc: `Engine: "shared", or "dedicated:<name>". Only "shared" is provisioned.`}
}

func placementProp() propAttr {
	return propAttr{name: "placement", json: "placement", codec: stringCodec{}, mode: modeOptionalComputed, replace: true,
		oneOf: []string{"platform", "host"}, desc: "Where the engine runs: platform or host."}
}

var siteSpec = &resourceSpec{
	typeName: "deniz_site",
	apiType:  "Deniz.Web/sites",
	desc:     "A deployable site.",
	keys:     []keyAttr{{"name", nameDesc}},
	props: []propAttr{
		{name: "project_slug", json: "projectSlug", codec: stringCodec{}, mode: modeRequired, replace: true, desc: "Slug of the project the site belongs to; created if absent."},
		{name: "repository", json: "repository", mode: modeRequired, desc: "Source repository.", codec: objectCodec{fields: []propAttr{
			{name: "owner", json: "owner", codec: stringCodec{}, mode: modeRequired, desc: "Repository owner."},
			{name: "name", json: "name", codec: stringCodec{}, mode: modeRequired, desc: "Repository name."},
			{name: "production_branch", json: "productionBranch", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Branch deployed to production; main when unset."},
		}}},
		{name: "root_directory", json: "rootDirectory", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Directory of the app inside the repository."},
		{name: "framework", json: "framework", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Framework preset."},
		{name: "builder", json: "builder", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Builder; auto when unset."},
		{name: "runtime", json: "runtime", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Interpreter override."},
		{name: "runtime_version", json: "runtimeVersion", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Pinned runtime version."},
		{name: "install_command", json: "installCommand", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Install command override; detected when unset."},
		{name: "build_command", json: "buildCommand", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Build command override; detected when unset."},
		{name: "start_command", json: "startCommand", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Start command override; detected when unset."},
		{name: "dockerfile_path", json: "dockerfilePath", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Dockerfile path relative to the root directory."},
		{name: "health_path", json: "healthPath", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Health check path; / when unset."},
		{name: "health_timeout_ms", json: "healthTimeoutMs", codec: int64Codec{}, mode: modeOptionalComputed, desc: "Milliseconds a new container has to answer the health check (5000 to 600000); 90000 when unset."},
		{name: "memory_reservation_mb", json: "memoryReservationMb", codec: int64Codec{}, mode: modeOptionalComputed, desc: "Memory reservation in MB; 256 when unset."},
		{name: "memory_limit_mb", json: "memoryLimitMb", codec: int64Codec{}, mode: modeOptionalComputed, desc: "Memory ceiling in MB."},
		{name: "cpu_limit", json: "cpuLimit", codec: float64Codec{}, mode: modeOptionalComputed, desc: "CPU weight."},
		{name: "auto_deploy", json: "autoDeploy", codec: boolCodec{}, mode: modeOptionalComputed, desc: "Deploy on push to the production branch; true when unset."},
		{name: "preview_deploys", json: "previewDeploys", codec: boolCodec{}, mode: modeOptionalComputed, desc: "Deploy previews; true when unset."},
		{name: "production_trigger", json: "productionTrigger", codec: stringCodec{}, mode: modeOptionalComputed, oneOf: []string{"push", "pipeline"}, desc: "What deploys production: push (every push to the production branch) or pipeline (only an explicit deploy); push when unset."},
		{name: "paused_at", json: "pausedAt", codec: stringCodec{}, mode: modeComputed, desc: "When the site was paused; null while running."},
	},
}

var siteSettingsSpec = &resourceSpec{
	typeName:  "deniz_site_settings",
	apiType:   "Deniz.Web/sites/settings",
	desc:      "The environment of a site. Values are plain text or references: @vault(vault/secret), @resource(name).property, or text containing ${@resource(name).property}.",
	keys:      []keyAttr{{"site", siteDesc}},
	fixedLast: "default",
	props: []propAttr{
		{name: "values", json: "values", codec: settingsCodec{}, mode: modeRequired, desc: "Environment variables by name; replaced as a whole."},
	},
}

var siteDomainSpec = &resourceSpec{
	typeName: "deniz_site_domain",
	apiType:  "Deniz.Web/sites/domains",
	desc:     "A hostname served by a site.",
	keys:     []keyAttr{{"site", siteDesc}, {"hostname", "Hostname of the domain."}},
	props: []propAttr{
		{name: "mode", json: "mode", codec: stringCodec{}, mode: modeOptionalComputed, replace: true, desc: "How the hostname is served; chosen from the hostname when unset."},
		{name: "origin", json: "origin", codec: stringCodec{}, mode: modeComputed, desc: "manual or generated."},
		{name: "is_primary", json: "isPrimary", codec: boolCodec{}, mode: modeOptionalComputed, desc: "Whether this is the primary domain. A primary domain is demoted by promoting another."},
		{name: "redirect_to", json: "redirectTo", codec: stringCodec{}, mode: modeOptionalComputed, desc: "Hostname to redirect to; settable once the domain exists."},
		{name: "status", json: "status", codec: stringCodec{}, mode: modeComputed, volatile: true, desc: "pending, verifying, active or failed."},
	},
}

var postgresSpec = &resourceSpec{
	typeName: "deniz_postgres_database",
	apiType:  "Deniz.Data/postgresDatabases",
	desc:     "A Postgres database. Credentials are never exposed; read them through the cloud credentials call.",
	keys:     []keyAttr{{"name", nameDesc}},
	props: []propAttr{
		serverProp(),
		placementProp(),
		{name: "database", json: "database", codec: stringCodec{}, mode: modeComputed, desc: "Name of the database."},
		{name: "username", json: "username", codec: stringCodec{}, mode: modeComputed, desc: "Name of the database user."},
	},
}

var mongoSpec = &resourceSpec{
	typeName: "deniz_mongo_database",
	apiType:  "Deniz.Data/mongoDatabases",
	desc:     "A MongoDB database. Credentials are never exposed; read them through the cloud credentials call.",
	keys:     []keyAttr{{"name", nameDesc}},
	props:    postgresSpec.props,
}

var redisSpec = &resourceSpec{
	typeName: "deniz_redis_cache",
	apiType:  "Deniz.Data/redisCaches",
	desc:     "A Redis cache. Credentials are never exposed; read them through the cloud credentials call.",
	keys:     []keyAttr{{"name", nameDesc}},
	props: []propAttr{
		serverProp(),
		placementProp(),
		{name: "key_prefix", json: "keyPrefix", codec: stringCodec{}, mode: modeComputed, desc: "Prefix every key must carry."},
		{name: "username", json: "username", codec: stringCodec{}, mode: modeComputed, desc: "Name of the Redis user."},
	},
}

var bucketSpec = &resourceSpec{
	typeName: "deniz_bucket",
	apiType:  "Deniz.Storage/buckets",
	desc:     "An S3 bucket, addressed by the slug of the project that owns it. Deleting drops the registration, not the objects.",
	keys:     []keyAttr{{"name", nameDesc}},
	props: []propAttr{
		{name: "bucket", json: "bucket", codec: stringCodec{}, mode: modeRequired, replace: true, desc: "Slug of the project the bucket belongs to."},
	},
}

var meiliIndexSpec = &resourceSpec{
	typeName: "deniz_meili_index",
	apiType:  "Deniz.Search/meiliIndexes",
	desc:     "A Meilisearch key scoped to the indexes of a project.",
	keys:     []keyAttr{{"name", nameDesc}},
	props: []propAttr{
		{name: "index_prefix", json: "indexPrefix", codec: stringCodec{}, mode: modeRequired, replace: true, desc: "Slug of the project whose indexes the key covers."},
		{name: "key_uid", json: "keyUid", codec: stringCodec{}, mode: modeComputed, desc: "Uid of the key, issued by the search daemon."},
	},
}

var schedulerJobSpec = &resourceSpec{
	typeName: "deniz_scheduler_job",
	apiType:  "Deniz.Scheduler/jobs",
	desc:     "A scheduled job in a group. It resolves its URL and headers through the control plane at every run, so a rotated vault secret reaches the next run with nothing to restart.",
	keys:     []keyAttr{{"name", nameDesc}},
	props: []propAttr{
		{name: "schedule", json: "schedule", mode: modeRequired, desc: "When it runs.", codec: objectCodec{fields: []propAttr{
			{name: "expression", json: "expression", codec: stringCodec{}, mode: modeRequired, desc: "Five-field cron: minute hour day-of-month month day-of-week."},
			{name: "time_zone", json: "timeZone", codec: stringCodec{}, mode: modeOptionalComputed, desc: "IANA zone the expression is read in; Europe/Lisbon when unset."},
		}}},
		{name: "target", json: "target", mode: modeRequired, desc: "What it calls. kind is url, site or exec; the fields that do not apply to the kind stay unset.", codec: objectCodec{fields: []propAttr{
			{name: "kind", json: "kind", codec: stringCodec{}, mode: modeRequired, oneOf: []string{"url", "site", "exec"}, desc: "url (off the platform), site (a site in the same group) or exec (a command in a site's container)."},
			{name: "url", json: "url", codec: stringCodec{}, mode: modeOptionalComputed, volatile: true, desc: "kind url: the http(s) URL."},
			{name: "site", json: "site", codec: stringCodec{}, mode: modeOptionalComputed, volatile: true, desc: "kind site or exec: @resource(<site>), a site in the job's own group."},
			{name: "slot", json: "slot", codec: stringCodec{}, mode: modeOptionalComputed, volatile: true, desc: "kind site or exec: production (default) or a custom environment."},
			{name: "path", json: "path", codec: stringCodec{}, mode: modeOptionalComputed, volatile: true, desc: "kind site: request path; / when unset."},
			{name: "method", json: "method", codec: stringCodec{}, mode: modeOptionalComputed, volatile: true, oneOf: []string{"GET", "POST", "PUT", "PATCH", "DELETE"}, desc: "kind url or site: GET for url, POST for site when unset."},
			{name: "headers", json: "headers", codec: settingsCodec{}, mode: modeOptionalComputed, volatile: true, desc: "kind url or site: request headers; each value is plain text or @vault(vault/secret). Sensitive."},
			{name: "body", json: "body", codec: stringCodec{}, mode: modeOptionalComputed, volatile: true, desc: "kind url or site: request body."},
			{name: "command", json: "command", codec: stringListCodec{}, mode: modeOptionalComputed, volatile: true, desc: "kind exec: the argv, or the words joined for /bin/sh -c when shell is true."},
			{name: "shell", json: "shell", codec: boolCodec{}, mode: modeOptionalComputed, volatile: true, desc: "kind exec: run through /bin/sh -c; false when unset."},
		}}},
		{name: "timeout_ms", json: "timeoutMs", codec: int64Codec{}, mode: modeOptionalComputed, desc: "Per-attempt timeout in ms (1000 to 900000); 30000 when unset."},
		{name: "retry", json: "retry", mode: modeOptionalComputed, desc: "Retries within a run; none by default.", codec: objectCodec{fields: []propAttr{
			{name: "attempts", json: "attempts", codec: int64Codec{}, mode: modeOptionalComputed, desc: "Extra attempts (0 to 3); 0 when unset."},
			{name: "backoff_ms", json: "backoffMs", codec: int64Codec{}, mode: modeOptionalComputed, desc: "Wait between attempts in ms (1000 to 600000); 30000 when unset."},
		}}},
		{name: "concurrency", json: "concurrency", codec: stringCodec{}, mode: modeOptionalComputed, oneOf: []string{"skip", "allow"}, desc: "skip never overlaps a run still in flight; skip when unset."},
		{name: "enabled", json: "enabled", codec: boolCodec{}, mode: modeOptionalComputed, desc: "Whether it runs on its schedule; true when unset."},
		{name: "notify", json: "notify", mode: modeOptionalComputed, desc: "When a failure notifies.", codec: objectCodec{fields: []propAttr{
			{name: "after_consecutive_failures", json: "afterConsecutiveFailures", codec: int64Codec{}, mode: modeOptionalComputed, desc: "Consecutive failed runs before one notification (1 to 10); 3 when unset."},
			{name: "on_recovery", json: "onRecovery", codec: boolCodec{}, mode: modeOptionalComputed, desc: "Notify when it succeeds again; false when unset."},
		}}},
		{name: "last_run", json: "lastRun", mode: modeComputed, volatile: true, desc: "The most recent run, as the scheduler reports it.", codec: objectCodec{fields: []propAttr{
			{name: "at", json: "at", codec: stringCodec{}, mode: modeComputed, volatile: true, desc: "When it started."},
			{name: "status", json: "status", codec: stringCodec{}, mode: modeComputed, volatile: true, desc: "success, failed, resolve_failed or skipped."},
			{name: "duration_ms", json: "durationMs", codec: int64Codec{}, mode: modeComputed, volatile: true, desc: "How long it took."},
		}}},
	},
}

var keyVaultSpec = &resourceSpec{
	typeName: "deniz_key_vault",
	apiType:  "Deniz.KeyVault/vaults",
	desc:     "A Key Vault. Vault names are unique across groups.",
	keys:     []keyAttr{{"name", nameDesc}},
	props: []propAttr{
		{name: "soft_delete_retention_days", json: "softDeleteRetentionDays", codec: int64Codec{}, mode: modeOptionalComputed, desc: "Days a deleted secret stays recoverable (1 to 90); 14 when unset."},
		{name: "purge_protection", json: "purgeProtection", codec: boolCodec{}, mode: modeOptionalComputed, desc: "Refuse purging before retention ends; false when unset."},
	},
	updateWithPut: true,
	checkExists:   true,
}
