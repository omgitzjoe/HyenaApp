# Hyena backend: local setup

See the [SDD](../doc/Hyena_App_SDD.md) for API behavior, data design, and the release checklist, and the [Render runbook](deploy/render.md) for hosted configuration.

## Set up a local instance

1. Use Node.js 24 with npm and a dedicated development PostgreSQL database reachable over verified TLS.
2. From `backend/`, run `npm ci`. If `.env` does not exist, copy [.env.example](.env.example) to `.env` (PowerShell: `Copy-Item .env.example .env`; Bash: `cp .env.example .env`).
3. Set the development database host, port, name, username, and password. Configure `DB_SSL_CA` with the PEM text or `DB_SSL_CA_PATH` with the CA file path, relative to `backend/` when not absolute. Keep credentials and local certificate files out of Git.
4. On a new, empty database, execute [initial_schema.sql](db/migrations/initial_schema.sql) once. Do not run it on an existing database. `npm start` runs the ordered migrations before listening on port 4010 by default; it does not reset or seed the database. Current seeds only add reference categories. Do not load the archived demo data into production.
5. For local dashboard access run `node scripts/create-admin-password.js`, then set `ADMIN_USERNAME` and `ADMIN_PASSWORD_HASH` in `.env` and restart. A separate curator key is only needed if using the server-side curator API. Generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` and set `CURATOR_API_KEY`.

Check `http://localhost:4010/health/db` before opening `http://localhost:4010/admin/`. `npm test` uses isolated fixtures and does not need `.env` or a live Aiven connection.

## Connect a test Android build

Set the `HYENA_API_BASE_URL` Gradle property to a trailing-slash URL. Use `http://10.0.2.2:4010/` from the standard Android emulator, or a reachable development-machine LAN address on a physical phone. Rebuild after changing the URL. Use the hosted HTTPS URL in distributed builds; database credentials and curator keys do not belong in Android.
