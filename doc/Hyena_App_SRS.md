# Hyena App Software Requirements Specification

**Version:** 2.0
**Date:** November 30, 2026
**Author:** Joseph Tolley
**Project:** BYU–Idaho Computer Science Senior Project

## 1. Purpose and scope

Hyena helps people find things to do nearby today, tonight, or on a chosen date. The system consists of an Android app, a hosted listing service, and a private review dashboard. Visitors do not need accounts. Community submissions and public calendar feeds supplement curated listings. The [Software Design Description](Hyena_App_SDD.md) explains the implementation.

An **experience** is a listing at a venue. An **occurrence** is a particular instance of that listing. A **submission** is a review record, not necessarily a public listing. Public accounts, promoted rankings, social features, ticketing, donations, in-app maps, and personalized recommendations are outside this release. Native directions may open an external maps app.

## 2. Functional requirements and acceptance

### Discovery and event details

| ID | Requirement | Acceptance check |
| --- | --- | --- |
| FR-01 | Browse and view details without signing in. | Install the app and reach Home without an account prompt. |
| FR-02 | Use foreground location and a selected radius rather than a named area. Offer preset distances and a custom 1–100 mile radius. | Deny permission and verify clear retry/settings guidance; grant approximate or precise permission and verify the chosen distance changes the results. |
| FR-03 | Exclude ended occurrences and venues outside the radius. Order results by occurrence start, then distance for tied times, before limiting. Show approximate straight-line distance. | Use two events at the same start and an earlier event outside the radius. Verify nearby events appear once and the closer tie appears first. |
| FR-04 | Offer Today first, followed by Tomorrow, Calendar date, and All dates. Display the schedule in device-local time. | Verify the picker order, confirm that older saved Now or Tonight filters reopen on Today without resetting other choices, and check that All dates excludes ended events. |
| FR-05 | Show the title, venue, schedule and available description, price, categories, and source. Offer sharing, a corrections form, and directions when applicable. | Check a listing with missing optional fields and one with coordinates. Reporting must not change the listing. |
| FR-06 | Search by title, description, venue, or category name. | Verify a matching search and a distinguishable empty result for a nonmatch. |
| FR-07 | Combine search, radius, date, category, and price. Multiple categories match any choice. Assignable categories are Entertainment, Arts, Fitness, Food, and Family; Other matches untagged listings and is not assignable. Free means zero, not an unknown price. | Check Arts + Other with known tagged and untagged listings. Verify Free excludes unknown prices and selecting two matching tags does not duplicate a listing. |
| FR-08 | Support one-time, all-day, and weekly schedules. Weekly schedules may repeat on multiple weekdays and have an optional final date. | Verify a one-time overnight event and a weekly event across a DST transition. The latter must keep the same venue-local start. |
| FR-13 | Distinguish loading, empty, and error states, with appropriate recovery. | Simulate an empty result and an unreachable API; each shows the appropriate next step. |

### Saved events and calendar

| ID | Requirement | Acceptance check |
| --- | --- | --- |
| FR-09 | Save and unsave on the device without an account. Keep saved data across ordinary app restarts and updates. | Save from Details, restart or upgrade, and check that the saved item remains until unsaved or confirmed unavailable. |
| FR-10 | Offer a Saved list and calendar. Allow optional import from Android calendars without duplicating imported events. | Import the same occurrence from two available calendars, repeat the import, then verify one saved entry. Verify denial leaves Saved usable. |
| FR-11 | Refresh saved server listings independently of current discovery filters; preserve local snapshots when refresh fails. | Edit and withdraw test listings, then refresh online and offline. Only a successful reconciliation may remove a confirmed unavailable listing. |
| FR-12 | Support per-event reminder lead times, replacement, and cancellation. Explain notification permissions and approximate delivery when precise scheduling is not available. | Save a future event, change its lead time, then unsave it. Check clean-install permission denial and the precise/inexact paths separately. |

### Publishing and review

| ID | Requirement | Acceptance check |
| --- | --- | --- |
| FR-16 | Maintain the catalog through manual curation and scheduled imports. Use recognized source tags and a clear description time only when needed; do not guess among conflicting times or publish unsupported recurring source rules. | Verify an unknown label leaves the event untagged and a recognized label is assigned. Recover a clear missing start and leave an ambiguous event for review. |
| FR-17 | Accept a community event with a title, a supported schedule and a venue. Keep it private until an administrator approves it. | Submit a valid event and retry the same request; verify one Pending record and no public result until approval. |
| FR-18 | Let authorized administrators edit, approve, reject, and undo reviews. Apply approval and its edits atomically, explain invalid fields, and protect against duplicates and stale edits. | Try an invalid schedule edit, then a valid one. The first publishes nothing, and the second moves Pending to Approved with the corrected time. |
| FR-19 | Provide a read-only Check feeds preview, manual batch review of selected feed candidates, and a separate queue for changes to imported listings. | Check feeds without writing to the catalog; review checked candidates, preserve unchecked candidates, and inspect a source cancellation separately. |
| FR-20 | In Pending, let an administrator approve or reject selected listings in the bulk controls. Do not touch unchecked or no-longer-Pending entries. Report item-level failures without publishing invalid events. | Select a valid and an invalid listing, with a third left unchecked. Verify the valid listing publishes, the invalid one stays Pending with a reason, and the third does not change. Repeat for selected rejection. |

## 3. Nonfunctional requirements

| ID | Requirement |
| --- | --- |
| NFR-01 | Apply filters before returning a bounded result set. Measure performance on an awake service separately from free-host cold starts; no production latency SLA is asserted. |
| NFR-02 | Use HTTPS in hosted and distributed builds. Protect dashboard writes with authenticated sessions, CSRF checks and same-origin validation. Never ship admin or database credentials in the app. |
| NFR-03 | Do not require visitor accounts or upload personal calendar data as part of calendar import. Use foreground location for discovery; keep saved events, imported calendar entries, filters, and reminder settings on the device. Review actual traffic, host logging, and retention before public distribution. |
| NFR-04 | Expose primary actions without gesture-only controls and give actionable feedback for failures. |
| NFR-05 | Label interactive controls, support font scaling, and do not rely on color alone for category or status information. Verify light/dark contrast and touch targets during release checks. |
| NFR-06 | Support Android API 28 and later. Verify the minimum supported version and a current Android version before distributing a build. |
| NFR-07 | Preserve venue-local recurrence through DST and display the right absolute occurrence in the viewer’s time zone. |
| NFR-08 | Preserve published identities, reject stale writes and unsafe duplicates, and avoid data loss from retries or migrations. |
| NFR-09 | Keep local saves available offline and allow retry when location, network, or provider data is unavailable. Explain OS limitations on reminder timing. |
| NFR-10 | Maintain a separation between app, API and storage. Update this SRS and the SDD when their behavior or design changes. |

## 4. Verification and release scope

For the project demonstration: discover an event with the location, time and category filters; view it; save it; open the Saved calendar; and use a local or staging backend to demonstrate a valid approval and an invalid one. Use a verified test listing for a phone reminder. The SDD includes test commands and release checks. Device behavior, store policy compliance, and a signed distribution build require separate verification; passing backend tests does not establish them.
