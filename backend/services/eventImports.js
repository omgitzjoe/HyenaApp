const { randomUUID } = require('node:crypto');
const { parseSubmission, scheduleBounds } = require('../validation/submission');
const { createVenueLookup } = require('./venueLookup');
const { submitEvent, reviewSubmission } = require('./submissions');
const { ReviewError } = require('./publishExperience');
const { createFeedReader } = require('./feedReader');
const { feedCategoryIndex, feedCategoryIds } = require('./eventCategories');
const { venueTimeZone, distanceMiles } = require('./venueLocation');
const feedChanges = require('./feedChanges');

function createEventImports({ pool, fetcher = fetch, clock = () => new Date(), venueLookup = createVenueLookup({pool}) }) {
    const { load, readFeeds, clear } = createFeedReader({ fetcher, clock });
    let runningSync;

    async function preview({includeImported=false,refresh=false}={}) {
        if (refresh) clear();
        const feeds = await readFeeds();
        const ids = feeds.flatMap(feed => feed.items.map(item => item.id));
        if (!ids.length) return feeds;
        const { rows } = await pool.query(
            'SELECT client_request_id AS id, id AS submission_id,status, payload, request_payload,source_snapshot,auto_publish_blocked FROM event_submissions WHERE client_request_id=ANY($1::uuid[])',
            [ids]
        );
        const imported = new Map(rows.map(row => [row.id, row]));
        for (const feed of feeds) {
            const count = feed.items.length;
            feed.items = feed.items.filter(item => {
                const previous = imported.get(item.id);
                return (includeImported ? previous?.status !== 'REJECTED' : !previous) && (!item.issue || item.issue === 'Missing or unsupported schedule' || previous);
            }).map(item => {
                const previous = imported.get(item.id);
                if (!previous) return item;
                const old = previous.payload.event;
                const changed = item.schedule && ['startDate', 'endDate', 'startTime', 'endTime', 'allDay']
                    .some(key => (old.schedule?.[key] ?? null) !== (item.schedule[key] ?? null));
                return { ...item, submissionId:previous.submission_id,sourceSnapshot:previous.source_snapshot,requestPayload:previous.request_payload,storedPayload:previous.payload,queuedStatus: previous.status, autoPublishBlocked:previous.auto_publish_blocked,
                    issue: item.issue || (changed || old.title !== item.title ? 'Source details changed. Review the existing submission.' : null) };
            });
            feed.hidden = count - feed.items.length;
        }
        return feeds;
    }
    async function queue({ source, id, venue, categoryId }) {
        const item = (await load(source)).items.find(event => event.id === id);
        if (!item || item.issue) throw new ReviewError(400, 'IMPORT_NOT_READY', 'This event needs manual review before it can be queued.');
        const categoryIds = categoryId === undefined ? await inferredCategories(item) : categoryId ? [categoryId] : [];
        return persistQueued(await prepareItem(item, venue, categoryIds), item);
    }
    async function inferredCategories(item) {
        return item.categorySlugs.length ? feedCategoryIds(await feedCategoryIndex(pool), item) : [];
    }
    async function prepareItem(item, venue, categoryIds, budget) {
        const parsed = parseSubmission({
            clientRequestId: item.id, venue: await venueLookup.venue(venue, { budget }),
            event: importEvent(item, categoryIds)
        });
        if (!parsed.success) throw new ReviewError(400, 'IMPORT_INVALID', 'Check the category, venue details, coordinates, and event schedule.');
        const resolvedVenue = parsed.data.payload.venue;
        const location = resolvedVenue.proposal || (await pool.query(
            'SELECT latitude, longitude FROM businesses WHERE id=$1 AND is_active', [resolvedVenue.businessId]
        )).rows[0];
        if (!location) throw new ReviewError(400,'IMPORT_VENUE_REQUIRED','Choose a venue.');
        if (location.latitude != null && location.longitude != null && distanceMiles({ latitude: 43.4917, longitude: -112.0339 }, location) > 100) {
            throw new ReviewError(400, 'IMPORT_OUTSIDE_RADIUS', 'Choose an event venue within 100 miles of Idaho Falls.');
        }
        const schedule = parsed.data.payload.event.schedule;
        const original = scheduleBounds(schedule);
        const local = scheduleBounds({ ...schedule, timeZone: venueTimeZone(location) });
        if (local.startsAt !== original.startsAt || local.endsAt !== original.endsAt) {
            throw new ReviewError(400, 'IMPORT_VENUE_TIME_ZONE', 'Choose a venue in the event’s local time zone.');
        }
        return parsed.data;
    }
    async function persistQueued(data, item, db = pool) {
        const receipt = await submitEvent(db, data, clock(), { sourceKind: 'FEED' });
        if (receipt.created) await db.query('UPDATE event_submissions SET source_snapshot=$2::jsonb WHERE id=$1',
            [receipt.item.id, JSON.stringify(feedChanges.snapshot(item))]);
        return receipt;
    }
    function importEvent(item, categoryIds) {
        return {
            title: item.title, description: item.description || null,
            type: 'OTHER', priceAmount: null, sourceUrl: item.url, categoryIds, schedule: item.schedule
        };
    }
    function proposal(item) {
        return { name: item.venueName || item.venue || 'Event location', address: item.address || item.venue || null,
            city: item.city, state:'ID', latitude: item.latitude, longitude: item.longitude };
    }
    function draftPayload(item, categoryIds) {
        return {
            venue: { proposal: proposal(item) },
            event: { ...importEvent(item, categoryIds), schedule: item.schedule || {} }
        };
    }
    async function queueIncomplete(item, categoryIds) {
        const result = await pool.query(
            `INSERT INTO event_submissions(id,client_request_id,payload,source_kind) VALUES($1,$2,$3::jsonb,'FEED')
             ON CONFLICT(client_request_id) DO NOTHING RETURNING id`,
            [randomUUID(), item.id, JSON.stringify(draftPayload(item, categoryIds))]
        );
        return result.rows.length;
    }
    async function dismiss({ source, id }, username) {
        const item = (await load(source)).items.find(event => event.id === id);
        if (!item) throw new ReviewError(404, 'IMPORT_NOT_FOUND', 'Refresh the feed to find this event.');
        return dismissItem(item, await inferredCategories(item), username);
    }
    async function dismissItem(item, categoryIds, username, onlyNew = false) {
        const payload = draftPayload(item, categoryIds);
        const result = await pool.query(
            `INSERT INTO event_submissions (id, client_request_id, payload, status, reviewed_by, reviewed_at,source_kind)
             VALUES ($1, $2, $3::jsonb, 'REJECTED', $4, CURRENT_TIMESTAMP, 'FEED')
             ON CONFLICT (client_request_id) DO UPDATE SET status='REJECTED', reviewed_by=EXCLUDED.reviewed_by,
                 reviewed_at=EXCLUDED.reviewed_at
             WHERE event_submissions.status='PENDING' AND NOT $5::boolean RETURNING status`,
            [randomUUID(), item.id, JSON.stringify(payload), username, onlyNew]
        );
        if (result.rows.length) return true;
        if (onlyNew) return false;
        const existing = await pool.query('SELECT status FROM event_submissions WHERE client_request_id=$1', [item.id]);
        if (existing.rows[0]?.status !== 'REJECTED') {
            throw new ReviewError(409, 'IMPORT_ALREADY_PUBLISHED', 'This event was published. Review the public listing separately.');
        }
    }
    async function findImportVenue(item, budget) {
        const address = item.address || item.venue.split(',')[0];
        const matches = await pool.query(
            `SELECT id,latitude,longitude FROM businesses WHERE is_active AND latitude IS NOT NULL
             AND longitude IS NOT NULL AND lower(city)=lower($2)
             AND (lower(regexp_replace(address,'[^a-zA-Z0-9]','','g')) =
                 lower(regexp_replace($1,'[^a-zA-Z0-9]','','g')) OR lower(name)=lower($3)) LIMIT 2`,
            [address,item.city,item.venueName || item.venue.split(',')[0]]
        );
        if (matches.rows.length === 1 && distanceMiles(
            {latitude:43.4917,longitude:-112.0339},matches.rows[0]
        ) <= 100) return {businessId:matches.rows[0].id};
        if (item.latitude != null && item.longitude != null) return {proposal:proposal(item)};
        try {
            const proposed = proposal(item);
            const resolved = await venueLookup.resolve(proposed, { budget });
            return { proposal: resolved || proposed };
        } catch { return null; }
    }
    async function approveItem(item, venue, categoryIds, username, budget) {
        const data = await prepareItem(item, venue, categoryIds, budget);
        const client = await pool.connect();
        let releaseError;
        try {
            await client.query('BEGIN');
            const receipt = await persistQueued(data, item, client);
            if (!receipt.created) {
                await client.query('ROLLBACK');
                return null;
            }
            const result = await reviewSubmission(pool, receipt.item.id, 'APPROVED', username, {}, clock(), client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            try { await client.query('ROLLBACK'); }
            catch (rollbackError) { releaseError = rollbackError; }
            throw error;
        } finally {
            client.release(releaseError);
        }
    }

    async function bulkReview(action, entries, username, logger = console) {
        const bySource = new Map();
        await Promise.all([...new Set(entries.map(entry => entry.source))].map(async source => {
            try { bySource.set(source, await load(source)); }
            catch (error) { logger.warn('Selected feed is unavailable:', source, error.message); }
        }));
        const existing = new Set((await pool.query(
            'SELECT client_request_id FROM event_submissions WHERE client_request_id=ANY($1::uuid[])',
            [entries.map(entry => entry.id)]
        )).rows.map(row => row.client_request_id));
        const categories = await feedCategoryIndex(pool);
        const budget = { remaining: 4 };
        const results = [];
        for (const entry of entries) {
            const record = (status, message) => results.push({ ...entry, status, ...(message ? { message } : {}) });
            if (existing.has(entry.id)) {
                record('SKIPPED', 'Already imported or reviewed. Refresh the preview.');
                continue;
            }
            const feed = bySource.get(entry.source);
            if (!feed) {
                record('FAILED', 'Feed temporarily unavailable. Try again.');
                continue;
            }
            const item = feed.items.find(candidate => candidate.id === entry.id);
            if (!item || (item.issue && item.issue !== 'Missing or unsupported schedule')) {
                record('SKIPPED', 'No longer eligible for this preview. Refresh the preview.');
                continue;
            }
            try {
                const categoryIds = feedCategoryIds(categories, item);
                if (action === 'reject') {
                    const rejected = await dismissItem(item, categoryIds, username, true);
                    record(rejected ? 'REJECTED' : 'SKIPPED', rejected ? null : 'Already imported or reviewed.');
                } else {
                    if (item.issue) throw new ReviewError(400, 'IMPORT_NOT_READY', item.issue + '.');
                    if (!item.venue && !item.venueName && (item.latitude == null || item.longitude == null)) {
                        throw new ReviewError(400, 'IMPORT_VENUE_REQUIRED', 'Open the event to choose a venue and add it to Pending.');
                    }
                    const venue = await findImportVenue(item, budget);
                    if (!venue) throw new ReviewError(400, 'IMPORT_VENUE_REQUIRED', 'Venue could not be verified. Open the event to choose a venue and add it to Pending.');
                    const approved = await approveItem(item, venue, categoryIds, username, budget);
                    record(approved ? 'APPROVED' : 'SKIPPED', approved ? null : 'Already imported or reviewed.');
                }
            } catch (error) {
                if (error instanceof ReviewError) {
                    record(['REQUEST_REUSED', 'DUPLICATE_EVENT'].includes(error.code) ? 'SKIPPED' : 'FAILED', error.message);
                } else {
                    logger.error('Selected feed event could not be reviewed:', entry.source, entry.id, error.message);
                    record('FAILED', 'Unable to review this event. Try again.');
                }
            }
        }
        return results;
    }

    async function importEligible() {
        const feeds = await preview({ includeImported: true });
        const categories = await feedCategoryIndex(pool);
        const summary = { accepted: 0, queued: 0, needsReview: 0, duplicates: 0, unavailable: feeds.filter(feed => feed.error).length };
        const budget = { remaining: 4 };
        for (const item of feeds.flatMap(feed => feed.items)) {
            if (item.submissionId && await feedChanges.observe(pool, item)) continue;
            if (item.queuedStatus === 'APPROVED' || item.autoPublishBlocked) continue;
            if (item.issue && item.issue !== 'Missing or unsupported schedule') continue;
            const categoryIds = feedCategoryIds(categories, item);
            try {
                const venue = !item.issue && item.schedule && (item.venue || item.venueName || item.latitude != null)
                    ? await findImportVenue(item, budget) : null;
                if (!venue) {
                    summary.queued += await queueIncomplete(item, categoryIds);
                    summary.needsReview++;
                    continue;
                }
                // Pending source drafts still go through the same venue and time-zone checks.
                const data = await prepareItem(item, venue, categoryIds, budget);
                const id = item.submissionId || (await persistQueued(data, item)).item.id;
                const reviewed = await reviewSubmission(pool, id, 'APPROVED', 'Automatic feed import',
                    { automatic: true, venue: data.payload.venue }, clock());
                if (reviewed.status === 'APPROVED') summary.accepted++;
                if (reviewed.duplicateOf) summary.duplicates++;
            } catch (error) {
                if (!(error instanceof ReviewError)) throw error;
                summary.queued += await queueIncomplete(item, categoryIds);
                summary.needsReview++;
            }
        }
        return summary;
    }
    function sync({ refresh = false } = {}) {
        if (!runningSync) {
            if (refresh) clear();
            runningSync = importEligible().finally(() => { runningSync = null; });
        }
        return runningSync;
    }
    return { preview, queue, dismiss, sync, bulkReview };
}

module.exports = { createEventImports };
