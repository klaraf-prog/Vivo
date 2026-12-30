'use strict';
// Issues a short-lived (60s), single-use download token for the ICS endpoint.
// POST /.netlify/functions/generate-ics-token
// Authorization: Bearer <firebase-id-token>
// Body: { "eventId": "..." }
// Returns: { "token": "<64-hex-chars>" }
//
// Token is stored in RTDB under _icsTokens/<token> and deleted on first use.
// No PII, no event data beyond eventId is stored in the token record.
const crypto = require('crypto');
const { initAdmin, json } = require('./_studio-shared');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  const auth = (event.headers['authorization'] || event.headers['Authorization'] || '');
  if (!auth.startsWith('Bearer ')) return json(401, { error: 'Unauthorized' });

  let payload;
  try { payload = JSON.parse(event.body || '{}'); }
  catch { return json(400, { error: 'Invalid JSON' }); }

  const { eventId } = payload;
  if (!eventId || typeof eventId !== 'string' || eventId.length > 128) {
    return json(400, { error: 'eventId required' });
  }

  let app;
  try { app = initAdmin(); }
  catch (e) {
    console.error('[ics-token] Admin init failed:', e.message);
    return json(503, { error: 'Service unavailable' });
  }

  const idToken = auth.slice(7);
  let uid;
  try {
    const decoded = await app.auth().verifyIdToken(idToken);
    uid = decoded.uid;
  } catch {
    return json(401, { error: 'Invalid or expired credential' });
  }

  const db = app.database();
  const evSnap = await db.ref(`events/${eventId}`).once('value');
  if (!evSnap.exists()) return json(404, { error: 'Event not found' });
  const ev = evSnap.val();

  if (ev.cancelled) {
    return json(403, { error: 'Calendar export not available for cancelled events' });
  }
  if (ev.poll && ev.poll.active) {
    return json(403, { error: 'Calendar export not available for open polls' });
  }
  if (!ev.date) return json(400, { error: 'No confirmed date for this event' });

  // Verify access: event creator OR any user who RSVPed/has this event in userEvents
  const isCreator = ev.createdBy === uid;
  if (!isCreator) {
    const ueSnap = await db.ref(`userEvents/${uid}/${eventId}`).once('value');
    if (!ueSnap.exists()) return json(403, { error: 'Access denied' });
  }

  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 60_000;
  await db.ref(`_icsTokens/${token}`).set({ eventId, expiresAt });

  return json(200, { token });
};
