# Run Hyena on Render and Aiven

[Hosted API](https://hyena-api-np3j.onrender.com/) · [Admin dashboard](https://hyena-api-np3j.onrender.com/admin/) · [Software design](../../doc/Hyena_App_SDD.md)

## Configure the service

Connect the repository's `master` branch using [render.yaml](../../render.yaml). The Node service uses root `backend`, build `npm ci --omit=dev`, start `npm start`, and health check `/health/db`. For a manually configured service mirror those settings, set `NODE_ENV=production`, and match the Blueprint's Node version. Render supplies `PORT`. No Render database or persistent disk is required.

| Private environment setting | Value |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | Aiven PostgreSQL connection settings, with no URL scheme in the host. |
| `DB_USER`, `DB_PASSWORD` | Aiven database credentials. The role needs permission to apply schema migrations. |
| `DB_SSL_CA` | Aiven PEM CA certificate including BEGIN/END lines. Multiline or escaped newlines are accepted. Keep TLS verification enabled. |
| `CURATOR_API_KEY` | Private bearer key for server-side curation; generate and store it privately. |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH` | Private dashboard settings. Run `node scripts/create-admin-password.js` locally from `backend/`; set the full hash, then sign in using the original password. `ADMIN_NOT_CONFIGURED` means these settings need attention. |

If the database restricts IPs, allow the required Render outbound addresses using the provider's current guidance. Don't copy a local CA file path or secrets into the app. Use the [local setup](../readme.md) to initialize a new database; never rerun bootstrap SQL against an existing service. Startup applies pending migrations and fails if migration work cannot complete. No seed or catalog reset is part of deployment.

## Verify a rollout

1. Check `/health` and `/health/db`, then verify `/api/v1/categories`. A process health response alone does not test database connectivity.
2. Check `/api/v1/experiences?latitude=43.8231&longitude=-111.7924&radiusMiles=10&window=all&limit=5` and load `/admin/`. Use a staging/local service for submitting, approving or rejecting test events.
3. Use the trailing-slash hosted HTTPS URL for Android. The current service is the app's default. If building against another host, set `HYENA_API_BASE_URL` in Gradle properties or pass it with `-P`, then rebuild.
4. With the local service stopped, verify Home and event detail loading on mobile data and local Saved access offline. Do not assume the hosted service is down on the first delayed response: the configured free service can sleep while idle.

Follow the SDD's release checks before distributing a build. A backend deploy does not update the installed Android app.
