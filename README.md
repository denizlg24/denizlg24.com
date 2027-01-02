# denizlg24.com

[![CI](https://github.com/denizlg24/denizlg24.com/actions/workflows/ci.yml/badge.svg)](https://github.com/denizlg24/denizlg24.com/actions/workflows/ci.yml)

The monorepo behind [denizlg24.com](https://denizlg24.com): my public site, the
products I publish, the private apps I run my life with, and the platform that
deploys and hosts all of them on one server at home.

The repository is public for transparency and as a record of what I build and
operate. The personal apps are tailored to my setup and are not meant to be
reused.

## Public projects

| Project | What it is | Source |
| --- | --- | --- |
| [Stockwatcher](https://stockwatcher.denizlg24.com) | Market and research workspace with terminal-style functions, options analytics and an AI analyst | [`apps/stockwatcher`](apps/stockwatcher) |
| [Macros](https://macros.denizlg24.com) | Nutrition tracker for iPhone and Android: food logging, label scanning, weight trends and energy-expenditure estimates ([changelog](https://macros.denizlg24.com/changelog)) | [`apps/macros-mobile`](apps/macros-mobile), [`apps/macros`](apps/macros), [`apps/nutrition`](apps/nutrition) |
| [LaTeX](https://latex.denizlg24.com) | Collaborative LaTeX editor with live typesetting and an assistant | [`apps/latex`](apps/latex) |
| [Envoy](https://envoy.denizlg24.com) | Encrypted, Git-style version control for environment files. Secrets and keys never leave your machine in plaintext | [`apps/envoy`](apps/envoy), [`apps/envoy-cli`](apps/envoy-cli), [crates.io](https://crates.io/crates/envoy-cli) |
| [deniz auth SDK](packages/auth-sdk) | `@denizlg24/auth`, for apps that sign people in with deniz auth | [`packages/auth-sdk`](packages/auth-sdk) |

## Architecture

```mermaid
flowchart TB
    people["Browsers, phones and desktop apps"] --> cloudflare["Cloudflare: DNS, TLS and tunnels"]
    cloudflare --> caddy
    cloudflare --> api
    subgraph forge["Forge: one x86 server at home"]
        caddy["Caddy"] --> sites["Sites: one container per app"]
        api["Cloud API: identity, resources, storage and deployments"]
        agent["Deploy agent"] -->|builds and runs| sites
        api <--> agent
        sites --> data["PostgreSQL, MongoDB, Redis and Meilisearch"]
        api --> data
        api --> files["Files: NVMe tier and hard-disk tier"]
        sites --> llm["Local language model"]
    end
    tailscale["Tailscale: private management"] --- forge
    actions["GitHub Actions"] -->|Terraform and releases| api
```

- **One identity.** The cloud API is also the OAuth 2.1 authorization server.
  `apps/auth` is its interface, and every other app is a client or a resource
  server of it.
- **One platform.** Sites, databases, buckets, caches, search indexes, vaults and
  scheduled jobs are resources of the cloud API. A console, the `dz` command
  line, a Terraform provider and an MCP server all manage the same resources.
- **One contract.** `packages/schemas` holds the wire types as Zod schemas, and
  the web, desktop and phone apps infer theirs from it.

The TypeScript code is a set of Bun workspaces run by Turborepo. Next.js and
React make the browser apps, Tauri the desktop apps, and Expo most phone apps.
Go, Rust, Python, Swift and Kotlin are used where they fit better.

## Applications

### Site and life dashboard

| Path | Description | For |
| --- | --- | --- |
| `apps/site` | Portfolio, blog and contact form at denizlg24.com | Public |
| `apps/aznik` | Website of Aznik, the language-model chip | Public |
| `apps/web` | Private dashboard, and the API its other clients use | Personal |
| `apps/desktop` | The dashboard as a desktop app | Personal |
| `apps/jarvis-mobile` | iPhone voice assistant with the dashboard and work hours built in | Personal |
| `apps/location-mobile` | iPhone location recorder with visits, geofences and an explored map | Personal |
| `apps/hours-mobile`, `apps/voice-mobile` | Earlier iPhone apps for work hours and voice notes, replaced by Jarvis | Personal |
| `apps/tally-macos` | Menu-bar app for AI subscription usage and LLM spend | Personal |
| `apps/authenticator-extension` | Chrome and Firefox extension with an offline authenticator vault | Personal |
| `apps/ssh-server` | The business card behind `ssh me.denizlg24.com` | Public |

### Products

| Path | Description | For |
| --- | --- | --- |
| `apps/stockwatcher` | Market and research workspace | Public |
| `apps/markets-relay` | Quotes, history, macro data and broker connections for the market apps | Internal |
| `apps/macros`, `apps/macros-mobile` | Macros API and website; iPhone and Android app | Public |
| `apps/macros-admin` | Moderation of foods shared to the Macros catalogue | Personal |
| `apps/macros-vision` | Nutrition-label OCR and food-photo classification | Internal |
| `apps/nutrition` | Food catalogue API over USDA, national tables and OpenFoodFacts | Public |
| `apps/latex` | Collaborative LaTeX editor | Public |
| `apps/envoy`, `apps/envoy-cli` | Envoy website and encrypted-storage API; Rust command line | Public |

### Family

| Path | Description | For |
| --- | --- | --- |
| `apps/storage` | File browser for the family drive | Family |
| `apps/stream`, `apps/stream-mobile`, `apps/stream-desktop` | Film and series catalogue for web and TV, phones and desktop | Family |
| `apps/stream-relay` | Server-side browser that relays sports players over WebRTC | Family |
| `apps/tv-launcher` | Home screen for the living-room Google TV | Family |
| `apps/print` | Shared printing queue for the printers at home | Family |
| `apps/sobra`, `apps/sobra-mobile` | Budgets for each person, fed by their banks; web, iPhone and Android | Family |

### Platform

| Path | Description |
| --- | --- |
| `apps/api` | Cloud API: identity, resources, storage, S3 and the deployment control plane |
| `apps/cloud`, `apps/forge` | Consoles for the cloud's resources and for the deployment host |
| `apps/deploy-agent` | Builds images, runs containers and publishes routes on the host |
| `apps/auth` | Sign-in, consent and OAuth client management |
| `apps/dz`, `apps/terraform-provider` | Command line and Terraform provider for the platform |
| `apps/mcp` | MCP server for the whole infrastructure |
| `apps/status` | [Public status page](https://status.denizlg24.com) with incident detection and triage |
| `apps/forge-health` | Health sentinel that checks the host's services |
| `apps/host-jobs` | Queue for long commands on Forge, each in a sandbox, with progress, logs and files |
| `apps/vivado` | FPGA workstation: projects from git, synthesis queue and consoles for Vivado |
| `apps/picron` | Cron scheduler |
| `apps/storage-metadata`, `apps/terminal` | Host services for file metadata and tiering, and for the web terminal |
| `apps/recovery-drive` | Tray app that serves the encrypted backup drive from another computer |

### AI services

| Path | Description |
| --- | --- |
| `apps/llm-gateway`, `apps/ai-gateway` | OpenAI- and Anthropic-compatible gateway to the local model, and its console |
| `apps/speech` | Transcription, speech synthesis and realtime voice |
| `apps/agent-runner` | Runs coding agents on tasks in a sandbox and opens pull requests |
| `apps/agent-canvas` | macOS app for working with several coding agents |
| `apps/sandbox`, `apps/browser` | Isolated code execution and a browser for the in-app agent |
| `apps/email-classifier` | Email classifier used by triage |

## Hardware

| Path | Description |
| --- | --- |
| `hardware/aznik` | A reloadable language-model chip. A submodule of a private repository, so the link does not open for others |

## Packages

| Path | Description |
| --- | --- |
| `packages/schemas` | Wire contracts as Zod schemas |
| `packages/utils` | Pure helpers: money, recurrence, payroll, documents, changelogs |
| `packages/ui` | Design system and components |
| `packages/admin` | Dashboard features shared by the web and desktop apps |
| `packages/console` | Frame, tables and filters shared by the consoles |
| `packages/cloud-core` | Cloud logic: database schema, storage, resources, deployments |
| `packages/cloud-ui`, `packages/cloud-auth-client` | Shared interface and authentication pieces for cloud apps |
| `packages/auth-ui`, `packages/auth-sdk` | Sign-in screens, and the public SDK |
| `packages/llm-core` | Schema and contract of the LLM platform |
| `packages/vivado-ui` | Vivado pages shared by the dashboard and the Forge console |
| `packages/agent-terminal` | Terminal view for live agent runs |
| `packages/markets` | Portfolio engine, pricing and market data contracts |
| `packages/macros-core` | Nutrients, servings, weight trend and expenditure |
| `packages/latex-editor`, `packages/whiteboard-render` | LaTeX editing workspace; whiteboards to SVG |
| `packages/stream-player`, `packages/tts` | Playback session and controls; narration models and chunking |
| `packages/native-ui`, `packages/native-auth`, `packages/expo-ios-targets` | UI, sign-in and Expo config plugins for the personal iPhone apps |
| `packages/typescript-config` | Shared TypeScript settings |

## Working on it

You need [Bun](https://bun.sh), [just](https://just.systems) and Docker.

```sh
bun install
just                  # list every recipe
just site             # the public site with sample content
just platform-dev     # the cloud API on throwaway databases
just check            # typecheck; also: lint, test, format
```

Most apps need environment variables that are not in the repository.

## Operations

| Document | Covers |
| --- | --- |
| [Infrastructure](infra/README.md) | The host, its services and how they are released |
| [Disaster recovery](docs/dr/README.md) | What is backed up, how a restore works and what is not covered |
| [CI and releases](docs/ci-cd.md) | Checks, deployments, approvals and dependency updates |
| [App deployments with Terraform](apps/dz/TERRAFORM.md) | Workspaces, plans and the release gate |
| [Postmortem: November 2026 outage](docs/postmortems/2026-11-16-cloud-outage.md) | What failed, what was lost and what changed |
