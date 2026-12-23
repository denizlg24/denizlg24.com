import { generateKeyPairSync } from "node:crypto";
import { GithubAppClient, type TokenCache } from "@repo/cloud-core/deploy";

/**
 * GitHub's REST API over in-memory installations, for integration tests that
 * need a real `GithubAppClient` without the network. Shapes follow GitHub's
 * published REST reference (installations, installation repositories,
 * branches, contents, commits, compare, pulls), not anything the API under
 * test does with them. Writes the deploy path makes back to GitHub (check runs, deployments,
 * statuses) are acknowledged and recorded.
 *
 * Repository trees use the same notation as cloud-core's detection tests:
 * keys are repository-relative paths, the root is `""`, a directory's value
 * is its entry names (a trailing `/` marks a subdirectory) and a file's value
 * is its content.
 */
export type FakeTree = Record<string, string | string[]>;

export interface FakeRepo {
  owner: string;
  name: string;
  private?: boolean;
  defaultBranch?: string;
  pushedAt: string | null;
  description?: string | null;
  /** Branch name to head SHA. */
  branches?: Record<string, string>;
  /** Branch name to the tree at its head. */
  trees?: Record<string, FakeTree>;
  /**
   * Commit SHA to its parents' SHAs. Branch heads exist without being listed;
   * list them to give them history.
   */
  commits?: Record<string, string[]>;
  /** Open pull requests from a branch of this repository, by number. */
  pulls?: Record<number, { ref: string; sha: string }>;
}

export interface FakeInstallation {
  id: number;
  login: string;
  type: "User" | "Organization";
  selection: "all" | "selected";
  suspendedAt: string | null;
  repos: FakeRepo[];
}

export interface RecordedRequest {
  method: string;
  path: string;
  search: string;
  installationId: number | null;
}

class MemoryTokenCache implements TokenCache {
  readonly #entries = new Map<string, string>();

  async get(key: string): Promise<string | null> {
    return this.#entries.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    this.#entries.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.#entries.delete(key);
  }
}

const TOKEN_PREFIX = "ghs_fake_installation_";

function repoJson(repo: FakeRepo, id: number) {
  return {
    id,
    node_id: `R_${id}`,
    name: repo.name,
    full_name: `${repo.owner}/${repo.name}`,
    owner: { login: repo.owner, type: "User" },
    private: repo.private ?? false,
    default_branch: repo.defaultBranch ?? "main",
    pushed_at: repo.pushedAt,
    description: repo.description ?? null,
  };
}

function key(owner: string, name: string): string {
  return `${owner}/${name}`.toLowerCase();
}

export class FakeGithub {
  readonly installations: FakeInstallation[];
  readonly requests: RecordedRequest[] = [];
  /** Requests the fake had no route for, to tell a fixture gap from a finding. */
  readonly unmatched: RecordedRequest[] = [];
  /** Exact lowercase pathname to the status GitHub should answer it with. */
  readonly failures = new Map<string, number>();
  /** Exact lowercase pathnames that fail below HTTP, as a dead network does. */
  readonly unreachable = new Set<string>();
  /** Installation ids whose repository listing fails with a 500. */
  readonly failingInstallations = new Set<number>();
  readonly client: GithubAppClient;
  #nextId = 1_000;

  constructor(installations: FakeInstallation[]) {
    this.installations = installations;
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    this.client = new GithubAppClient({
      config: {
        appId: "424242",
        privateKey: privateKey
          .export({ type: "pkcs8", format: "pem" })
          .toString(),
        webhookSecret: "fake-github-webhook-secret",
        slug: "forge-fake",
      },
      cache: new MemoryTokenCache(),
      fetchImplementation: Object.assign(
        (input: RequestInfo | URL, init?: RequestInit) =>
          this.handle(new Request(input, init)),
        { preconnect: fetch.preconnect },
      ),
    });
  }

  private repoFor(
    installationId: number | null,
    owner: string,
    name: string,
  ): FakeRepo | null {
    const installation = this.installations.find(
      (entry) => entry.id === installationId,
    );
    return (
      installation?.repos.find(
        (repo) => key(repo.owner, repo.name) === key(owner, name),
      ) ?? null
    );
  }

  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");
    const auth = request.headers.get("authorization") ?? "";
    const token = auth.split(/\s+/).at(-1) ?? "";
    const installationId = token.startsWith(TOKEN_PREFIX)
      ? Number(token.slice(TOKEN_PREFIX.length))
      : null;
    const recorded: RecordedRequest = {
      method: request.method,
      path,
      search: url.search,
      installationId,
    };
    this.requests.push(recorded);

    if (this.unreachable.has(path.toLowerCase())) {
      throw new TypeError("fake GitHub is unreachable");
    }
    const failure = this.failures.get(path.toLowerCase());
    if (failure !== undefined) {
      return Response.json(
        { message: `fake GitHub failure ${failure}` },
        { status: failure },
      );
    }

    const page = Number(url.searchParams.get("page") ?? "1");
    const paged = <T>(items: T[]): T[] => (page > 1 ? [] : items);

    if (request.method === "GET" && path === "/app/installations") {
      return Response.json(
        paged(
          this.installations.map((installation) => ({
            id: installation.id,
            account: { login: installation.login, type: installation.type },
            repository_selection: installation.selection,
            suspended_at: installation.suspendedAt,
            app_id: 424242,
            target_type: installation.type,
          })),
        ),
      );
    }

    const mint = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    if (request.method === "POST" && mint?.[1] !== undefined) {
      const id = Number(mint[1]);
      if (!this.installations.some((entry) => entry.id === id)) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      return Response.json(
        {
          token: `${TOKEN_PREFIX}${id}`,
          expires_at: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
          permissions: { contents: "read", metadata: "read" },
          repository_selection: "all",
        },
        { status: 201 },
      );
    }

    if (request.method === "GET" && path === "/installation/repositories") {
      const installation = this.installations.find(
        (entry) => entry.id === installationId,
      );
      if (installation === undefined) {
        return Response.json({ message: "Bad credentials" }, { status: 401 });
      }
      if (this.failingInstallations.has(installation.id)) {
        return Response.json({ message: "Server Error" }, { status: 500 });
      }
      const repositories = paged(
        installation.repos.map((repo, index) =>
          repoJson(repo, installation.id * 100 + index),
        ),
      );
      return Response.json({
        total_count: installation.repos.length,
        repository_selection: installation.selection,
        repositories,
      });
    }

    const repoMatch = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
    if (repoMatch?.[1] !== undefined && repoMatch[2] !== undefined) {
      const owner = decodeURIComponent(repoMatch[1]);
      const name = decodeURIComponent(repoMatch[2]);
      const rest = repoMatch[3] ?? "";
      if (request.method !== "GET") return this.acknowledgeWrite(request);
      const repo = this.repoFor(installationId, owner, name);
      if (repo === null) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      const response = this.repoRead(repo, rest, url, paged);
      if (response !== null) return response;
    }

    this.unmatched.push(recorded);
    return Response.json({ message: "Not Found" }, { status: 404 });
  }

  private async acknowledgeWrite(request: Request): Promise<Response> {
    this.#nextId += 1;
    return Response.json(
      { id: this.#nextId, node_id: `N_${this.#nextId}` },
      { status: request.method === "POST" ? 201 : 200 },
    );
  }

  private repoRead(
    repo: FakeRepo,
    rest: string,
    url: URL,
    paged: <T>(items: T[]) => T[],
  ): Response | null {
    const branches = repo.branches ?? {};
    const defaultBranch = repo.defaultBranch ?? "main";

    if (rest === "") return Response.json(repoJson(repo, 1));

    if (rest === "/branches") {
      return Response.json(
        paged(
          Object.entries(branches).map(([branch, sha]) => ({
            name: branch,
            commit: {
              sha,
              url: `https://api.github.com/repos/${repo.owner}/${repo.name}/commits/${sha}`,
            },
            protected: false,
          })),
        ),
      );
    }

    const commitSha = (ref: string): string | null => {
      const head = branches[ref];
      if (head !== undefined) return head;
      if (!/^[0-9a-f]{40}$/.test(ref)) return null;
      const known =
        Object.values(branches).includes(ref) ||
        repo.commits?.[ref] !== undefined;
      return known ? ref : null;
    };
    /** The commit and everything reachable from it. */
    const history = (sha: string): Set<string> => {
      const seen = new Set<string>();
      const queue = [sha];
      for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(...(repo.commits?.[next] ?? []));
      }
      return seen;
    };
    const commitJson = (sha: string, ref: string) => ({
      sha,
      node_id: `C_${sha}`,
      commit: {
        message: `head of ${ref}`,
        author: { name: "deniz", date: "2026-12-01T10:00:00Z" },
        committer: { name: "deniz", date: "2026-12-01T10:00:00Z" },
      },
    });

    const branch = /^\/branches\/(.+)$/.exec(rest);
    if (branch?.[1] !== undefined) {
      const name = decodeURIComponent(branch[1]);
      const sha = branches[name];
      if (sha === undefined) {
        return Response.json({ message: "Branch not found" }, { status: 404 });
      }
      return Response.json({ name, commit: commitJson(sha, name) });
    }

    const commit = /^\/commits\/(.+)$/.exec(rest);
    if (commit?.[1] !== undefined) {
      const ref = decodeURIComponent(commit[1]);
      const sha = commitSha(ref);
      if (sha === null) {
        return Response.json(
          { message: `No commit found for SHA: ${ref}` },
          { status: 422 },
        );
      }
      return Response.json(commitJson(sha, ref));
    }

    const compare = /^\/compare\/(.+?)\.\.\.(.+)$/.exec(rest);
    if (compare?.[1] !== undefined && compare[2] !== undefined) {
      const base = commitSha(decodeURIComponent(compare[1]));
      const head = commitSha(decodeURIComponent(compare[2]));
      if (base === null || head === null) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      const inBase = history(base);
      const inHead = history(head);
      if (![...inHead].some((sha) => inBase.has(sha))) {
        return Response.json(
          { message: `No common ancestor between ${base} and ${head}.` },
          { status: 404 },
        );
      }
      const aheadBy = [...inHead].filter((sha) => !inBase.has(sha)).length;
      const behindBy = [...inBase].filter((sha) => !inHead.has(sha)).length;
      const status =
        aheadBy > 0
          ? behindBy > 0
            ? "diverged"
            : "ahead"
          : behindBy > 0
            ? "behind"
            : "identical";
      return Response.json({
        status,
        ahead_by: aheadBy,
        behind_by: behindBy,
        total_commits: aheadBy,
        files:
          aheadBy > 0 ? [{ filename: "package.json", status: "modified" }] : [],
      });
    }

    const pull = /^\/pulls\/(\d+)$/.exec(rest);
    if (pull?.[1] !== undefined) {
      const number = Number(pull[1]);
      const open = repo.pulls?.[number];
      if (open === undefined) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      const full = { full_name: `${repo.owner}/${repo.name}` };
      return Response.json({
        number,
        state: "open",
        draft: false,
        title: `Pull request ${number}`,
        head: { ref: open.ref, sha: open.sha, repo: full },
        base: {
          ref: defaultBranch,
          sha: branches[defaultBranch] ?? null,
          repo: full,
        },
      });
    }

    if (/^\/issues\/\d+\/comments$/.test(rest)) return Response.json([]);

    const gitRef = /^\/git\/refs?\/heads\/(.+)$/.exec(rest);
    if (gitRef?.[1] !== undefined) {
      const name = decodeURIComponent(gitRef[1]);
      const sha = branches[name];
      if (sha === undefined) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      return Response.json({
        ref: `refs/heads/${name}`,
        object: { sha, type: "commit" },
      });
    }

    const contents = /^\/contents(?:\/(.*))?$/.exec(rest);
    if (contents !== null) {
      const path = (contents[1] ?? "")
        .split("/")
        .filter((segment) => segment.length > 0)
        .map((segment) => decodeURIComponent(segment))
        .join("/");
      const ref = url.searchParams.get("ref") ?? defaultBranch;
      const tree = repo.trees?.[ref] ?? (commitSha(ref) === null ? null : {});
      const node = tree?.[path];
      if (tree === null || node === undefined) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      if (typeof node === "string") {
        return Response.json({
          type: "file",
          name: path.split("/").at(-1) ?? path,
          path,
          sha: "f".repeat(40),
          size: node.length,
          encoding: "base64",
          content: Buffer.from(node, "utf8").toString("base64"),
        });
      }
      return Response.json(
        node.map((entry) => {
          const isDir = entry.endsWith("/");
          const entryName = entry.replace(/\/$/, "");
          return {
            type: isDir ? "dir" : "file",
            name: entryName,
            path: path === "" ? entryName : `${path}/${entryName}`,
            sha: "e".repeat(40),
            size: 0,
          };
        }),
      );
    }

    return null;
  }
}
