# dakiya-backend

Django API for Dakiya. Runs in Docker behind a reverse proxy and Authelia (LDAP/forward-auth).

## Stack

- Django 5.2 LTS, Python 3.12
- MariaDB 11.4 through PyMySQL (pure Python driver, no C build tools needed)
- Redis for the Django cache
- gunicorn in production, WhiteNoise for static files

## Apps

| App | Contents |
|---|---|
| `accounts` | Custom `User` model, Authelia forward-auth headers, LDAP directory sync, and admin API |
| `workspaces` | Workspaces, members, collections, folders, requests, environments, variables, encrypted secrets, access rules, REST API |
| `feedback` | Feedback tickets, replies, and image attachments (users see their own; admins see and manage all) |
| `analytics` | Usage events (`POST /api/usage/send/`), hourly rollup (`manage.py rollup_usage`), and admin dashboard (`GET /api/analytics/`) |
| `config` | Settings, encryption helpers, URLs, `/healthz/` |

## Access model

- **Workspace roles:** `viewer`, `editor`, `admin`. Set per workspace member.
- **Collection shares:** a direct role on one collection, for users who should not see the whole workspace.
- **Effective role:** the higher of the inherited workspace role and the direct collection role. Rules are in `workspaces/permissions.py`.

## Environment variables

| Variable | Purpose |
|---|---|
| `DJANGO_DEBUG` | Set to `1` for local development. When off, `DJANGO_SECRET_KEY` and `DAKIYA_ENCRYPTION_KEY` are required. |
| `DJANGO_SECRET_KEY` | Django signing key. Required in production. |
| `DJANGO_ALLOWED_HOSTS` | Comma-separated hostnames (default `localhost,127.0.0.1`). |
| `DJANGO_CSRF_TRUSTED_ORIGINS` | Comma-separated trusted origins for CSRF checks. |
| `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_HOST`, `DB_PORT` | MariaDB connection settings (defaults: `dakiya` / `dakiya` / empty / `127.0.0.1` / `3306`). |
| `REDIS_URL` | Redis cache URL (default `redis://127.0.0.1:6379/0`). |
| `DAKIYA_ENCRYPTION_KEY` | Key encrypting secret variable values and request credentials at rest (`config/encryption.py`). Required in production. Back it up separately from database backups—without it secrets cannot be read. |
| `DAKIYA_ENCRYPTION_OLD_KEYS` | Comma-separated previous encryption keys accepted for decrypting values during key rotation. |
| `LDAP_URL` | LDAP server URL for user and group management (default empty). |
| `LDAP_BASE_DN` | Base DN for directory lookups (default `dc=dakiya,dc=local`). |
| `LDAP_BIND_DN` | Service account DN used by the backend to write users and role groups. |
| `LDAP_BIND_PASSWORD` | Password for `LDAP_BIND_DN`. |
| `DAKIYA_DIRECTORY_CLASS` | Directory backend class (default `accounts.directory.LdapDirectory`). |

## Local development

Requires Python 3.12, MariaDB 11.4, and Redis. Set `max_allowed_packet=64M` (`67108864` bytes) in MariaDB so 25 MB request bodies fit (Django's `DATA_UPLOAD_MAX_MEMORY_SIZE` is 40 MB to leave room for JSON escaping; see `.github/workflows/ci.yml`).

**Unix / macOS (bash/zsh):**

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
export DJANGO_DEBUG=1
python manage.py migrate
python manage.py test
python manage.py runserver
```

**Windows (PowerShell):**

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:DJANGO_DEBUG = "1"
python manage.py migrate
python manage.py test
python manage.py runserver
```

Without `DJANGO_DEBUG=1`, the app refuses to start unless `DJANGO_SECRET_KEY` and `DAKIYA_ENCRYPTION_KEY` are set.

Run the tests against MariaDB via Docker (or let GitHub Actions run them automatically via `.github/workflows/ci.yml`).

## Container

```bash
docker build -t dakiya-backend:local .
```

The container runs migrations, then starts gunicorn on port 8000 (with `--timeout 120`, `--graceful-timeout 30`, `--max-requests 1000`, and `--max-requests-jitter 100`). It runs as a non-root user and exposes a `HEALTHCHECK` against `http://127.0.0.1:8000/healthz/`.

## Usage analytics

`analytics/` powers the admin dashboard (`GET /api/analytics/`, admins only). The app reports each sent request to `POST /api/usage/send/` (ids, method, status class; no URLs or bodies). `manage.py rollup_usage` summarises events into `HourlyUsage` (schedule it hourly via cron or a container scheduler). Raw events are kept 90 days. Tests: `python manage.py test analytics`.
