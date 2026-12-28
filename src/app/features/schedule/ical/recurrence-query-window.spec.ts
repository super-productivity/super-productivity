import { getRelevantEventsForCalendarIntegrationFromIcal } from './get-relevant-events-from-ical';

describe('recurrence overrides outside the query window', () => {
  it('excludes the original slot when its replacement was moved before the query', async () => {
    const events = await getRelevantEventsForCalendarIntegrationFromIcal(
      `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:window-test
DTSTART:20261023T120000Z
DTEND:20261023T130000Z
RRULE:FREQ=DAILY;COUNT=3
SUMMARY:Original
END:VEVENT
BEGIN:VEVENT
UID:window-test
RECURRENCE-ID:20261024T120000Z
DTSTART:20261023T140000Z
DTEND:20261023T150000Z
SUMMARY:Moved
END:VEVENT
END:VCALENDAR`,
      'calendar',
      Date.parse('2026-10-24T00:00:00Z'),
      Date.parse('2026-10-25T00:00:00Z'),
    );
    expect(events).toEqual([]);
  });
});

describe('series that ends on the first day of the query window', () => {
  // The auto-import of today's events queries from local midnight
  const DAY_START = new Date(2026, 9, 24).getTime();
  const DAY_END = new Date(2026, 9, 24, 23, 59, 59, 999).getTime();

  const readDay = (
    dtstart: string,
    until: string,
  ): ReturnType<typeof getRelevantEventsForCalendarIntegrationFromIcal> =>
    getRelevantEventsForCalendarIntegrationFromIcal(
      `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:last-day
${dtstart}
RRULE:FREQ=DAILY;UNTIL=${until}
SUMMARY:Daily
END:VEVENT
END:VCALENDAR`,
      'calendar',
      DAY_START,
      DAY_END,
    );

  it('includes the last all-day occurrence', async () => {
    const events = await readDay('DTSTART;VALUE=DATE:20261022', '20261024');
    expect(events.map(({ start }) => start)).toEqual([DAY_START]);
  });

  it('includes a last occurrence that starts at midnight', async () => {
    const events = await readDay('DTSTART:20261022T000000', '20261024T000000');
    expect(events.map(({ start }) => start)).toEqual([DAY_START]);
  });

  it('omits a series that ended the day before', async () => {
    expect(await readDay('DTSTART;VALUE=DATE:20261022', '20261023')).toEqual([]);
  });
});
