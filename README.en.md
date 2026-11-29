# Zcode-Plus

<div align="center">
  <img src="public/logo/icons/1024x1024.png" alt="Zcode-Plus" width="128" height="128" />
</div>
<p align="center">
  <a href="https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=47ag983c-8fcb-4d6d-814b-5395193a712c&amp;qr_code=true">Feishu community</a> ·
  <a href="https://discord.gg/z9aBcQXZQ3">Discord</a>
</p>
<p align="center">
  <a href="README.md">简体中文</a> | English
</p>

Zcode-Plus is an AI coding workspace with desktop, browser, and terminal interfaces. This repository contains the clients, backend services, shared UI, and Agent CLI and runtime source code. It supports private deployment through a self-hosted local account service. It is maintained as a GitHub fork of [ZCode](https://github.com/zai-org/ZCode).

The product name is now Zcode-Plus; the CLI command, environment variables, and package scope keep the existing `zcode`, `ZCODE_*`, and `@zcode/*` naming.

## Updates

- **2026-11-29**: Renamed the product to Zcode-Plus and added private deployment, the local account service, and the internal plugin marketplace.
- **2026-11-23**: Updated to ZCode v4.0.0.
- 2026-11-12: Updated to ZCode v3.18.2.
- 2026-11-12: Updated to ZCode v3.18.1.
- 2026-11-11: Updated to ZCode v3.18.0.
- 2026-11-03: Updated to ZCode v3.17.2.
- 2026-10-30: Updated to ZCode v3.17.1.
- 2026-10-29: Updated to ZCode v3.17.0.
- 2026-10-19: Updated to ZCode v3.16.2.
- 2026-10-16: Updated to ZCode v3.16.1.
- 2026-10-16: Updated to ZCode v3.15.4.
- 2026-10-10: Updated to ZCode v3.15.1.
- 2026-9-23: Updated to ZCode v3.14.3.

## Setup

Install Git, Node.js **24.14.0**, and pnpm **10.33.2**. [mise.toml](mise.toml) is the source of truth for tool versions. Run all development and packaging commands below from the repository root.

```bash
pnpm bootstrap
```

`pnpm bootstrap` installs workspace dependencies, prepares local desktop runtime assets, and runs `build:bootstrap`.

The Agent CLI and runtime source code lives in [apps/zcode-cli/](apps/zcode-cli/) as a regular directory included when you clone this repository. No separate checkout or Git submodule initialization is required.

Additional setup and build commands:

| Command                        | Purpose                                                                                                                             |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install`                 | Install dependencies                                                                                                                |
| `pnpm prepare:desktop-runtime` | Prepare desktop runtime assets, including remote assets by default                                                                  |
| `pnpm prepare:remote-assets`   | Prepare remote runtime assets separately                                                                                            |
| `pnpm bootstrap:with-remote`   | Set up dependencies and local and remote assets, then build the relevant packages sequentially; skip the desktop application bundle |
| `pnpm build`                   | Recursively run each workspace package's build script, including its asset preparation steps                                        |

The default `bootstrap` skips remote asset preparation and is suitable for local desktop development. Run the corresponding preparation command when working with remote workspaces or validating remote distribution assets.

## Development and Usage

### Desktop

```bash
pnpm dev:desktop

# Use the test environment
pnpm dev:desktop:test
```

`pnpm dev:desktop` defaults to `pnpm dev:desktop:prod` and uses production service configuration. The startup script prepares local runtime assets, builds the desktop Agent, then starts Electron and source watchers.

Set `ZCODE_DATA_BASE_DIR` to use a separate development data directory. For example, on macOS / Linux:

```bash
ZCODE_DATA_BASE_DIR="$HOME/.zcode-dev-home" pnpm dev:desktop:test
```

### Web Development

Use development mode when editing Web or backend source code:

```bash
pnpm dev:web

# Set the backend workspace (macOS / Linux)
ZCODE_SERVER_WORKSPACE=/path/to/project pnpm dev:web
```

This starts both the Web development server (default: `http://localhost:5173`) and the backend (default: `http://localhost:3030`). Open the Web development server in your browser. `/ws` and general `/api` requests are proxied to the local backend; `/api/v1/oauth/token` is proxied separately to the configured product service.

After changing Agent source code, run `pnpm --filter @zcode/cli... build` and restart the service. To validate the complete distribution, extract and run it as described under Packaging → Zcode-Plus CLI distribution below.

### Zcode-Plus CLI distribution

The command-line distribution includes the TUI, Web client, and Agent behind one `zcode` command. With no arguments it starts the TUI; a leading `--web` starts Web mode; all other arguments go to the existing Agent CLI. Both modes run locally without Electron.

```bash
# Start the terminal UI by default
zcode

# Start the Web interface
zcode --web

# Set the project and port without opening a browser automatically
zcode --web --workspace /path/to/project --port 3030 --no-open

# Show CLI or Web options
zcode --help
zcode --web --help
```

In Web mode, it uses the current directory as the workspace, listens on `127.0.0.1` without token authentication by default, selects an available port, and opens a browser. Use the URL printed in the terminal and press `Ctrl+C` to stop the service. For LAN access, use `--host 0.0.0.0`; listening on a non-local address generates an access token by default. Use the token-bearing URL printed in the terminal. Set a token with `--token`, or disable token authentication with `--no-token`.

When starting the general Web service's HTTP entry directly, configure API/WebSocket authentication with `ZCODE_SERVER_AUTH_TOKEN`. When creating the service programmatically, use the `authToken` option.

See Packaging below for build instructions. `pnpm build:zcode` only creates the distribution; it does not replace an existing `zcode` on `PATH`. If the command still points to an older installation or another checkout, check it with `command -v zcode` on macOS / Linux or `where.exe zcode` on Windows.

### CLI Source Development

See the [CLI usage guide (Chinese)](apps/zcode-cli/docs/usage/README.md) for model configuration, non-interactive runs, tools and extensions, batch evaluation, and trajectory capture.

Use the source entry when developing the TUI or Agent:

```bash
pnpm --filter @zcode/cli dev --help
pnpm --filter @zcode/cli dev

# Build the CLI and its workspace dependencies
pnpm --filter @zcode/cli... build
node apps/zcode-cli/packages/cli/dist/zcode.cjs --help
```

This entry runs the Agent CLI directly and does not handle the distribution's `--web` switch. Use `pnpm dev:web` for Web development, or the extracted `bin/zcode.mjs` shown below to test the unified command.

### UI Plugin development

See the [UI Plugin guide](UI_PLUGIN.en.md) for the Excalidraw workflow, supported APIs, plugin installation and updates, and host debugging.

**Plugin PRs in `zcode-plugins` must declare whether they affect a UI Plugin and list the plugin names in the PR template.** See the [required plugin-type declaration](UI_PLUGIN.en.md#declare-the-plugin-type-in-pull-requests).

## Private deployment

A self-hosted local account service lets Desktop, Web, and the CLI share internal accounts, model gateway, plugin marketplace, client updates, and feedback without relying on the official account service or official plugin marketplace.

### Dependencies

A private deployment bundles the account service, admin console, model gateway, internal plugin marketplace, and client update service. In addition to the repository's Node.js **24.14.0** and pnpm **10.33.2**, it relies on the following external dependencies:

| Dependency                               | Required                                                         | Purpose and notes                                                                                                                                                                                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL 16                            | Required                                                         | Accounts, roles, organizations, model providers and quotas, feedback metadata, usage, and audit records; the account service migrates the schema on startup.                                                                                                          |
| Object storage (MinIO / S3-compatible)   | Required for attachments, plugin packages, and client installers | Feedback attachments, internal plugin zips, and client installers share one bucket. Only the account service accesses it server-side; clients use proxy routes. Without it, text feedback still works, while attachment uploads and package downloads return 503/502. |
| Reverse proxy and TLS certificates       | Required for Web; optional when shipping desktop installers only | Web assets use relative paths and the account service does not provide CORS, so one origin must serve `/api`, `/gateway`, `/ws`, and other paths through a reverse proxy; the admin console and authorize page use HTTPS.                                             |
| Upstream model provider                  | Required to use Agent capabilities                               | Configure providers, upstream URLs, and keys in the admin console; the account service gateway enforces authentication, quotas, and usage accounting.                                                                                                                 |
| Feedback notification webhook (optional) | Optional                                                         | Feishu / WeCom group bot or a generic JSON webhook for new feedback and status changes.                                                                                                                                                                               |
| Internal static file service (optional)  | Optional                                                         | Plugin packages, preinstalled tools, or installers can also live on an existing static service or object storage; the account service only proxies or returns links.                                                                                                  |

Configure object storage with `MINIO_ENDPOINT`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`, `MINIO_BUCKET`, and `MINIO_REGION`. Defaults are for local development only; replace credentials in production. See [private deployment](docs/private-deployment.md) for ports, data persistence, backup, and full deployment steps.

### Local development

Prerequisites: PostgreSQL 16 and the Node.js / pnpm versions required by the repository.

```bash
docker run --name zcode-local-account-pg \
  -e POSTGRES_USER=zcode -e POSTGRES_PASSWORD=zcode \
  -e POSTGRES_DB=zcode_local_account -p 5432:5432 -d postgres:16
export LOCAL_ACCOUNT_DATABASE_URL=postgres://zcode:zcode@127.0.0.1:5432/zcode_local_account

pnpm dev:local-account:db:init
pnpm dev:local-account:user add --username admin --name "Admin" --role admin

# Start the account service and Desktop together
pnpm dev:local-account:stack
# Or start Web
pnpm dev:local-account:stack:web
```

Or run them in two terminals:

```bash
pnpm dev:local-account
pnpm dev:desktop:test:local-account
# or pnpm dev:web:local-account
```

Default ports: API `4780`, authorize page `4743`, and admin console `https://127.0.0.1:4782/admin`. The admin console uses a self-signed certificate; trust it on first visit. Only users created with `--role admin` can sign in.

`LOCAL_ACCOUNT_DATABASE_URL` can also live in `.env.development.local`; `.env`, `.env.local`, and `.env.*.local` are not committed.

### Admin console

The admin console at `https://127.0.0.1:4782/admin` covers:

- users, roles, organizations, and permissions;
- model providers / gateway configuration, usage, and quotas;
- feedback, attachments, and status notifications;
- internal plugin marketplace catalog, package upload/import, and publishing;
- client installers, manual update configuration, and the auto-update feed;
- deployment links for docs, community, feedback, terms, and privacy.

### Internal plugin marketplace

The account service exposes `GET /plugin-marketplace/marketplace.json` and `/plugin-marketplace/assets/*`. Point the client at it with:

```bash
ZCODE_PLUGIN_MARKETPLACE_URL=http://127.0.0.1:4780/plugin-marketplace/marketplace.json
ZCODE_PLUGIN_MARKETPLACE_ID=zcode-plus
ZCODE_PLUGIN_ASSETS_BASE_URL=http://127.0.0.1:4780/plugin-marketplace/assets
```

`ZCODE_PLUGIN_MARKETPLACE_ID` must be an independent id and must not reuse the official `zcode-plugins-official`. The server reads `LOCAL_ACCOUNT_PLUGIN_MARKETPLACE_DIR`, which contains `marketplace.json` and `assets/`. The admin page `/admin/plugin-marketplace` imports zips, validates manifests and components, manages icons, and publishes through a draft catalog.

### Client updates

The admin page `/admin/client-packages` uploads installers per platform and manages the latest version, download URLs, and auto-update feed. Admin values take precedence; `LOCAL_ACCOUNT_CLIENT_LATEST_VERSION`, `LOCAL_ACCOUNT_CLIENT_PACKAGE_KEY*`, and `LOCAL_ACCOUNT_CLIENT_DOWNLOAD_URL*` act as fallbacks. See [private auto update](docs/desktop/private-auto-update.md) and [manual updates](docs/desktop/manual-client-update.md).

### Product docs

The Help menu's Product docs entry opens `/help/docs`, which renders the bundled snapshot of the official Chinese ZCode docs: 29 pages with local images and video, with no runtime dependency on the official site. Refresh the snapshot with:

```bash
pnpm sync:help-docs
```

Review the diff under `scripts/local-account-service/help-docs/` and commit it. The sync script refetches official pages, extracts the article body, rewrites links, and downloads media.

### Feedback and usage

- Built-in feedback: `/feedback`; submissions go to the self-hosted database and attachments to S3-compatible storage such as MinIO.
- Admin feedback: `/admin/feedback`; configure Feishu/WeCom bots or a generic webhook, with `LOCAL_ACCOUNT_FEEDBACK_WEBHOOK_URL` as an environment fallback.
- Client usage is reported to `/api/v1/usage/report` and aggregated by account and model in the admin console.

### Production deployment

See [private deployment](docs/private-deployment.md) for production setup, reverse proxy, MinIO, TLS, and database initialization. Build and launch scripts live in `scripts/deploy/`. All available environment variables and defaults are listed in [.env.example](.env.example).

## Branch model and syncing upstream

The repository is a GitHub fork of [ZCode](https://github.com/zai-org/ZCode), with the following branches:

| Branch / ref        | Purpose                                                | Relationship to upstream                                                                                |
| ------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `main`              | Default branch with the Zcode-Plus intro               | Upstream `main` plus the Zcode-Plus README; identical to upstream except `README.md` and `README.en.md` |
| `release/<version>` | Private release branch; daily development happens here | Based on the matching upstream version and carries all private commits; currently `release/4.0.0`       |
| `v<version>` tag    | Version marker                                         | Mirrors `zai-org/ZCode` release tags and points to the same commit                                      |

`main` only follows upstream updates; private code, deployment configuration, and release builds live on `release/<version>`.

`origin` points at the fork `oulongping/Zcode-Plus`, `upstream` points at `zai-org/ZCode`, and `ghfast` mirrors upstream. If a fresh clone lacks the upstream remote, add it first:

```bash
git remote add upstream https://github.com/zai-org/ZCode.git
```

After upstream updates:

```bash
pnpm sync:upstream
```

The script ships with the private release branch, so run it from `release/<version>`. It fetches upstream `main` and tags, temporarily switches to `main`, merges upstream while keeping the Zcode-Plus README, verifies that only the README files differ, pushes to `origin`, and switches back. If upstream also changed the README, the script stops; run `git checkout --ours README.md README.en.md`, commit, and rerun. Useful flags:

- `--no-push`: fetch and merge into local `main` without pushing
- `--remote ghfast`: fetch through the mirror

To update the private branch:

```bash
git switch release/4.0.0
git merge main
```

When a new upstream version is released, create `release/<new-version>` from the updated `main`, then merge the previous release branch to carry the private commits forward.

## Configuration

The root [.env.example](.env.example) provides sample service URLs and build configuration. Copy it to `.env` as needed and place local overrides in `.env.local`. Select the Desktop development environment with `dev:desktop:test` or `dev:desktop:prod`. Private deployment settings (`LOCAL_ACCOUNT_*`, `ZCODE_PLUGIN_*`, `MINIO_*`, `VITE_ZCODE_*`) are also collected in `.env.example`.

| Setting                              | Purpose                                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| `ZCODE_DATA_BASE_DIR`                | Base directory for application data, stored under its `.zcode/` subdirectory            |
| `ZCODE_SERVER_WORKSPACE`             | Workspace path for the Web backend                                                      |
| `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` | Path to a local provider configuration file; uses the built-in configuration when unset |
| `ZCODE_DIST_BASE_URL`                | Download base URL used by the CLI distribution installer                                |

Runtime variables can be set explicitly in the environment of the startup command. See [config/README.md](config/README.md) for the default configuration shipped with the client.

## Packaging

See [third-party/README.md](third-party/README.md) for notice generation, distribution checks, and where the notices are included in each distribution.

### Desktop

```bash
pnpm bundle:desktop

# Set the target platform and CPU architecture
pnpm bundle:desktop -- --os win --arch x64

pnpm bundle:desktop -- --help
```

The default target is macOS arm64, and the default output directory is `packages/desktop/dist/`. `--os` accepts `mac`, `win`, or `linux`; `--arch` accepts `x64` or `arm64`. Packaging and signing require the tools and configuration for the target platform.

### Zcode-Plus CLI distribution

Run `pnpm build:zcode` to build the CLI/TUI, backend, and Web client, collect the TUI native libraries, workers, and runtime dependencies, then assemble the distribution. Running the distribution still requires Node.js; use the version specified in `mise.toml`.

Before packaging, set the download base URL with `ZCODE_DIST_BASE_URL` in `.env`, `.env.local`, or the process environment, or pass it through `--base-url`. The URL below is a placeholder; replace it with your hosting URL when publishing:

```bash
pnpm build:zcode --base-url https://downloads.example.com/zcode/

# When ZCODE_DIST_BASE_URL is already configured
pnpm build:zcode

# Repackage existing Agent, backend, and Web build outputs
pnpm build:zcode --skip-build

# Show options for the version, output directory, and more
pnpm build:zcode --help
```

The version defaults to the root `package.json` version. Output is written to `dist/zcode/`:

- `releases/<version>/zcode-<version>.tar.gz`: runtime package.
- `releases/<version>/sha256.txt`: checksum file.
- `latest.json` and `install.sh`: version index and installer.

Upload the entire directory to the configured download base URL. The installer downloads the runtime package from that URL, installs it to `~/.zcode/runtime` by default, and creates the `zcode` command in `~/.local/bin`. Override these directories with `ZCODE_DIST_HOME` and `ZCODE_DIST_BIN_DIR`, respectively.

Existing Lite users should switch to the new build command, environment variables, and installer. Installation does not remove old Lite directories or migrate/delete session data.

To test a packaged build locally, extract and run it directly without uploading or installing it:

```bash
zcode_version=$(node -p "require('./dist/zcode/latest.json').version")
mkdir -p dist/zcode/debug
tar -xzf "dist/zcode/releases/$zcode_version/zcode-$zcode_version.tar.gz" \
  -C dist/zcode/debug
# Start the TUI by default
node dist/zcode/debug/zcode/bin/zcode.mjs

# Start Web mode
node dist/zcode/debug/zcode/bin/zcode.mjs --web \
  --workspace "$PWD" --port 3030 --no-open
```

Open `http://127.0.0.1:3030` to validate the complete flow, with one backend serving the Web pages and running the Agent. The port must be available; if `pnpm dev:web` is already running, choose another `--port`.

## Repository Structure

| Directory                                            | Responsibility                                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `packages/desktop`                                   | Electron Main, Host, Renderer, and desktop packaging                                    |
| `packages/web`                                       | Web client                                                                              |
| `packages/server`                                    | HTTP / WebSocket services and remote connections                                        |
| `packages/zcode-server-cli`                          | Standalone server startup and process management                                        |
| `packages/ui`                                        | Shared React components, hooks, and Zustand state                                       |
| `packages/services`                                  | Business services and persistence                                                       |
| `packages/shared`, `packages/rpc`, `packages/client` | Shared protocols and types, RPC framework, and Agent client SDK                         |
| `packages/provider`, `packages/provider-node`        | Common provider capabilities and Node implementations                                   |
| `apps/zcode-cli`                                     | Agent CLI, TUI, runtime, and tools                                                      |
| `scripts/local-account-service`                      | Private account service, admin console, plugin marketplace, and docs                    |
| `scripts`, `config`, `third-party`                   | Build and maintenance scripts, built-in configuration, and third-party notice materials |

## Project Notice

See [NOTICE.md](NOTICE.md) for feature and promotion scope, maintenance policy, execution and data risks, licensing, and third-party copyright information.
