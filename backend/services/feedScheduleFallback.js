const { Temporal } = require('@js-temporal/polyfill');
const cheerio = require('cheerio');

const isoDate = '\\d{4}-\\d{2}-\\d{2}';
const dateOnly = new RegExp(`^${isoDate}$`);
const clockToken = '(?:(?:0?[1-9]|1[0-2])(?::[0-5]\\d)?\\s*[ap]\\.?m\\.?|(?:00|1[3-9]|2[0-3]):[0-5]\\d|noon|midnight)';
const namedStart = '(?:(?:event|show|performance|program)\\s+)?(?:starts?|begins?)';
const cue = `(?:event time|showtime|time)\\s*:\\s*|${namedStart}\\s*(?:at\\s+|:\\s*|\\s+)`;
const scheduleCue = new RegExp(`^(?:${isoDate}\\s*[,;]?\\s+(?:at\\s+)?)?(?:${cue})`, 'i');
const linePrefix = `^(?:(${isoDate})\\s*[,;]?\\s+(?:at\\s+)?)?(?:(${cue}))?`;
const rangeSeparator = '\\s*(?:[-–—]|\\bto\\b)\\s*';
const scheduleLine = new RegExp(
    `${linePrefix}(${clockToken})(?:${rangeSeparator}(${clockToken}))?[.!]?$`, 'i'
);
const shortHour = '(?:0?[1-9]|1[0-2])(?::[0-5]\\d)?';
const commonMeridiemRange = new RegExp(
    `${linePrefix}(${shortHour})${rangeSeparator}(${shortHour})\\s*([ap]\\.?m\\.?)[.!]?$`, 'i'
);
function matchScheduleLine(line) {
    const full = scheduleLine.exec(line);
    if (full) return full;
    const range = commonMeridiemRange.exec(line);
    if (!range) return null;
    const [, date, label, start, end, meridiem] = range;
    return [line, date, label, start + meridiem, end + meridiem, true];
}

function plainDate(value) {
    if (typeof value !== 'string' || !dateOnly.test(value)) return null;
    try { return Temporal.PlainDate.from(value); } catch { return null; }
}

function plainTime(value) {
    const token = value.toLowerCase().replace(/[.\s]/g, '');
    if (token === 'noon') return Temporal.PlainTime.from('12:00');
    if (token === 'midnight') return Temporal.PlainTime.from('00:00');
    const [, hours, minutes = '00', suffix] = /^(\d{1,2})(?::(\d{2}))?([ap]m)?$/.exec(token);
    const hour = suffix ? Number(hours) % 12 + (suffix === 'pm' ? 12 : 0) : Number(hours);
    return Temporal.PlainTime.from(`${String(hour).padStart(2, '0')}:${minutes}`);
}

function descriptionLines(html) {
    const source = String(html || '').slice(0, 16000);
    const $ = cheerio.load(source, null, false);
    $('script,style,template,[hidden],[aria-hidden="true"]').remove();
    $('br').replaceWith('\n');
    $('p,div,li,tr,h1,h2,h3,h4,h5,h6').before('\n').after('\n');
    return $.root().text().split(/\r?\n/).map(line => line.trim().replace(/\s+/g, ' '));
}

// Source dates are local to the source zone. Do not substitute a date/time for
// invalid structured input, an explicitly all-day event, or a valid time (including midnight).
function applyFeedScheduleFallback(row, siteZone, lines) {
    if (row.start || row.allDay || !lines.length) return;
    const rawDate = row.fallbackStartDate;
    const structuredDate = plainDate(rawDate);
    if (rawDate != null && rawDate !== '' && !structuredDate) return;
    const candidates = [];
    for (const line of lines) {
        const match = matchScheduleLine(line);
        // An unsupported explicit schedule line may conflict with a parseable
        // one. Do not assume it is irrelevant just because its format differs.
        if (!match && scheduleCue.test(line)) return;
        if (match && (lines.length === 1 || match[1] || match[2])) candidates.push(match);
    }
    if (candidates.length !== 1) return;
    const [, dateText, , startText, endText, commonMeridiem] = candidates[0];
    const mentionedDate = plainDate(dateText);
    if (dateText && !mentionedDate || structuredDate && mentionedDate && !structuredDate.equals(mentionedDate)) return;
    const date = structuredDate || mentionedDate;
    if (!date) return;
    try {
        const sourceZone = row.fallbackTimeZone || siteZone;
        const start = date.toPlainDateTime(plainTime(startText)).toZonedDateTime(sourceZone, { disambiguation: 'reject' });
        const suppliedEnd = plainDate(row.fallbackEndDate);
        let end = row.end;
        if (endText) {
            const endDate = end?.withTimeZone(sourceZone).toPlainDate() || suppliedEnd || date;
            if (row.fallbackEndDate && !suppliedEnd && !end || commonMeridiem && !endDate.equals(date)) return;
            const mentionedEnd = endDate.toPlainDateTime(plainTime(endText))
                .toZonedDateTime(sourceZone, { disambiguation: 'reject' });
            if (end && !end.equals(mentionedEnd)) return;
            end ||= mentionedEnd;
        }
        if (end && Temporal.ZonedDateTime.compare(end, start) <= 0) return;
        if (!end && suppliedEnd && !suppliedEnd.equals(date)) return;
        row.start = start.withTimeZone(siteZone);
        row.end = end?.withTimeZone(siteZone) || null;
    } catch { /* Unusable source zone or ambiguous local time requires manual review. */ }
}

module.exports = { applyFeedScheduleFallback, descriptionLines, plainDate, plainTime };
