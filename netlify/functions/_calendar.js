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

function _dtEnd(date, time) {
  const [y, m, d] = date.split('-').map(Number);
  if (!time) {
    const dt = new Date(y, m - 1, d + 1);
    return `DTEND;VALUE=DATE:${dt.getFullYear()}${_pad(dt.getMonth() + 1)}${_pad(dt.getDate())}`;
  }
  const [h, min] = time.split(':').map(Number);
  const endH = h + 2;
  if (endH < 24) {
    return `DTEND;TZID=Europe/Berlin:${y}${_pad(m)}${_pad(d)}T${_pad(endH)}${_pad(min)}00`;
  }
  const dt = new Date(y, m - 1, d + 1);
  return `DTEND;TZID=Europe/Berlin:${dt.getFullYear()}${_pad(dt.getMonth() + 1)}${_pad(dt.getDate())}T${_pad(endH - 24)}${_pad(min)}00`;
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
 * @param {{ eventId, title, date, time?, location?, description?, eventUrl? }} opts
 * @returns {string}
 */
function generateICS({ eventId, title, date, time, location, description, eventUrl }) {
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
    _fold(_dtEnd(date, time || null)),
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
 * @param {{ title, date, time?, location?, description? }} opts
 * @returns {string}
 */
function googleCalendarLink({ title, date, time, location, description }) {
  const [y, m, d] = date.split('-').map(Number);
  let startStr, endStr;
  if (!time) {
    startStr = `${y}${_pad(m)}${_pad(d)}`;
    const dt = new Date(y, m - 1, d + 1);
    endStr = `${dt.getFullYear()}${_pad(dt.getMonth() + 1)}${_pad(dt.getDate())}`;
  } else {
    const [h, min] = time.split(':').map(Number);
    startStr = `${y}${_pad(m)}${_pad(d)}T${_pad(h)}${_pad(min)}00`;
    const endH = h + 2;
    if (endH < 24) {
      endStr = `${y}${_pad(m)}${_pad(d)}T${_pad(endH)}${_pad(min)}00`;
    } else {
      const dt = new Date(y, m - 1, d + 1);
      endStr = `${dt.getFullYear()}${_pad(dt.getMonth() + 1)}${_pad(dt.getDate())}T${_pad(endH - 24)}${_pad(min)}00`;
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
