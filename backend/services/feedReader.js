const { createHash } = require('node:crypto');
const ICAL = require('ical.js');
const { Temporal } = require('@js-temporal/polyfill');
const { additionalSources, libraryFallback, tribeRows, simpleCalendarRows } = require('./localEventSources');
const { categorySlugs } = require('./eventCategories');
const { applyFeedScheduleFallback, descriptionLines, plainDate, plainTime } = require('./feedScheduleFallback');
const { distanceMiles } = require('./venueLocation');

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

function createFeedReader({ fetcher, clock }) {
    const cache = new Map();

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
    async function readFeeds() {
        const result = await Promise.allSettled(Object.keys(sources).map(load));
        return Object.keys(sources).map((source, i) => result[i].status === 'fulfilled'
            ? { source, ...result[i].value }
            : { source, name: sources[source].name, error: 'Feed temporarily unavailable.', items: [] });
    }

    return { load, readFeeds, clear: () => cache.clear() };
}

module.exports = { createFeedReader, calendarRows, rexburgRows, normalize, sources };
