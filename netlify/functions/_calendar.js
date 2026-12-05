'use strict';
// ICS and Google Calendar link generation.
// No external dependencies — RFC 5545 compliant.

function _pad(n) { return String(n).padStart(2, '0'); }

function _escICS(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

function _dtStart(date, time) {
  const [y, m, d] = date.split('-');
  if (!time) return `DTSTART;VALUE=DATE:${y}${m}${d}`;
  const [h, min] = time.split(':');
  return `DTSTART;TZID=Europe/Berlin:${y}${m}${d}T${h}${min}00`;
}

// Compute end datetime given start date, optional time, and duration in minutes.
// Falls back to 120 minutes when durationMinutes is falsy.
function _dtEnd(date, time, durationMinutes) {
  const dur = (durationMinutes && durationMinutes > 0) ? durationMinutes : 120;
  const [y, m, d] = date.split('-').map(Number);
  if (!time) {
    // All-day: advance by ceil(dur / 1440) days (minimum 1 day)
    const days = Math.max(1, Math.ceil(dur / 1440));
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return `DTEND;VALUE=DATE:${dt.getUTCFullYear()}${_pad(dt.getUTCMonth() + 1)}${_pad(dt.getUTCDate())}`;
  }
  const [h, min] = time.split(':').map(Number);
  const startMins = h * 60 + min;
  const endMins   = startMins + dur;
  const endH      = Math.floor(endMins / 60) % 24;
  const endM      = endMins % 60;
  const extraDays = Math.floor(endMins / 1440);
  if (extraDays === 0) {
    return `DTEND;TZID=Europe/Berlin:${y}${_pad(m)}${_pad(d)}T${_pad(endH)}${_pad(endM)}00`;
  }
  const dt = new Date(Date.UTC(y, m - 1, d + extraDays));
  return `DTEND;TZID=Europe/Berlin:${dt.getUTCFullYear()}${_pad(dt.getUTCMonth() + 1)}${_pad(dt.getUTCDate())}T${_pad(endH)}${_pad(endM)}00`;
}

// RFC 5545 §3.1: fold lines longer than 75 octets
function _fold(line) {
  if (line.length <= 75) return line;
  const chunks = [];
  for (let i = 0; i < line.length; i += (i === 0 ? 75 : 74)) {
    chunks.push((i === 0 ? '' : ' ') + line.slice(i, i + (i === 0 ? 75 : 74)));
  }
  return chunks.join('\r\n');
}

/**
 * Generates an ICS string for a confirmed event.
 * Does NOT include attendee PII.
 * @param {{ eventId, title, date, time?, location?, description?, eventUrl?, durationMinutes? }} opts
 * @returns {string}
 */
function generateICS({ eventId, title, date, time, location, description, eventUrl, durationMinutes }) {
  const uid = `${eventId}-${date.replace(/-/g, '')}@someday.app`;
  const now = new Date().toISOString().replace(/[-:.Z]/g, '').slice(0, 15) + 'Z';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Someday//SomeDayApp//DE',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    _fold(`UID:${uid}`),
    `DTSTAMP:${now}`,
    _fold(_dtStart(date, time || null)),
    _fold(_dtEnd(date, time || null, durationMinutes || null)),
    _fold(`SUMMARY:${_escICS(title)}`),
    location ? _fold(`LOCATION:${_escICS(location)}`) : null,
    description ? _fold(`DESCRIPTION:${_escICS(description)}`) : null,
    eventUrl ? _fold(`URL:${eventUrl}`) : null,
    'END:VEVENT',
    'END:VCALENDAR',
  ].filter(Boolean);
  return lines.join('\r\n');
}

/**
 * Generates a Google Calendar "Add to Calendar" link.
 * @param {{ title, date, time?, location?, description?, durationMinutes? }} opts
 * @returns {string}
 */
function googleCalendarLink({ title, date, time, location, description, durationMinutes }) {
  const dur = (durationMinutes && durationMinutes > 0) ? durationMinutes : 120;
  const [y, m, d] = date.split('-').map(Number);
  let startStr, endStr;
  if (!time) {
    startStr = `${y}${_pad(m)}${_pad(d)}`;
    const days = Math.max(1, Math.ceil(dur / 1440));
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    endStr = `${dt.getUTCFullYear()}${_pad(dt.getUTCMonth() + 1)}${_pad(dt.getUTCDate())}`;
  } else {
    const [h, min] = time.split(':').map(Number);
    startStr = `${y}${_pad(m)}${_pad(d)}T${_pad(h)}${_pad(min)}00`;
    const startMins = h * 60 + min;
    const endMins   = startMins + dur;
    const endH      = Math.floor(endMins / 60) % 24;
    const endM      = endMins % 60;
    const extraDays = Math.floor(endMins / 1440);
    if (extraDays === 0) {
      endStr = `${y}${_pad(m)}${_pad(d)}T${_pad(endH)}${_pad(endM)}00`;
    } else {
      const dt = new Date(Date.UTC(y, m - 1, d + extraDays));
      endStr = `${dt.getUTCFullYear()}${_pad(dt.getUTCMonth() + 1)}${_pad(dt.getUTCDate())}T${_pad(endH)}${_pad(endM)}00`;
    }
  }
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text:   title || '',
    dates:  `${startStr}/${endStr}`,
  });
  if (location) params.append('location', location);
  if (description) params.append('details', description);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

module.exports = { generateICS, googleCalendarLink };
