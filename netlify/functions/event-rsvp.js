'use strict';
// Updates a user's RSVP for a Firebase event.
// Writes: userEvents/$uid/$eventId = status
//         events/$eventId/rsvps/$rsvpKey = { name, status, userId, ts }
// Status values: 'dabei' | 'vielleicht' | 'nein'
const { initAdmin, verifyUserToken, json } = require('./_studio-shared');

const VALID_STATUSES = new Set(['dabei', 'vielleicht', 'nein']);

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  const { decoded, errorStatus, errorCode } = await verifyUserToken(event.headers['authorization'] || '');
  if (!decoded) {
    if (errorStatus === 503) return json(503, { error: 'Service temporarily unavailable. Check server configuration.' });
    return json(401, { error: errorCode === 'missing-token' ? 'Unauthorized' : 'Invalid token' });
  }

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

  const { eventId, status } = body;
  if (!eventId) return json(400, { error: 'eventId required' });
  if (!VALID_STATUSES.has(status)) return json(400, { error: 'status must be dabei|vielleicht|nein' });

  const uid = decoded.uid;
  const db  = initAdmin().database();

  // Verify the event exists
  const evSnap = await db.ref(`events/${eventId}`).once('value');
  if (!evSnap.exists()) return json(404, { error: 'Event not found' });

  // Access check: must be creator, have a grantedEvent claim, have been invited,
  // or already have an RSVP entry
  const ev = evSnap.val();
  if (ev.createdBy !== uid && decoded.grantedEvent !== eventId) {
    const [inviteSnap, existingRsvpSnap] = await Promise.all([
      db.ref(`invites/${uid}/${eventId}`).once('value'),
      db.ref(`userEvents/${uid}/${eventId}`).once('value'),
    ]);
    if (!inviteSnap.exists() && !existingRsvpSnap.exists()) {
      // Last resort: allow if the event appears in any space the user is a member of
      const userSpacesSnap = await db.ref(`userSpaces/${uid}`).once('value');
      const memberSpaceIds = Object.keys(userSpacesSnap.val() || {});
      const spEvSnaps = await Promise.all(
        memberSpaceIds.map(spId => db.ref(`spaceEvents/${spId}/${eventId}`).once('value'))
      );
      if (!spEvSnaps.some(s => s.exists())) {
        return json(403, { error: 'Access denied: not invited to this event' });
      }
    }
  }

  const profile   = (await db.ref(`users/${uid}`).once('value')).val() || {};
  const guestName = typeof body.guestName === 'string' ? body.guestName.trim().slice(0, 100) : '';
  if (decoded.grantedEvent && !guestName) {
    return json(400, { error: 'guestName required for guest RSVP' });
  }
  // For custom-token guests guestName takes priority (they have no RTDB profile)
  const name      = (decoded.grantedEvent ? guestName : null) || profile.displayName || guestName || decoded.email || uid;

  // Find existing RSVP key for this user, or create new
  const rsvpsSnap = await db.ref(`events/${eventId}/rsvps`).once('value');
  const rsvps     = rsvpsSnap.val() || {};
  const existingKey = Object.entries(rsvps).find(([, r]) => r.userId === uid)?.[0];

  const rsvpKey  = existingKey || db.ref(`events/${eventId}/rsvps`).push().key;
  const updates  = {
    [`userEvents/${uid}/${eventId}`]:             status,
    [`events/${eventId}/rsvps/${rsvpKey}`]:       { name, status, userId: uid, ts: Date.now() },
  };

  await db.ref().update(updates);
  return json(200, { ok: true, eventId, status });
};
