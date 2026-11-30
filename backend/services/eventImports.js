const { createHash, randomUUID } = require('node:crypto');
const ICAL = require('ical.js');
const { Temporal } = require('@js-temporal/polyfill');
const { parseSubmission, scheduleBounds } = require('../validation/submission');
const { createVenueLookup } = require('./venueLookup');
const { submitEvent, reviewSubmission } = require('./submissions');
const { ReviewError } = require('./publishExperience');
const { additionalSources, libraryFallback, tribeRows, simpleCalendarRows } = require('./localEventSources');
const { categorySlugs, feedCategoryIndex, feedCategoryIds } = require('./eventCategories');
const { applyFeedScheduleFallback, descriptionLines, plainDate, plainTime } = require('./feedScheduleFallback');
const { venueTimeZone, distanceMiles } = require('./venueLocation');
const feedChanges = require('./feedChanges');

const zone = 'America/Denver';
const civicTags = new Set(['closure', 'official business', 'city council', 'trash pickup', 'garbage schedule']);
const civicTitle = /\b(?:city hall closed|offices? closed|city council (?:meeting|work session|work meeting)|parking restrictions|garbage schedule)\b/i;
const holidayTitle = /^(?:happy )?(?:new year'?s day|memorial day|juneteenth|independence day|4th of july|labor day|veteran(?:s'?|'s) day|thanksgiving(?: day)?|christmas(?: day| eve)?|president(?:s'?|'s) day|martin luther king(?: jr\.?)? day)(?:[.!])?$/i;

function isCivicNotice(title, tags) {
    return civicTitle.test(title || '') || holidayTitle.test(String(title || '').trim()) ||
        tags.some(tag => civicTags.has(String(tag).trim().toLowerCase()));
}
const sources = {
    parks: {
        name: 'Idaho Falls Parks & Recreation',
        city: 'Idaho Falls',
        page: 'https://www.idahofallsidaho.gov/calendar.aspx?CID=26',
        feed: 'https://www.idahofallsidaho.gov/common/modules/iCalendar/iCalendar.aspx?catID=26&feed=calendar'
    },
    rexburg: {
        name: 'City of Rexburg',
        city: 'Rexburg',
        page: 'https://www.rexburg.org/events',
        feed: 'https://thrillshare-cmsv2.services.thrillshare.com/api/v4/o/21649/cms/events?locale=en&page_no=1',
        json: true
    },
    ...additionalSources
};

function requestId(source, id) {
    const hash = createHash('sha256').update(JSON.stringify([source, id])).digest('hex');
    return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function calendarTime(event, key) {
    const property = event.getFirstProperty(key);
    const value = property?.getFirstValue();
    if (!value) return null;
    const raw = value.toString();
    if (value.isDate) return Temporal.PlainDate.from(raw).toZonedDateTime(zone);
    if (raw.endsWith('Z')) return Temporal.Instant.from(raw).toZonedDateTimeISO(zone);
    return Temporal.PlainDateTime.from(raw).toZonedDateTime(property.getParameter('tzid') || zone)
        .withTimeZone(zone);
}

function calendarRows(text) {
    const calendar = new ICAL.Component(ICAL.parse(text));
    if (calendar.name !== 'vcalendar') throw Error('Expected an iCalendar feed.');
    return calendar.getAllSubcomponents('vevent').map(event => {
        const get = key => event.getFirstPropertyValue(key);
        const geo = get('geo');
        const tags = event.getAllProperties('categories').flatMap(property => property.getValues());
        const row = {
            latitude:Array.isArray(geo)?geo[0]:null,longitude:Array.isArray(geo)?geo[1]:null,
            id: String(get('uid') || ''), title: get('summary'), venue: get('location'),
            description: get('description'), url: get('url'), cancelled: String(get('status')).toUpperCase() === 'CANCELLED',
            tags,
            notice: isCivicNotice(get('summary'), tags),
            outsideRegion: /\b(?:Meridian|Boise|Twin Falls|Moab|Salt Lake City)\b/i.test(String(get('location') || '')),
            recurring: ['rrule', 'rdate', 'recurrence-id'].some(key => event.hasProperty(key))
        };
        try {
            row.allDay = get('dtstart')?.isDate === true;
            row.fallbackTimeZone = event.getFirstProperty('dtstart')?.getParameter('tzid');
            row.fallbackStartDate = event.hasProperty('dtstart') ? (get('dtstart')?.toString() || 'invalid') : null;
            row.start = calendarTime(event, 'dtstart');
            row.end = calendarTime(event, 'dtend') || (row.allDay ? row.start?.add({ days: 1 }) : null);
        } catch { /* Unrecognized date/time is displayed as a review issue. */ }
        return row;
    });
}

const rexburgMonths = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
function rexburgSplitDate(event) {
    const month = rexburgMonths.indexOf(String(event.month || '').toUpperCase()) + 1;
    if (!month || !/^\d{4}$/.test(event.year) || !/^\d{1,2}$/.test(event.day)) return null;
    return plainDate(`${event.year}-${String(month).padStart(2, '0')}-${String(event.day).padStart(2, '0')}`);
}

function rexburgStructuredTime(instant, formatted, sourceZone, date, displayTime) {
    try { return Temporal.Instant.from(instant).toZonedDateTimeISO(zone); } catch { /* Try alternate source fields. */ }
    try {
        if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(formatted)) {
            const local = Temporal.PlainDateTime.from(formatted.replace(' ', 'T'));
            if (date && !local.toPlainDate().equals(date)) return null;
            return local.toZonedDateTime(sourceZone,{disambiguation:'reject'}).withTimeZone(zone);
        }
        const text = String(displayTime || '').trim();
        if (date && /^(?:0?[1-9]|1[0-2])(?::[0-5]\d)?\s*[ap]\.?m\.?$/i.test(text)) {
            return date.toPlainDateTime(plainTime(text)).toZonedDateTime(sourceZone,{disambiguation:'reject'}).withTimeZone(zone);
        }
    } catch { /* Invalid or ambiguous alternate source fields require review. */ }
    return null;
}

function rexburgRows(text) {
    const { events } = JSON.parse(text);
    if (!Array.isArray(events)) throw Error('Expected Rexburg event records.');
    return events.filter(event => event && /^\d+$/.test(String(event.id))).map(event => {
        const tags = typeof event.filter_name === 'string' ? [event.filter_name] :
            Array.isArray(event.filter_name) ? event.filter_name : [];
        const row = {
            tags, id: String(event.id), title: event.title, venue: event.venue || event.address,
            url: `${sources.rexburg.page}?id=${event.id}`, allDay: event.all_day === true,
            latitude: event.latitude, longitude: event.longitude,
            description: event.description,
            fallbackStartDate: event.start_at, fallbackEndDate: event.end_at,
            fallbackTimeZone: event.timezone,
            cancelled: /\bcancell?ed\b/i.test(event.title || ''),
            notice: isCivicNotice(event.title, tags)
        };
        const sourceZone = event.timezone || zone;
        const date = plainDate(event.start_at) || rexburgSplitDate(event);
        const formattedDate = plainDate(event.formatted_start);
        row.fallbackStartDate = (date || formattedDate)?.toString() || event.start_at || event.formatted_start;
        row.fallbackEndDate = event.end_at || event.formatted_end;
        row.start = rexburgStructuredTime(event.start_at, event.formatted_start, sourceZone, date, event.time);
        row.end = rexburgStructuredTime(event.end_at, event.formatted_end, sourceZone, plainDate(event.end_at));
        if (row.allDay) {
            try {
                if (!row.start && (date || formattedDate)) row.start = (date || formattedDate).toZonedDateTime(sourceZone).withTimeZone(zone);
                const endDate = plainDate(row.fallbackEndDate);
                if (!row.end && endDate) row.end = endDate.toZonedDateTime(sourceZone).withTimeZone(zone);
                if (row.start && (!row.end || Temporal.ZonedDateTime.compare(row.start,row.end) === 0)) {
                    row.end = row.start.add({days:1});
                }
            } catch { /* Leave missing or invalid dates for review. */ }
        }
        return row;
    });
}

function eventSchedule(row) {
 if(!row.start)return null;
 const start=row.start.toPlainDate();
 const end=row.end?.toPlainDate();
 if(row.end && Temporal.ZonedDateTime.compare(row.end,row.start)<=0 && !row.allDay)return null;
 return {kind:'ONCE',startDate:start.toString(),endDate:row.allDay && end ? end.subtract({days:1}).toString() : end?.toString() || null,
 startTime:row.allDay?null:row.start.toPlainTime().toString({smallestUnit:'second'}),
 endTime:row.allDay?null:row.end?.toPlainTime().toString({smallestUnit:'second'}) || null,
 allDay:Boolean(row.allDay),timeZone:zone};
}

function normalize(source, rows, now) {
    const from = Temporal.Instant.from(now.toISOString());
    const until = from.toZonedDateTimeISO(zone).add({ days: 60 }).toInstant();
    const seen = new Set();
    const items = [];
    for (const sourceRow of rows) {
        const row = { ...sourceRow };
        if (!row.id || seen.has(row.id)) continue;
        seen.add(row.id);
        const lines = row.description ? descriptionLines(row.description).filter(Boolean) : [];
        applyFeedScheduleFallback(row, zone, lines);
        if (row.end && Temporal.Instant.compare(row.end.toInstant(), from) <= 0 ||
            row.start && Temporal.Instant.compare(row.start.toInstant(), until) >= 0) continue;
        const title = String(row.title || '').trim().slice(0, 200);
        const venue = String(row.venue || '').trim().slice(0, 300);
        const schedule = eventSchedule(row);
        if (row.outsideRegion) continue;
        let url = sources[source].page;
        try {
            const candidate = new URL(row.url);
            if ([new URL(url).origin, ...(source === 'parks' ? [new URL(libraryFallback.page).origin] : [])].includes(candidate.origin) && candidate.protocol === 'https:') url = candidate.href;
        } catch { /* The feed's calendar page is the attribution fallback. */ }
        const issue = row.cancelled || /\bcancell?ed\b/i.test(title) ? 'Cancelled by the source' :
            row.notice || isCivicNotice(title, row.tags || []) ? 'City notice or closure' :
            row.recurring ? 'Recurring series needs manual review' :
            !title || !schedule ? 'Missing or unsupported schedule' : null;
        const coordinate = value => value != null && String(value).trim() !== '' && Number.isFinite(Number(value))
            ? Number(value) : null;
        const latitude = coordinate(row.latitude);
        const longitude = coordinate(row.longitude);
        if (latitude != null && Math.abs(latitude) > 90 || longitude != null && Math.abs(longitude) > 180) continue;
        if (latitude != null && longitude != null &&
            distanceMiles({ latitude: 43.4917, longitude: -112.0339 }, { latitude, longitude }) > 100) continue;
        items.push({
            id: requestId(source, row.id), title: title || 'Untitled event', venue, schedule, url, issue,
            city: row.city || sources[source].city, latitude, longitude,
            categorySlugs: categorySlugs(row.tags),
            venueName: row.venueName, address: row.address,
            description: lines.length ? lines.join(' ').slice(0, 9000) : undefined
        });
    }
    return items.sort((a, b) => (a.schedule?.startDate || '9999').localeCompare(b.schedule?.startDate || '9999') ||
        (a.schedule?.startTime || '').localeCompare(b.schedule?.startTime || ''));
}

async function fetchText(fetcher, url) {
    const response = await fetcher(url, {
        signal: AbortSignal.timeout(12000), redirect: 'error',
        headers: { 'User-Agent': 'HyenaApp event calendar preview' }
    });
    if (!response.ok || !response.body) throw Error(`Feed returned HTTP ${response.status}.`);
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > 2_000_000) throw Error('Feed exceeds the preview size limit.');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

function createEventImports({ pool, fetcher = fetch, clock = () => new Date(), venueLookup = createVenueLookup({pool}) }) {
    const cache = new Map();
    let runningSync;
    function load(source) {
        const previous = cache.get(source);
        if (previous && previous.expires > Date.now()) return previous.promise;
        const config = sources[source];
        const promise = (async () => {
            async function read(config) {
                const text = await fetchText(fetcher, config.feed);
                const format = config.json ? 'rexburg' : config.format || 'ical';
                const parsers = { rexburg: rexburgRows, tribe: tribeRows, ical: calendarRows, simpleCalendar: simpleCalendarRows };
                const rows = parsers[format](text);
                let truncated = false;
                if (format === 'tribe') {
                    const pages = Math.min(Number(JSON.parse(text.trim()).total_pages) || 1, 3);
                    truncated = Number(JSON.parse(text.trim()).total_pages) > 3;
                    for (let page = 2; page <= pages; page++) {
                        const url = new URL(config.feed);
                        url.searchParams.set('page', String(page));
                        const next = await fetchText(fetcher, url.href);
                        rows.push(...tribeRows(next));
                    }
                }
                return { rows, format, truncated };
            }
            let result;
            let primaryError;
            try { result = await read(config); }
            catch (error) { primaryError = error; }
            let fallback = false;
            if (source === 'parks' && (!result || !result.rows.length)) {
                result = await read(libraryFallback);
                fallback = true;
            }
            if (!result) throw primaryError;
            return {
                name: config.name, format: result.format, records: result.rows.length,
                note: [
                    fallback && (primaryError
                        ? 'City Parks is unavailable. Showing Idaho Falls Public Library events.'
                        : 'City Parks returned no events. Showing Idaho Falls Public Library events.'),
                    result.truncated && 'Preview covers the first 150 upcoming source entries.'
                ].filter(Boolean).join(' ') || null,
                items: normalize(source, result.rows, clock())
            };
        })();
        const entry = { expires: Date.now() + 120_000, promise };
        cache.set(source, entry);
        promise.catch(() => { if (cache.get(source) === entry) cache.delete(source); });
        return promise;
    }
    async function preview({includeImported=false,refresh=false}={}) {
        if (refresh) cache.clear();
        const result = await Promise.allSettled(Object.keys(sources).map(load));
        const feeds = Object.keys(sources).map((source, i) => result[i].status === 'fulfilled'
            ? { source, ...result[i].value }
            : { source, name: sources[source].name, error: 'Feed temporarily unavailable.', items: [] });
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
            if (refresh) cache.clear();
            runningSync = importEligible().finally(() => { runningSync = null; });
        }
        return runningSync;
    }
    return { preview, queue, dismiss, sync, bulkReview };
}

module.exports = { createEventImports, calendarRows, rexburgRows, normalize, sources };
