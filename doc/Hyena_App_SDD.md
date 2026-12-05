# Hyena App Software Design Description

**Version:** 2.0
**Date:** November 30, 2026
**Author:** Joseph Tolley

## 1. Architecture

This design implements the [SRS](Hyena_App_SRS.md). Code, migrations and tests are the exact contract where this document uses summaries.

- **Android:** Kotlin, Jetpack Compose and Material 3. Home combines discovery and search. Details, Saved (list/calendar), Submit event and appearance controls complete the visitor workflow. There is no separate Explore screen, area picker, visitor login, or server-owned Saved list.
- **Backend:** Node.js 24 and Express. The Android client uses versioned JSON routes; the same service hosts the private dashboard at `/admin/`. PostgreSQL on Aiven stores catalog and review data. Render builds the backend from `master`; Android is built and installed separately.
- **Organization:** On Android, start in `ui/home/` for finding events, `ui/saved/` for saved events, and `ui/submit/` for submissions. `discovery/` defines searches, `saved/` handles on-device storage and refresh, and `reminders/` handles Android alarms. `data/remote/` defines the API boundary. Backend `routes/` handles HTTP, `validation/` checks inputs, and `services/` contains discovery, recurrence, review, import, and venue rules.

## 2. Discovery and schedule design

The Android location tracker asks for a foreground fix and sends coordinates, the selected radius and the viewer's IANA zone. No device location is stored in the app's preference snapshot. App preferences preserve applied filters and Light/Dark mode, and the client removes obsolete category IDs when it refreshes category choices.

The discovery service applies SQL text, category, and price predicates to active experiences and venues, filters by straight-line radius, then evaluates schedules before sorting and limiting. Category matching is an OR within the selected tags and is combined with the other filters. Other's category UUID remains in the API for saved filters; published listings have no explicit Other association. The Other clause matches an empty set of category associations. Duplicate cards are prevented by stable event IDs, including when several tags match.

Venue-local dates and start/end times plus an IANA zone describe the schedule. Zone comes from venue coordinates when not supplied, with America/Denver as the fallback. Occurrence calculations generate absolute instants for the requested window. The app and API support Today, Tomorrow, Calendar date, and All dates, displayed in that order. Today and Tomorrow use the viewer's day boundaries; Calendar and All dates exclude ended listings. Weekly times retain their wall-clock meaning across offset changes. Weekly end times earlier than start imply an overnight occurrence; one-time overnight events use explicit end dates. An omitted end uses a local day-end bound for filtering, not an invented end label.

## 3. Android data, reminders, and interface

| Concern | Design |
| --- | --- |
| Navigation and presentation | Home shows radius, filters and results. Cards include labels alongside category icons, schedule and price. Details offers native text sharing and coordinates-based directions with a web fallback when no maps app handles the intent. The launcher and header use bundled original generated hyena artwork; the wildlife reference photo is not bundled. |
| Venue selection | Nearby search uses the Home radius; Search all is explicit and works without a current fix. The app debounces query changes and cancels stale suggestions. A proposal needs city/state or a coordinate pair. A venue without coordinates has no reliable proximity or direction result. |
| Saved and device calendar | Saved snapshots, imported calendar records, reminders and preferences live on the device. Calendar import asks for read permission and merges identical occurrences; raw device calendar entries do not pass through the API. |
| Saved reconciliation | The client refreshes server-backed IDs independently of discovery filters and does not delete saved state on an unsuccessful response. It refreshes in the foreground and through a persisted background job subject to OS limits. An updated start reschedules alarms; confirmed withdrawal or cancellation clears stale alarms. |
| Reminder delivery | A reminder tracks a specific occurrence and its absolute trigger/end instants. Notification permission and channel state matter. Use exact idle alarms when permitted and an inexact fallback otherwise. Recovery handles reboot, app replacement and clock changes. An overdue reminder can post while the event is still active, not after it ends. The dashboard is not involved in notification delivery. |

## 4. Service API

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/experiences` | Filtered public discovery. Requires paired `latitude` and `longitude`; `radiusMiles` is 1–100, default 10. Accepts `q`, `window`, `date` for date mode, `timeZone`, `categoryIds` (comma-separated; legacy singular accepted separately), `price` (any/free/max), `maxPrice` for max mode, and `limit` (1–100). |
| `GET /api/v1/experiences/:id` | An available public listing. Pending, withdrawn and ended listings are not public. |
| `GET /api/v1/experiences/saved-refresh?ids=…` | Up to 100 IDs per request, with explicit unavailable IDs on success. |
| `GET /api/v1/categories` | IDs, names, slugs and optional icons, including the Other discovery filter. |
| `GET /api/v1/businesses` | Venue suggestions using `q` and optional scope; `searchAll=true` removes proximity scope. |
| `POST /api/v1/submissions` | Validated community draft with client request UUID. An equivalent retry returns the original receipt; changing a used request's details conflicts. |
| `POST /api/v1/reports` | Anonymous correction report, with reason/detail validation and rate limiting. A report does not automatically alter a listing. |
| `/admin/api/…` | Dashboard session, submissions, reports, venue search, feed candidates and feed updates. |
| `/api/v1/curator/…` | Separate server-side curator API protected by a bearer key. Do not use it from Android or expose its key to dashboard JavaScript. |
| `GET /health`, `GET /health/db` | Process and database checks, respectively. |

Example discovery request: `/api/v1/experiences?latitude=43.8231&longitude=-111.7924&radiusMiles=10&window=all`. Errors include an actionable message; missing location, invalid queries and revision conflicts have distinct failure paths.

## 5. Review, publication and imports

### Submission lifecycle

A community submission starts Pending. Approval validates event fields, venue and schedule, checks duplicates, and writes the public listing, schedules, category links and review decision in one transaction. Rejection must not publish an event. Approved edits keep the public experience ID. Undo restores Pending, withdraws an approved listing, and blocks automatic reapproval. Revisions protect against stale edits; the original request snapshot preserves retry identity after an administrator edits a draft.

The existing category/price **bulk edit** is one transaction: a stale or invalid item aborts the batch. Pending **Approve selected** and **Reject selected** use the same review rules as individual decisions and report results per selected entry. A failure on one entry leaves it untouched without rolling back independently successful reviews. Checked rows only; no change to current selection in the feed preview.

### Source lifecycle

The feed reader downloads and normalizes source events; the importer applies review and publication rules. The source adapters accept iCalendar, structured JSON/WordPress and the Madison Library calendar's HTML. [Source inventory](Local_Event_Source_Inventory.md) records what is connected and which other calendars were investigated. Feed identity is derived from source and provider occurrence ID; this prevents repeat import. Cross-source publication also compares normalized event/venue identity and schedule overlap. Distinct times or venues may represent different events.

Downloads are bounded and cached briefly, and individual source failures are isolated. The dashboard's **Check feeds** does not publish or queue anything. Selected new feed candidates can be reviewed in batches; a stale candidate is skipped rather than changing an existing listing. The separate scheduler runs on startup and hourly while the service is running. Eligible records may be published automatically. Incomplete candidates go to Pending; cancelled, civic/holiday notices, and unsupported source recurrence rules are not auto-published. Rejections persist for repeat prevention.

Recognized original category labels map to the five assignable tags. Unrecognized labels attach no tag. Structured schedule information wins; a missing start may be filled from a clear description time with a reliable date. Doors/registration, conflicting times and unsupported textual schedules are not treated as a start. Explicit all-day stays all-day. New venue matching uses existing venues, a reliable proposal, or bounded Photon/OpenStreetMap lookup; unknown coordinates are not fabricated.

Imported source details are captured separately from administrator overrides. Cancellations, schedule changes and venue/title changes become **Feed updates** when the provider changes. Applying a source update preserves unrelated editorial fields; dismissal acknowledges the source revision without changing the listing. One provider occurrence may not reschedule or cancel a curated weekly series. Corrections from visitors likewise require a human decision.

## 6. PostgreSQL and operations

| Tables | Responsibility |
| --- | --- |
| `businesses`, `experiences` | Venue data and public listing records, with active state. |
| `categories`, `experience_categories` | Reference list and many-to-many tags. Other remains a reference/filter, not an assignment. |
| `experience_schedules`, `experience_schedule_days` | One schedule per listing and optional weekday rows. |
| `event_submissions`, `feed_changes`, `event_reports` | Review history, source change alerts and corrections. These are not public listing endpoints. |
| `admin_sessions`, `venue_lookup_cache`, `schema_migrations` | Private session records, bounded lookup caching and applied migration tracking. |

See [the current schema](../backend/db/schema.sql) for keys and constraints. Fresh databases use the [bootstrap SQL](../backend/db/migrations/initial_schema.sql) then the migrations. Existing databases run ordered migrations only; do not replay the bootstrap or load legacy demo fixtures. Startup gates on migrations, which use a lock and transactional accounting. Retain inactive catalog identities and review history rather than deleting records solely because they passed the discovery window.

Hosted database credentials and the TLS certificate live in Render, not Android. Private dashboard credentials use a salted scrypt password hash. HTTPS, an HTTP-only Strict/Secure session cookie, origin checking and CSRF tokens protect hosted writes. For configuration and verification commands see the [Render runbook](../backend/deploy/render.md). Confirm backups and migration compatibility before production schema changes.

## 7. Verification

| Layer | Verification |
| --- | --- |
| Backend | Run `npm ci && npm test` from `backend/` on Node 24. Integration tests use local PostgreSQL-compatible fixtures for migrations, authorization, review/rollback, feed parsing, duplicates, recurrence and discovery. |
| Dashboard | In a local or staging service, check a mixed Pending batch, stale revisions, unselected rows, invalid times, tab switching and clear error results. Verify Check feeds is read-only and preview selection is independent. Do not use production listings as test mutations. |
| Android | Run `./gradlew :app:testDebugUnitTest :app:assembleDebug`; use `./gradlew :app:connectedDebugAndroidTest` with a device/emulator when applicable (`gradlew.bat` on Windows). Build the optimized APK with `./gradlew :app:assembleRelease` and smoke-test that build on a device before distribution. |
| Device | Check approximate/denied location, custom radius, date boundaries, large fonts, keyboard, Light/Dark and launcher masks. Upgrade in place and verify a saved item survives. On a clean Android 14+ install, test notification denial separately from exact-alarm access; verify the fallback and exact timing in different runs. Cross-check calendar deduplication and directions. |
| Deployment | Check `/health/db`, categories, a location-qualified discovery request and the live dashboard assets. Verify an HTTPS Android build over mobile data independently from a local server. Store distribution, signing, disclosure and any policy review are separate release steps. |
