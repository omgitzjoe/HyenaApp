const {test} = require('node:test');
const assert = require('node:assert/strict');
const {calendarRows, normalize, rexburgRows} = require('../services/eventImports');
const {tribeRows, simpleCalendarRows} = require('../services/localEventSources');

const clock = new Date('2026-11-25T15:00:00Z');
const date = '2026-12-03';
const normalizeRex = (description, extra) => normalize('rexburg', rexburgRows(JSON.stringify({events:[
    {id:1,title:'Gala',venue:'Local studio',start_at:date,description,...extra}
]})), clock)[0];

test('text times use the structured date and zone before converting to the site calendar', () => {
    const item = normalizeRex('<p>Registration opens at 8 PM</p><p>Show starts at 11:30 p.m.</p>',
        {timezone:'America/Los_Angeles'});
    assert.equal(item.issue, null);
    assert.equal(item.schedule.startDate, '2026-12-04');
    assert.equal(item.schedule.startTime, '00:30:00');
    assert.equal(item.schedule.endTime, null);
});

test('unambiguous date and range from the description can restore a completely missing schedule', () => {
    const item = normalizeRex('<p>2026-12-03 at 6:30 PM – 8:00 PM</p>',{start_at:undefined});
    assert.equal(item.schedule.startDate,date);
    assert.equal(item.schedule.startTime,'18:30:00');
    assert.equal(item.schedule.endTime,'20:00:00');
});

test('auxiliary, conflicting, invalid, abbreviated and ambiguous clues stay pending', () => {
    for(const [description, fields] of [
        ['Doors open at 6 PM. Registration starts at 7 PM.'],
        ['<div hidden>Show starts at 7 PM</div>'],
        ['Show starts at 7:30'],
        ['Time: 11:30 – 1 PM'],
        ['Time: 6 – 8 PM',{end_at:'2026-12-04'}],
        ['Time: 6 PM<br>Show starts at 8 PM'],
        ['Time: 6 PM to 8 PM',{end_at:date+'T21:00:00-07:00'}],
        ['Time: 6 PM<br>Show starts at 8:30'],
        ['Registration:<br>6 PM – 8 PM'],
        ['Dec. 3 or 4; show at 8 PM'],
        ['2026-12-04 at 6 PM'],
        ['Time: 11 PM to 1 AM'],
        ['Time: 6 PM',{start_at:'2026-02-30',timezone:'America/Denver'}],
        ['Time: 6 PM',{timezone:'not-a-zone'}],
        ['Time: 2:30 AM',{start_at:'2026-03-08'}],
        ['Time: 1:30 AM',{start_at:'2026-11-01'}],
    ]) {
        const item = normalizeRex(description,fields);
        assert.equal(item.issue,'Missing or unsupported schedule',description);
        assert.equal(item.schedule,null,description);
    }
});

test('structured all-day, structured midnight, and independently supplied structured end are not overwritten', () => {
    const midnight = normalizeRex('Show starts at 7 PM',{start_at:date+'T00:00:00-07:00'});
    assert.equal(midnight.schedule.startTime,'00:00:00');
    const allDay = normalizeRex('Show starts at 7 PM',{
        all_day:true,start_at:date+'T00:00:00-07:00',end_at:'2026-12-04T00:00:00-07:00'
    });
    assert.equal(allDay.schedule.allDay,true);
    assert.equal(allDay.schedule.startTime,null);
    const withEnd = normalizeRex('Show starts at 7 PM',{end_at:date+'T21:15:00-07:00'});
    assert.equal(withEnd.schedule.startTime,'19:00:00');
    assert.equal(withEnd.schedule.endTime,'21:15:00');
    const matchingRange = normalizeRex('Starts at 7 PM to 9:15 PM',{end_at:date+'T21:15:00-07:00'});
    assert.equal(matchingRange.schedule.startTime,'19:00:00');
    assert.equal(matchingRange.schedule.endTime,'21:15:00');
});

test('WordPress explicit date-only and HTML calendar entries do not become fabricated midnight events', () => {
    const tribe = tribeRows(JSON.stringify({events:[{id:1,title:'Tribe gala',start_date:date,end_date:date,
        description:'<p>Event time: 7 PM – 8 PM</p>', timezone:'America/Boise'}]}));
    assert.equal(normalize('museum',tribe,clock)[0].schedule.startTime,'19:00:00');
    const html = `<li class="simcal-event"><span class="simcal-event-title">Gala</span>
      <span itemprop="startDate" content="${date}"></span>
      <div class="simcal-event-description">Showtime: 8 PM</div>
      <a href="https://www.google.com/calendar/event?eid=one">Details</a></li>`;
    assert.equal(normalize('madisonLibrary',simpleCalendarRows(html),clock)[0].schedule.startTime,'20:00:00');
});

test('iCalendar explicit all-day dates stay all-day even when a description has a time', () => {
    const rows = calendarRows('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:date\r\nSUMMARY:Gala\r\nDTSTART;VALUE=DATE:20261203\r\nDESCRIPTION:Show starts at 7 PM\r\nEND:VEVENT\r\nEND:VCALENDAR');
    assert.equal(normalize('parks',rows,clock)[0].schedule.allDay,true);
});

test('Rexburg alternate structured local times take priority over description fallback', () => {
    const alternate = normalizeRex('Time: 7 PM',{
        start_at:undefined,day:'03',month:'DEC',year:'2026',time:'5:00 PM',
        formatted_start:'2026-12-03 17:00:00',formatted_end:'2026-12-03 18:30:00'
    });
    assert.equal(alternate.schedule.startTime,'17:00:00');
    assert.equal(alternate.schedule.endTime,'18:30:00');
    const splitTime = normalizeRex('Time: 7 PM',{start_at:undefined,day:'03',month:'DEC',year:'2026',time:'5:00 PM'});
    assert.equal(splitTime.schedule.startTime,'17:00:00');
    const splitDate = normalizeRex('Time: 7 PM',{start_at:undefined,day:'03',month:'DEC',year:'2026'});
    assert.equal(splitDate.schedule.startTime,'19:00:00');
    const flaggedAllDay = normalizeRex('Time: 7 PM',{all_day:true});
    assert.equal(flaggedAllDay.schedule.allDay,true);
    assert.equal(flaggedAllDay.schedule.startTime,null);
});


test('shared meridiem is accepted only for a forward range on the same date', () => {
    const item = normalizeRex('Time: 6:30–8 p.m.');
    assert.equal(item.schedule.startTime,'18:30:00');
    assert.equal(item.schedule.endTime,'20:00:00');
});
