<p align="center">
  <img src="docs/assets/dakiya-logo.png" alt="dakiya logo" width="112" height="112" />
</p>

<h1 align="center">dakiya</h1>

<p align="center">
  <strong>Lightweight API client for Windows &amp; macOS — run it solo with zero setup, or self-host for your whole team.</strong>
</p>

<p align="center">
  <a href="https://github.com/aria-dev/dakiya/actions/workflows/ci.yml"><img src="https://github.com/aria-dev/dakiya/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="desktop/"><img src="https://img.shields.io/badge/desktop-Tauri%20v2%20%2B%20Rust-DEA584?logo=rust&logoColor=white" alt="Desktop" /></a>
  <a href="desktop/"><img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-4b4237" alt="Platform" /></a>
  <a href="backend/"><img src="https://img.shields.io/badge/backend-Django%205.2%20%2B%20Python-092E20?logo=django&logoColor=white" alt="Backend" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green.svg" alt="License: MIT" /></a>
</p>

<p align="center">
  <code>dakiya</code> <em>(Hindi/Urdu for mail carrier)</em> is a fast, no-Electron alternative to Postman. <strong>No backend, no Docker, no account required</strong> — launch the desktop app, click <strong>Continue without account</strong>, and start sending requests immediately. When your team needs shared workspaces and encrypted secrets, connect it to the optional Django backend on your own infrastructure.
</p>

<br />

<p align="center">
  <img src="docs/assets/screenshot-dark-snippets.png" alt="Dakiya dark theme with request builder, JSON response, and Python code snippet sidebar" width="96%" />
  <br />
  <sub><strong>Dark theme</strong> — Request builder, syntax-highlighted JSON response, and live code snippet generator (cURL, Node.js, Python, Bash, and more)</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/assets/screenshot-light-request.png" alt="Dakiya warm paper light theme" width="100%" />
      <br />
      <sub><strong>Warm Paper light theme</strong> — Calm, distraction-free request &amp; response editor</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/assets/screenshot-dark-environments.png" alt="Dakiya environments and masked secrets" width="100%" />
      <br />
      <sub><strong>Environments &amp; secrets</strong> — Scoped variables with masked secret values</sub>
    </td>
  </tr>
</table>

---

## Two ways to use Dakiya

| Mode | Infrastructure needed | Best for |
| --- | --- | --- |
| **Local Mode *(standalone)*** | **None.** Just the desktop app. | Solo developers, quick API testing, offline work. Click **Continue without account** (or launch with `DAKIYA_LOCAL=1`). Starts with a pre-seeded sample workspace and persists everything locally to `local-data.json`. |
| **Self-hosted Team Mode** | Django backend + MariaDB + Redis | Teams that want shared workspaces, RBAC (`viewer` / `editor` / `admin`), direct collection sharing, secrets encrypted at rest, Authelia/LDAP sign-in, feedback tickets, and usage analytics. |

## Features

- **Zero-setup Local Mode** — Works out of the box with no server, no login, and no telemetry; full CRUD for workspaces, collections, folders, requests, saved responses, environments, and variables stored atomically on disk.
- **Full request builder** — `GET`/`POST`/`PUT`/`PATCH`/`DELETE` and custom methods, params, headers, auth, and body types (`none`, raw JSON/XML/text with comment stripping, `x-www-form-urlencoded`, `form-data`, and binary uploads up to 25 MB).
- **Rich response viewer** — Syntax-highlighted JSON/XML/HTML, Beautify & lint, binary previews, a sandboxed **Visualize** tab (`dkpreview` scheme, no scripts/forms), and a request console.
- **Code snippets** — Instant generation for cURL, Node.js (`fetch`), Axios, Python (`requests`), Go, C#, PHP, Ruby, Bash, and PowerShell with secret placeholders enabled by default.
- **Team workspaces & RBAC** *(Team Mode)* — Public/private workspaces, nested folders, direct collection sharing, saved responses, and presence indicators.
- **Environments & encrypted secrets** — Variables and request credentials are encrypted at rest in Team Mode (with key rotation via `rotate_encryption_key`) and masked for read-only viewers.
- **Admin & import tools** *(Team Mode)* — CSV user import, forced password change, beta tester role, feedback tickets with screenshots, hourly usage analytics, and Postman collection import (`manage.py import_postman`).
- **Native & lightweight** — Plain HTML/CSS/JS frontend with Rust/Tauri v2 handling HTTP directly (no browser CORS limits), native macOS titlebar & menu bar (`⌘` shortcuts), and native OS keyring storage (Windows Credential Manager, macOS Keychain, Linux Secret Service).

## Quick start

### Standalone desktop (no backend required)

Download the Windows (`.exe`) or macOS (`.dmg`) installer from the [latest release](https://github.com/aria-dev/dakiya/releases/latest), or build locally from source:

> **macOS note (unsigned build):** macOS builds are currently ad-hoc signed rather than Apple-notarized. After dragging **Dakiya.app** into `/Applications`, run once if Gatekeeper blocks a browser download:
>
> ```bash
> xattr -dr com.apple.quarantine /Applications/Dakiya.app
> ```

```bash
# Requires Rust (stable) and Tauri v2 prerequisites
# (MSVC + WebView2 on Windows, Xcode Command Line Tools on macOS)
cd desktop/src-tauri
cargo run

# Jump straight into Local Mode (skip the sign-in screen)
DAKIYA_LOCAL=1 cargo run
```

Click **Continue without account** on the sign-in screen to open your local workspace immediately. Local data is stored in:
- **macOS:** `~/Library/Application Support/com.dakiya.desktop/local-data.json`
- **Windows:** `%LOCALAPPDATA%\com.dakiya.desktop\local-data.json`

### Running tests

```bash
# Desktop JS unit tests (any OS with Node)
node desktop/tests/editing.test.js
node desktop/tests/snippets.test.js
node desktop/tests/xml.test.js
node desktop/tests/request-utils.test.js

# Desktop Rust unit tests
cargo test --manifest-path desktop/src-tauri/Cargo.toml --locked
```

### Optional self-hosted backend (`backend/`)

Requires Python 3.12, MariaDB 11.4 (with `max_allowed_packet=64M` for 25 MB raw body tests), and Redis. See [backend/README.md](backend/README.md) for full configuration and environment variables:

```bash
cd backend
python -m venv .venv
source .venv/bin/activate   # or .\.venv\Scripts\Activate.ps1 on Windows
pip install -r requirements.txt

export DJANGO_DEBUG=1
export DB_NAME=dakiya DB_USER=dakiya DB_PASSWORD=dakiya DB_HOST=127.0.0.1
python manage.py migrate
python manage.py test
python manage.py runserver
```

Or build the container:

```bash
docker build -t dakiya-backend:local backend/
```

Point the desktop app at your server directly from the **Servers** page (click **Change…** on the sign-in screen, or **Servers…** in the menu), or set `DAKIYA_API_URL` and `DAKIYA_AUTH_URL` at launch.

## Repository layout

```text
dakiya/
├── desktop/                    # Tauri v2 + Rust desktop client (plain HTML/CSS/JS)
│   ├── src/                    # Frontend, request utils, snippets, XML tools, themes
│   ├── src-tauri/              # Rust backend, HTTP proxy, Local Mode store, keyring, icons
│   └── tests/                  # Node unit tests (editing, snippets, xml, request-utils)
├── backend/                    # Optional Django 5.2 REST API (Python 3.12, MariaDB, Redis)
│   ├── accounts/               # Custom User model, Authelia/LDAP directory, admin API
│   ├── workspaces/             # Workspaces, collections, sharing, encryption, import
│   ├── feedback/               # Feedback tickets and screenshots
│   └── analytics/              # Usage events, hourly rollup, admin dashboard API
├── docs/assets/                # Vector logo source (SVG/PNG) and README screenshots
└── .github/workflows/          # CI (JS, Django, Windows & macOS Rust) + Release (.exe & .dmg)
```

## Security design

- **Isolated HTTP clients** — Requests sent by the user run through a separate `reqwest` client with no `dakiya` session cookies, preventing session leakage to third-party APIs.
- **Scoped TLS exceptions** — Per-host certificate bypasses refuse redirects to any other host.
- **Host-restricted proxy** — In Team Mode, the webview can only call `/api/*` on the configured backend origin (strictly validated with `reqwest::Url`).
- **Sandboxed HTML previews** — The Visualize tab serves responses from an isolated `dkpreview` URI scheme with scripts and forms disabled by CSP.
- **Encryption at rest** — Secret variables and auth configs are encrypted with `DAKIYA_ENCRYPTION_KEY` (rotation supported via `DAKIYA_ENCRYPTION_OLD_KEYS`) and masked for read-only viewers.
- **OS keyring** — Session credentials are stored in the native OS keyring per server and account.

## License

[MIT](LICENSE) © 2026 aria-dev
