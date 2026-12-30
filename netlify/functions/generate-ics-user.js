'use strict';
// Serves an ICS calendar file for an authenticated user.
// GET /.netlify/functions/generate-ics-user?token=<64-hex-chars>
//
// The token is issued by generate-ics-token.js, is single-use, and expires in 60 s.
// Navigating window.location.href to this URL works on all platforms:
//   - iOS Safari / Chrome-on-iOS: triggers the system "In Kalender öffnen?" dialog
//   - Desktop browsers: downloads the file without leaving the page
const { initAdmin, json } = require('./_studio-shared');
const { generateICS } = require('./_calendar');

const TOKEN_RE = /^[0-9a-f]{64}$/;

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') return json(405, { error: 'Method Not Allowed' });

  const { token } = event.queryStringParameters || {};
  if (!token || !TOKEN_RE.test(token)) return json(400, { error: 'Invalid token format' });

  let app;
  try { app = initAdmin(); }
  catch (e) {
    console.error('[ics-user] Admin init failed:', e.message);
    return json(503, { error: 'Service unavailable' });
  }
  const db = app.database();

  const tokenSnap = await db.ref(`_icsTokens/${token}`).once('value');
  if (!tokenSnap.exists()) return json(404, { error: 'Token not found or already used' });

  const { eventId, expiresAt } = tokenSnap.val();

  // Delete immediately — single-use even if already expired
  await db.ref(`_icsTokens/${token}`).remove();

  if (Date.now() > expiresAt) return json(410, { error: 'Token expired' });

  if (!eventId || typeof eventId !== 'string') return json(400, { error: 'Malformed token data' });

  const evSnap = await db.ref(`events/${eventId}`).once('value');
  if (!evSnap.exists()) return json(404, { error: 'Event not found' });
  const ev = evSnap.val();

  if (!ev.date) return json(400, { error: 'No confirmed date for this event' });

  const appOrigin = process.env.APP_ORIGIN || 'https://app.someday.social';
  const eventUrl  = `${appOrigin}/?e=${encodeURIComponent(eventId)}`;
  const title     = (ev.emoji ? ev.emoji + ' ' : '') + (ev.title || 'Event');
  const descParts = [ev.details || ev.description || null, eventUrl].filter(Boolean);

  const icsContent = generateICS({
    eventId,
    title,
    date:            ev.date,
    time:            ev.time            || null,
    location:        ev.location        || null,
    description:     descParts.join('\n\n'),
    eventUrl,
    durationMinutes: ev.durationMinutes || null,
  });

  const filename = (ev.title || 'event').replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.ics';

  return {
    statusCode: 200,
    headers: {
      'Content-Type':        'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control':       'no-store, no-cache',
    },
    body: icsContent,
  };
};
