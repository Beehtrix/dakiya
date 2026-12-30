# dakiya

**Self-hosted API client with a lightweight Tauri v2 desktop app and Django REST backend.**

[![CI](https://github.com/aria-dev/dakiya/actions/workflows/ci.yml/badge.svg)](https://github.com/aria-dev/dakiya/actions/workflows/ci.yml)
[![Desktop](https://img.shields.io/badge/desktop-Tauri%20v2%20%2B%20Rust-DEA584?logo=rust&logoColor=white)](desktop/)
[![Backend](https://img.shields.io/badge/backend-Django%205.2%20%2B%20Python-092E20?logo=django&logoColor=white)](backend/)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

`dakiya` *(named after the Hindi/Urdu word for mail carrier)* is a team-friendly, self-hosted alternative to Postman. It pairs a fast, zero-bundler Tauri v2 desktop client with a Django backend that keeps workspaces, environments, and encrypted secrets on your own infrastructure.

---

## Features

- **Full request builder** — `GET`/`POST`/`PUT`/`PATCH`/`DELETE` and custom methods, params, headers, auth, and body types (`none`, raw JSON/XML/text, `x-www-form-urlencoded`, `form-data`, and binary uploads up to 25 MB).
- **Rich response viewer** — Syntax-highlighted JSON/XML/HTML, Beautify & lint, binary previews, a sandboxed **Visualize** tab (`dkpreview` scheme, no scripts/forms), and a request console.
- **Code snippets** — Instant generation for cURL, Node.js (`fetch`), Python (`requests`), and Bash with secret masking enabled by default.
- **Team workspaces & RBAC** — Workspaces (`viewer`, `editor`, `admin`), nested folders, public/private visibility, direct collection sharing, saved responses, and presence indicators.
- **Environments & encrypted secrets** — Variables and request credentials are encrypted at rest with key rotation support (`rotate_encryption_key`) and masked for viewers.
- **Built-in admin tools** — User management (CSV import, forced password change, beta tester role), feedback tickets with screenshot storage, and hourly usage analytics.
- **Postman import** — Import collections and environments via `manage.py import_postman`.
- **No Electron bloat** — Plain HTML/CSS/JS frontend with Rust/Tauri v2 handling HTTP requests directly (no browser CORS limits) and OS keyring credential storage.

## Repository layout

```text
dakiya/
├── desktop/                    # Tauri v2 + Rust desktop client (plain HTML/CSS/JS)
│   ├── src/                    # Frontend, snippet generator, XML tools, themes
│   ├── src-tauri/              # Rust backend, HTTP proxy, keyring, updater config
│   └── tests/                  # Node unit tests for editing, snippets, and XML
├── backend/                    # Django 5.2 REST API (Python 3.12, MariaDB, Redis)
│   ├── accounts/               # Custom User model, Authelia/LDAP directory, admin API
│   ├── workspaces/             # Workspaces, collections, sharing, encryption, import
│   ├── feedback/               # Feedback tickets and screenshots
│   └── analytics/              # Usage events, hourly rollup, admin dashboard API
├── docs/                       # Documentation
└── .github/workflows/ci.yml    # JS tests, Django tests (MariaDB + Redis), Rust check
```

## Quick start

### Desktop (`desktop/`)

Requires Rust (stable) and Tauri v2 prerequisites on Windows:

```powershell
# Run JS unit tests (any OS with Node)
node desktop/tests/editing.test.js
node desktop/tests/snippets.test.js
node desktop/tests/xml.test.js

# Run or build the desktop app
cd desktop/src-tauri
cargo tauri dev
cargo tauri build
```

Configure the backend URLs via `DAKIYA_API_URL` and `DAKIYA_AUTH_URL` (defaults to `https://api.dakiya.localhost` and `https://auth.dakiya.localhost`). To enable signed OTA updates, generate a minisign keypair and update `plugins.updater.pubkey` and `bundle.createUpdaterArtifacts` in [desktop/src-tauri/tauri.conf.json](desktop/src-tauri/tauri.conf.json).

### Backend (`backend/`)

Requires Python 3.12, MariaDB 11.4, and Redis:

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

## Security design

- **Isolated HTTP clients** — Requests sent by the user run through a separate `reqwest` client with no `dakiya` session cookies, preventing session leakage to third-party APIs.
- **Host-restricted proxy** — The webview can only call `/api/*` on the configured backend host.
- **Sandboxed HTML previews** — The Visualize tab serves responses from an isolated `dkpreview` URI scheme with scripts and forms disabled by CSP.
- **Encryption at rest** — Secret variables and auth configs are encrypted with `DAKIYA_ENCRYPTION_KEY` (rotation supported via `DAKIYA_ENCRYPTION_OLD_KEYS`).
- **OS keyring** — Session credentials are stored in the native keyring per server and account.

## License

[MIT](LICENSE) © 2026 aria-dev
