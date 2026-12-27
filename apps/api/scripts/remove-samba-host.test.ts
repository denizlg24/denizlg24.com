import { afterEach, describe, expect, it } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { POSIX_GATE1_SUPPORTED } from "./posix-platform";

const SCRIPT = resolve(
  import.meta.dir,
  "../../../infra/scripts/remove-samba-host.sh",
);
const SMB_UNIT = "deniz-cloud-storage-smb.service";
const SAMBA_CONF = "/etc/samba/deniz-cloud-storage.conf";
const SAMBA_PACKAGES = [
  "samba",
  "samba-common",
  "samba-common-bin",
  "samba-vfs-modules",
  "smbclient",
  "cifs-utils",
] as const;

type PackageState = "ii" | "rc" | "un";

// Bash bodies: raw, so backslash escapes reach bash untouched; `\${` keeps
// bash parameter expansions out of template interpolation.
function shell(strings: TemplateStringsArray): string {
  return strings.raw.join("").replaceAll("\\${", "${");
}

interface HostFixture {
  units?: readonly string[];
  accounts?: readonly string[];
  packages?: Readonly<Record<string, PackageState>>;
  sambaConfig?: boolean;
  sambaTools?: boolean;
}

interface Summary {
  mode: string;
  changes: number;
  failures: number;
}

interface Run {
  exitCode: number;
  stdout: string;
  stderr: string;
  would: string[];
  mutations: string[];
  systemctlCalls: string[];
  etcSamba: string;
}

const SYSTEMCTL = shell`#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB_LOG"
sub=""
args=()
props=""
value_only=0
quiet=0
expect_prop=0
for arg in "$@"; do
  if [ "$expect_prop" = 1 ]; then props="$props,$arg"; expect_prop=0; continue; fi
  case "$arg" in
    -p|--property) expect_prop=1 ;;
    -p*) props="$props,\${arg#-p}" ;;
    --property=*) props="$props,\${arg#--property=}" ;;
    --value) value_only=1 ;;
    -q|--quiet) quiet=1 ;;
    -*) ;;
    *) if [ -z "$sub" ]; then sub="$arg"; else args+=("$arg"); fi ;;
  esac
done
if [ "$quiet" = 1 ]; then exec >/dev/null 2>&1; fi
canonical() { case "$1" in *.*) printf '%s' "$1" ;; *) printf '%s.service' "$1" ;; esac; }
present() {
  local unit
  unit="$(canonical "$1")"
  for known in $PRESENT_UNITS; do [ "$known" = "$unit" ] && return 0; done
  return 1
}
matching() {
  local pattern known
  for known in $PRESENT_UNITS; do
    if [ "\${#args[@]}" -eq 0 ]; then printf '%s\n' "$known"; continue; fi
    for pattern in "\${args[@]}"; do
      case "$known" in $pattern|$pattern.service) printf '%s\n' "$known"; break ;; esac
    done
  done
}
case "$sub" in
  stop|disable|mask|unmask|start|restart|reload|enable|kill|daemon-reload|reset-failed|try-restart|reload-or-restart|link|revert|preset)
    printf 'systemctl %s\n' "$*" >> "$MUTATIONS"
    exit 0 ;;
  is-active)
    rc=0
    for unit in "\${args[@]}"; do
      if present "$unit"; then echo active; else echo inactive; rc=3; fi
    done
    exit $rc ;;
  is-enabled)
    rc=0
    for unit in "\${args[@]}"; do
      if present "$unit"; then echo enabled; else echo not-found; rc=4; fi
    done
    exit $rc ;;
  is-failed)
    for unit in "\${args[@]}"; do
      if present "$unit"; then echo active; else echo inactive; fi
    done
    exit 1 ;;
  cat)
    rc=0
    for unit in "\${args[@]}"; do
      if present "$unit"; then
        printf '# /etc/systemd/system/%s\n[Unit]\nDescription=stub\n' "$(canonical "$unit")"
      else
        echo "No files found for $(canonical "$unit")." >&2; rc=1
      fi
    done
    exit $rc ;;
  status)
    rc=0
    for unit in "\${args[@]}"; do
      if present "$unit"; then
        printf '* %s\n   Loaded: loaded\n   Active: active (running)\n' "$(canonical "$unit")"
      else
        echo "Unit $(canonical "$unit") could not be found." >&2; rc=4
      fi
    done
    exit $rc ;;
  list-unit-files)
    found="$(matching)"
    if [ -z "$found" ]; then echo "0 unit files listed."; exit 1; fi
    while IFS= read -r unit; do printf '%s enabled enabled\n' "$unit"; done <<< "$found"
    exit 0 ;;
  list-units)
    found="$(matching)"
    if [ -z "$found" ]; then echo "0 loaded units listed."; exit 0; fi
    while IFS= read -r unit; do printf '%s loaded active running stub\n' "$unit"; done <<< "$found"
    exit 0 ;;
  show)
    [ -z "$props" ] && props=",Id,LoadState,ActiveState,SubState,UnitFileState,FragmentPath"
    for unit in "\${args[@]}"; do
      unit="$(canonical "$unit")"
      IFS=',' read -r -a wanted <<< "\${props#,}"
      for prop in "\${wanted[@]}"; do
        [ -z "$prop" ] && continue
        if present "$unit"; then
          case "$prop" in
            Id|Names) value="$unit" ;;
            LoadState) value=loaded ;;
            ActiveState) value=active ;;
            SubState) value=running ;;
            UnitFileState) value=enabled ;;
            FragmentPath) value="/etc/systemd/system/$unit" ;;
            *) value="" ;;
          esac
        else
          case "$prop" in
            Id|Names) value="$unit" ;;
            LoadState) value=not-found ;;
            ActiveState) value=inactive ;;
            SubState) value=dead ;;
            *) value="" ;;
          esac
        fi
        if [ "$value_only" = 1 ]; then printf '%s\n' "$value"; else printf '%s=%s\n' "$prop" "$value"; fi
      done
    done
    exit 0 ;;
  *) exit 0 ;;
esac
`;

const GETENT = shell`#!/usr/bin/env bash
printf 'getent %s\n' "$*" >> "$STUB_LOG"
database="$1"; shift
case "$database" in
  passwd) file="$PASSWD_FILE" ;;
  group) file="$GROUP_FILE" ;;
  *) exit 2 ;;
esac
if [ "$#" -eq 0 ]; then cat "$file"; exit 0; fi
rc=0
for key in "$@"; do
  line="$(awk -F: -v k="$key" '$1 == k || $3 == k' "$file")"
  if [ -n "$line" ]; then printf '%s\n' "$line"; else rc=2; fi
done
exit $rc
`;

const DPKG_QUERY = shell`#!/usr/bin/env bash
printf 'dpkg-query %s\n' "$*" >> "$STUB_LOG"
mode=show
format='\${binary:Package}\t\${Version}\n'
expect_format=0
patterns=()
for arg in "$@"; do
  if [ "$expect_format" = 1 ]; then format="$arg"; expect_format=0; continue; fi
  case "$arg" in
    -W|--show) mode=show ;;
    -l|--list) mode=list ;;
    -s|--status) mode=status ;;
    -f|--showformat) expect_format=1 ;;
    --showformat=*) format="\${arg#--showformat=}" ;;
    -f*) format="\${arg#-f}"; format="\${format#=}" ;;
    -*) ;;
    *) patterns+=("$arg") ;;
  esac
done
status_of() {
  case "$1" in
    ii) printf 'install ok installed' ;;
    rc) printf 'deinstall ok config-files' ;;
    *) printf 'unknown ok not-installed' ;;
  esac
}
rc=0
for pattern in "\${patterns[@]}"; do
  matched=0
  while read -r name state version; do
    [ -z "$name" ] && continue
    case "$name" in $pattern) ;; *) continue ;; esac
    matched=1
    full="$(status_of "$state")"
    case "$state" in ii) wanted=install; current=installed ;; rc) wanted=deinstall; current=config-files ;; *) wanted=unknown; current=not-installed ;; esac
    [ "$state" = un ] && version=""
    case "$mode" in
      show)
        out="$format"
        out="\${out//\$\{binary:Package\}/$name}"
        out="\${out//\$\{Package\}/$name}"
        out="\${out//\$\{Version\}/$version}"
        out="\${out//\$\{Status\}/$full}"
        out="\${out//\$\{db:Status-Abbrev\}/$state }"
        out="\${out//\$\{db:Status-Status\}/$current}"
        out="\${out//\$\{db:Status-Want\}/$wanted}"
        out="\${out//\$\{Architecture\}/arm64}"
        printf '%b' "$out" ;;
      list) printf '%s  %s  %s  arm64  stub\n' "$state" "$name" "$version" ;;
      status) printf 'Package: %s\nStatus: %s\nVersion: %s\n\n' "$name" "$full" "$version" ;;
    esac
  done < "$PKG_FILE"
  if [ "$matched" = 0 ]; then
    echo "dpkg-query: no packages found matching $pattern" >&2
    rc=1
  fi
done
exit $rc
`;

const MUTATING = shell`#!/usr/bin/env bash
printf '%s %s\n' "$(basename "$0")" "$*" >> "$MUTATIONS"
exit 0
`;

const SAMBA_TOOL = shell`#!/usr/bin/env bash
printf '%s %s\n' "$(basename "$0")" "$*" >> "$STUB_LOG"
for arg in "$@"; do
  case "$arg" in
    -x|--delete|-a|--create|-d|-e) printf '%s %s\n' "$(basename "$0")" "$*" >> "$MUTATIONS" ;;
  esac
done
exit 0
`;

const BASE_ACCOUNTS = [
  "root:x:0:0:root:/root:/bin/bash",
  "daemon:x:1:1:daemon:/usr/sbin:/usr/sbin/nologin",
  "denizlg24:x:1000:1000:Deniz:/home/denizlg24:/bin/bash",
];

let workspace: string | undefined;

afterEach(async () => {
  if (workspace) await rm(workspace, { recursive: true, force: true });
  workspace = undefined;
});

function account(name: string, uid: number): string {
  return `${name}:x:${uid}:${uid}::/nonexistent:/usr/sbin/nologin`;
}

async function readLines(path: string): Promise<string[]> {
  const file = Bun.file(path);
  if (!(await file.exists())) return [];
  return (await file.text()).split("\n").filter((line) => line.length > 0);
}

async function runScript(
  args: readonly string[],
  fixture: HostFixture = {},
): Promise<Run> {
  const root = await mkdtemp(join(tmpdir(), "remove-samba-host-"));
  workspace = root;
  const bin = join(root, "bin");
  const etcSamba = join(root, "etc", "samba");
  await mkdir(bin, { recursive: true });
  await mkdir(etcSamba, { recursive: true });
  if (fixture.sambaConfig) {
    await writeFile(
      join(etcSamba, "deniz-cloud-storage.conf"),
      "[global]\n   server role = standalone server\n",
    );
  }

  const stubs: Record<string, string> = {
    systemctl: SYSTEMCTL,
    getent: GETENT,
    "dpkg-query": DPKG_QUERY,
  };
  for (const name of [
    "apt-get",
    "apt",
    "dpkg",
    "userdel",
    "deluser",
    "groupdel",
    "delgroup",
    "usermod",
    "umount",
  ]) {
    stubs[name] = MUTATING;
  }
  if (fixture.sambaTools) {
    stubs.pdbedit = SAMBA_TOOL;
    stubs.smbpasswd = SAMBA_TOOL;
  }
  for (const [name, body] of Object.entries(stubs)) {
    const path = join(bin, name);
    await writeFile(path, body);
    await chmod(path, 0o755);
  }

  const accounts = [...BASE_ACCOUNTS];
  (fixture.accounts ?? []).forEach((name, index) => {
    accounts.push(account(name, 2000 + index));
  });
  const passwdFile = join(root, "passwd");
  const groupFile = join(root, "group");
  await writeFile(passwdFile, `${accounts.join("\n")}\n`);
  await writeFile(
    groupFile,
    `${accounts
      .map((line) => {
        const [name, , uid] = line.split(":");
        return `${name}:x:${uid}:`;
      })
      .join("\n")}\n`,
  );

  const packages: Record<string, PackageState> = {
    "openssh-server": "ii",
    ...(fixture.packages ?? {}),
  };
  const pkgFile = join(root, "packages");
  await writeFile(
    pkgFile,
    `${Object.entries(packages)
      .map(([name, state]) => `${name} ${state} 2:4.17.12+dfsg-0+deb12u1`)
      .join("\n")}\n`,
  );

  const source = await Bun.file(SCRIPT).text();
  const relocated = join(root, "remove-samba-host.sh");
  await writeFile(relocated, source.replaceAll("/etc/samba", etcSamba));
  await chmod(relocated, 0o755);

  const stubLog = join(root, "calls");
  const mutationLog = join(root, "mutations");
  const result = Bun.spawnSync(["bash", relocated, ...args], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      STUB_LOG: stubLog,
      MUTATIONS: mutationLog,
      PRESENT_UNITS: (fixture.units ?? []).join(" "),
      PASSWD_FILE: passwdFile,
      GROUP_FILE: groupFile,
      PKG_FILE: pkgFile,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  if (result.exitCode === null) {
    throw new Error(
      `remove-samba-host.sh was killed (signal: ${result.signalCode ?? "unknown"})\n${stderr}`,
    );
  }
  const would = `${stdout}\n${stderr}`
    .split("\n")
    .filter((line) => line.startsWith("would: "));
  const calls = await readLines(stubLog);
  return {
    exitCode: result.exitCode,
    stdout,
    stderr,
    would,
    mutations: await readLines(mutationLog),
    systemctlCalls: calls.filter(
      (line) =>
        !line.startsWith("getent ") &&
        !line.startsWith("dpkg-query ") &&
        !line.startsWith("pdbedit ") &&
        !line.startsWith("smbpasswd "),
    ),
    etcSamba,
  };
}

function isSummary(value: unknown): value is Summary {
  if (typeof value !== "object" || value === null) return false;
  return (
    "mode" in value &&
    typeof value.mode === "string" &&
    "changes" in value &&
    typeof value.changes === "number" &&
    "failures" in value &&
    typeof value.failures === "number"
  );
}

function summaryOf(run: Run): Summary {
  const rest = run.stdout
    .split("\n")
    .filter((line) => !line.startsWith("would: "))
    .join("\n");
  const start = rest.lastIndexOf("\n{") + 1;
  const end = rest.lastIndexOf("}");
  expect(end, `no JSON summary on stdout:\n${run.stdout}`).toBeGreaterThan(-1);
  const parsed: unknown = JSON.parse(rest.slice(start, end + 1));
  if (!isSummary(parsed)) {
    throw new Error(`summary is not {mode, changes, failures}: ${rest}`);
  }
  return parsed;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mentions(line: string, name: string): boolean {
  return new RegExp(
    `(^|[^A-Za-z0-9_.+-])${escapeRegExp(name)}($|[^A-Za-z0-9_.+-])`,
  ).test(line);
}

function listed(run: Run, name: string): boolean {
  return run.would.some((line) => mentions(line, name));
}

function expectNoChangesMade(run: Run): void {
  expect(run.mutations).toEqual([]);
  expect(
    run.systemctlCalls.filter((line) =>
      /^(stop|disable|mask|start|restart|kill|daemon-reload|reset-failed|enable)\b/.test(
        line.replace(/^(-\S+\s+)+/, ""),
      ),
    ),
  ).toEqual([]);
}

describe.skipIf(!POSIX_GATE1_SUPPORTED)("remove-samba-host.sh", () => {
  it("reports zero changes on a host with nothing Samba-related", async () => {
    const run = await runScript(["--dry-run"], {
      accounts: ["dc-foo"],
    });
    expect(run.exitCode, run.stderr).toBe(0);
    expect(run.would).toEqual([]);
    const summary = summaryOf(run);
    expect(summary.mode).toContain("dry-run");
    expect(summary.changes).toBe(0);
    expect(summary.failures).toBe(0);
    expectNoChangesMade(run);
  });

  it("is a dry run when no mode is given", async () => {
    const run = await runScript([], { units: [SMB_UNIT] });
    expect(run.exitCode, run.stderr).toBe(0);
    expect(summaryOf(run).mode).toContain("dry-run");
    expect(listed(run, SMB_UNIT)).toBe(true);
    expectNoChangesMade(run);
  });

  it("lists stopping and disabling an active Samba unit without touching it", async () => {
    const run = await runScript(["--dry-run"], { units: [SMB_UNIT] });
    expect(run.exitCode, run.stderr).toBe(0);
    const unitLines = run.would.filter((line) => mentions(line, SMB_UNIT));
    expect(unitLines.length, run.stdout).toBeGreaterThan(0);
    expect(
      unitLines.some((line) => /stop|--now/.test(line)),
      run.stdout,
    ).toBe(true);
    expect(
      unitLines.some((line) => /disable/.test(line)),
      run.stdout,
    ).toBe(true);
    expectNoChangesMade(run);
  });

  it("lists removing the Samba config file while leaving it in place", async () => {
    const source = await Bun.file(SCRIPT).text();
    expect(source).toContain(SAMBA_CONF);
    const run = await runScript(["--dry-run"], { sambaConfig: true });
    expect(run.exitCode, run.stderr).toBe(0);
    const conf = join(run.etcSamba, "deniz-cloud-storage.conf");
    expect(
      run.would.some((line) => line.includes(conf)),
      run.stdout,
    ).toBe(true);
    expect(await Bun.file(conf).exists()).toBe(true);
    expectNoChangesMade(run);
  });

  it("prints one would line per pending change and counts them in the summary", async () => {
    const run = await runScript(["--dry-run"], {
      units: [SMB_UNIT],
      sambaConfig: true,
    });
    expect(run.exitCode, run.stderr).toBe(0);
    const conf = join(run.etcSamba, "deniz-cloud-storage.conf");
    expect(listed(run, SMB_UNIT)).toBe(true);
    expect(run.would.some((line) => line.includes(conf))).toBe(true);
    const summary = summaryOf(run);
    expect(summary.mode).toContain("dry-run");
    expect(summary.changes).toBe(run.would.length);
    expect(summary.changes).toBeGreaterThanOrEqual(2);
    expect(summary.failures).toBe(0);
    expectNoChangesMade(run);
  });

  it("lists the broker and per-device Samba accounts and no other account", async () => {
    const removable = [
      "deniz-api-broker",
      "dc-photos-3f9a0c1e",
      "dc-mum-0123abcd",
    ];
    const kept = [
      "denizlg24",
      "root",
      "daemon",
      "dc-foo",
      "dc-bar-1234567",
      "dc-baz-0123456g",
      "dc-qux-0123456789",
    ];
    const run = await runScript(["--dry-run"], {
      accounts: [
        ...removable,
        ...kept.filter(
          (name) => !["denizlg24", "root", "daemon"].includes(name),
        ),
      ],
    });
    expect(run.exitCode, run.stderr).toBe(0);
    for (const name of removable) {
      expect(listed(run, name), `${name} should be listed\n${run.stdout}`).toBe(
        true,
      );
    }
    for (const name of kept) {
      expect(
        listed(run, name),
        `${name} should not be listed\n${run.stdout}`,
      ).toBe(false);
    }
    expect(summaryOf(run).changes).toBe(run.would.length);
    expectNoChangesMade(run);
  });

  it("lists every Samba package that is installed or holds leftover config", async () => {
    const run = await runScript(["--dry-run"], {
      packages: {
        samba: "ii",
        "samba-common": "ii",
        "samba-common-bin": "rc",
        "samba-vfs-modules": "ii",
        smbclient: "rc",
        "cifs-utils": "ii",
      },
      sambaTools: true,
    });
    expect(run.exitCode, run.stderr).toBe(0);
    for (const name of SAMBA_PACKAGES) {
      expect(listed(run, name), `${name} should be listed\n${run.stdout}`).toBe(
        true,
      );
    }
    expect(listed(run, "openssh-server")).toBe(false);
    expectNoChangesMade(run);
  });

  it("skips Samba packages that are not installed or already purged", async () => {
    const run = await runScript(["--dry-run"], {
      packages: {
        samba: "ii",
        "samba-common": "un",
        smbclient: "un",
      },
      sambaTools: true,
    });
    expect(run.exitCode, run.stderr).toBe(0);
    expect(listed(run, "samba"), run.stdout).toBe(true);
    for (const name of SAMBA_PACKAGES.filter((name) => name !== "samba")) {
      expect(
        listed(run, name),
        `${name} should not be listed\n${run.stdout}`,
      ).toBe(false);
    }
    expect(listed(run, "openssh-server")).toBe(false);
    expectNoChangesMade(run);
  });

  it.skipIf(process.getuid?.() === 0)(
    "refuses to execute without root",
    async () => {
      const run = await runScript(["--execute"], {
        units: [SMB_UNIT],
        sambaConfig: true,
        accounts: ["deniz-api-broker"],
        packages: { samba: "ii" },
        sambaTools: true,
      });
      expect(run.exitCode).not.toBe(0);
      expect(
        await Bun.file(join(run.etcSamba, "deniz-cloud-storage.conf")).exists(),
      ).toBe(true);
      expectNoChangesMade(run);
    },
  );

  for (const args of [["--force"], ["execute"], ["--dry-run", "--verbose"]]) {
    it(`exits 2 on an unknown argument: ${args.join(" ")}`, async () => {
      const run = await runScript(args, { units: [SMB_UNIT] });
      expect(run.exitCode).toBe(2);
      expectNoChangesMade(run);
    });
  }

  for (const args of [
    ["--dry-run", "--execute"],
    ["--execute", "--dry-run"],
  ]) {
    it(`rejects both modes at once: ${args.join(" ")}`, async () => {
      const run = await runScript(args, {
        units: [SMB_UNIT],
        sambaConfig: true,
      });
      expect(run.exitCode).not.toBe(0);
      expect(
        await Bun.file(join(run.etcSamba, "deniz-cloud-storage.conf")).exists(),
      ).toBe(true);
      expectNoChangesMade(run);
    });
  }
});
