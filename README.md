# Hyena

Hyena is an Android community calendar for finding nearby events, activities, and local specials. Use Home to filter by distance, time, category, or price. Save an event or set a reminder without creating an account. Community submissions enter a private review queue before publication.

The app uses Kotlin, Jetpack Compose, and Material 3. A Node.js/Express API on Render serves event and review data stored in PostgreSQL on Aiven.

## Download for Android

[Download Hyena 1.0 Preview 2 (APK)](https://github.com/omgitzjoe/HyenaApp/releases/download/v1.0.0-preview.2/Hyena-1.0-preview.2.apk) · 5.6 MB · Android 9 or newer

This signed preview is for direct installation and testing. It uses a different signing key from Preview 1 and Android Studio debug builds, so it cannot update either in place. To keep your saved events, try it on a device without Hyena installed rather than uninstalling your current copy.

## Where to start in the code

- **Find events:** Android `ui/home/` owns the screen and filters; `discovery/` sends the search to `backend/services/discovery.js`.
- **Save events:** Android `ui/saved/` shows the list and calendar; `saved/` stores and refreshes events on the phone. `reminders/` schedules Android notifications.
- **Submit or import events:** Android `ui/submit/` sends drafts for review. The backend reads public feeds separately from reviewing or publishing events.

## Documentation

- [Software Requirements Specification](doc/Hyena_App_SRS.md): release scope, user and admin behavior, and acceptance checks.
- [Software Design Description](doc/Hyena_App_SDD.md): architecture, API, storage, imports, and verification.
- [Local event source inventory](doc/Local_Event_Source_Inventory.md): connected providers and the results of investigating additional calendars.
- [Backend setup](backend/readme.md) and [Render runbook](backend/deploy/render.md): local and hosted configuration.

## Run and verify

- **Android:** Open this repository in Android Studio, sync Gradle, and run on API 28 or later. The default API points to the hosted HTTPS service. Set the `HYENA_API_BASE_URL` Gradle property to test against a different backend.
- **Backend tests:** From `backend/`, run `npm ci` then `npm test` on Node.js 24. Tests use local fixtures; no production database credentials are needed.
