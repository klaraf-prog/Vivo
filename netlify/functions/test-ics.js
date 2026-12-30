'use strict';
// GET /.netlify/functions/test-ics
// No authentication required. Returns a static fake ICS file for iOS compatibility testing.
// Purpose: isolate whether iOS Safari / Chrome-on-iOS / PWA accepts a text/calendar response
// from this domain independently of authentication and event logic.
// All event data is entirely fictional.

const ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Someday//Staging Test//DE',
  'CALSCALE:GREGORIAN',
  'METHOD:PUBLISH',
  'BEGIN:VEVENT',
  'UID:test-event-ios-compat@someday.app',
  'SUMMARY:🧪 iOS Kalender-Test (Staging)',
  'DTSTART;TZID=Europe/Berlin:20270401T180000',
  'DTEND;TZID=Europe/Berlin:20270401T200000',
  'LOCATION:Teststraße 1\\, 10115 Berlin',
  'DESCRIPTION:Dies ist ein automatisch generierter Testeintrag.\\nKeine echten Daten.',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n') + '\r\n';

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }
  return {
    statusCode: 200,
    headers: {
      'Content-Type':        'text/calendar; charset=utf-8',
      'Content-Disposition': 'attachment; filename="someday-test.ics"',
      'Cache-Control':       'no-store, no-cache',
    },
    body: ICS,
  };
};
