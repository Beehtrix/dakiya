# fiberline-backend

Django API for Fiberline. Runs in Docker behind Caddy and Authelia (see [fiberline-iac](../fiberline-iac)).

## Stack

- Django 5.2 LTS, Python 3.12
- MariaDB 11.4 through PyMySQL (pure Python driver, no C build tools needed)
- Redis for the Django cache
- gunicorn in production, WhiteNoise for static files

## Apps

| App | Contents |
|---|---|
| `accounts` | Custom `User` model. Sign-in is through Authelia (LDAP) |
| `workspaces` | Workspaces, members, collections, folders, requests, environments, variables, access rules |
| `config` | Settings, URLs, `/healthz/` |

## Access model

- **Workspace roles:** `viewer`, `editor`, `admin`. Set per workspace member.
- **Collection shares:** a direct role on one collection, for users who should not see the whole workspace.
- **Effective role:** the higher of the inherited workspace role and the direct collection role. Rules are in `workspaces/permissions.py`.

## Local development

Requires Python 3.12 and a running MariaDB, or the full stack from `fiberline-iac`.

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:DJANGO_DEBUG = "1"
python manage.py migrate
python manage.py test
python manage.py runserver
```

Without `DJANGO_DEBUG=1`, the app refuses to start unless `DJANGO_SECRET_KEY` is set.

Run the tests against MariaDB through Docker (the same setup as production):

```bash
cd ../fiberline-iac
scripts/up.sh
docker compose run --rm --no-deps backend python manage.py test
```

## Container

```bash
docker build -t fiberline-backend:local .
```

The container runs migrations, then starts gunicorn on port 8000. It runs as a non-root user.

## Open items

- Read Authelia's `Remote-User` and `Remote-Groups` headers and map them to users and global roles.
- Encrypt secret variables and auth credentials at rest (`Variable.is_secret`, `ApiRequest.auth_config`).
- REST API endpoints (Django REST Framework planned) for workspaces, collections, requests, environments and sharing.

## Usage analytics

`analytics/` powers the admin dashboard (`GET /api/analytics/`, admins only). The app reports each sent request to `POST /api/usage/send/` (ids, method, status class; no URLs or bodies). `manage.py rollup_usage` summarises events into `HourlyUsage` and is run hourly by the `scheduler` service in `fiberline-iac`. Raw events are kept 90 days. Tests: `python manage.py test analytics`.
