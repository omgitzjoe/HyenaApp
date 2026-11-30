const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calendarRows, rexburgRows, normalize } = require('../services/eventImports');
const { tribeRows } = require('../services/localEventSources');

const now = new Date('2026-11-17T18:00:00Z');
test('iCalendar uses every original category property and never treats Other or Free as tags', () => {
    const calendar = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:source-tags', 'SUMMARY:Event',
        'DTSTART:20261120T180000Z', 'LOCATION:Local venue',
        'CATEGORIES:Other,Free,FAMILY-Friendly,Arts & Crafts', 'CATEGORIES:Live Music,Family',
        'END:VEVENT', 'END:VCALENDAR'
    ].join('\r\n');
    const [item] = normalize('parks', calendarRows(calendar), now);
    assert.deepEqual(item.categorySlugs, ['arts', 'entertainment', 'family']);
});

test('Tribe combines original categories and HTML-encoded tags before mapping', () => {
    const [item] = normalize('museum', tribeRows(JSON.stringify({ events: [{
        id: 1, title: 'Event', start_date: '2026-11-20 13:00:00', end_date: '2026-11-20 14:00:00',
        categories: [{ name: 'Pop-in Programs' }, { name: 'Arts' }],
        tags: [{ name: '- KIDS &amp; FAMILY (all)' }, { name: 'arts' }]
    }] })), now);
    assert.deepEqual(item.categorySlugs, ['arts', 'family']);
});

test('Rexburg does not invent categories from the title or unknown tags, and still filters civic notices', () => {
    const items = normalize('rexburg', rexburgRows(JSON.stringify({ events: [
        { id: 1, title: 'Family Concert', filter_name: ['Free Event', 'Other', 'Public'] },
        { id: 2, title: 'WinterFest', filter_name: ['Outdoors', 'Family-Friendly', 'Free Event'] },
        { id: 3, title: 'Meeting', filter_name: 'Official Business' }
    ].map(event => ({ ...event, start_at: '2026-11-20T18:00:00Z' })) })), now);
    assert.deepEqual(items.map(item => item.categorySlugs), [[], ['family', 'fitness'], []]);
    assert.equal(items[2].issue, 'City notice or closure');
});
