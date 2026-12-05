'use strict';
// Serves an ICS calendar file for a confirmed event.
// GET /.netlify/functions/generate-ics?eventId=X&token=T
// Auth: inviteToken in query string (links shared in confirmation emails).
// The ICS file contains no attendee PII — only event title, date, time, location.
const { initAdmin, json } = require('./_studio-shared');
const { generateICS } = require('./_calendar');

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') return json(405, { error: 'Method Not Allowed' });

  const { eventId, token: inviteToken } = event.queryStringParameters || {};
  if (!eventId || typeof eventId !== 'string') return json(400, { error: 'eventId required' });
  if (!inviteToken || typeof inviteToken !== 'string') return json(400, { error: 'token required' });

  let app;
  try { app = initAdmin(); }
  catch { return json(503, { error: 'Service unavailable' }); }
  const db = app.database();

  const tokenSnap = await db.ref(`inviteTokens/${eventId}`).once('value');
  if (!tokenSnap.exists() || tokenSnap.val() !== inviteToken) {
    return json(403, { error: 'Invalid or expired invite token' });
  }

  const evSnap = await db.ref(`events/${eventId}`).once('value');
  if (!evSnap.exists()) return json(404, { error: 'Event not found' });
  const ev = evSnap.val();

  if (!ev.date) return json(400, { error: 'No confirmed date for this event' });

  const appOrigin = process.env.APP_ORIGIN || 'https://someday.app';
  const eventUrl = `${appOrigin}/?e=${encodeURIComponent(eventId)}&t=${encodeURIComponent(inviteToken)}`;
  const title = (ev.emoji ? ev.emoji + ' ' : '') + (ev.title || 'Event');

  const icsContent = generateICS({
    eventId,
    title,
    date:            ev.date,
    time:            ev.time || null,
    location:        ev.location || null,
    description:     ev.description || null,
    eventUrl,
    durationMinutes: ev.durationMinutes || null,
  });

  const filename = (ev.title || 'event').replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.ics';

  return {
    statusCode: 200,
    headers: {
      'Content-Type':        'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control':       'no-cache',
    },
    body: icsContent,
  };
};
