'use strict';
// Updates a user's RSVP for a Firebase event.
// Writes: userEvents/$uid/$eventId = status
//         events/$eventId/rsvps/$rsvpKey = { name, status, userId, ts }
// Status values: 'dabei' | 'vielleicht' | 'nein'
// For guests (grantedEvent claim): name is read from guestProfiles via _uid_map.
// Sends idempotent RSVP confirmation email for 'dabei' guest RSVPs.
const { initAdmin, verifyUserToken, json } = require('./_studio-shared');
const { sendPollConfirmedEmail }           = require('./_email');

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

  const uid     = decoded.uid;
  const isGuest = decoded.grantedEvent === eventId;
  const db      = initAdmin().database();

  // Verify the event exists
  const evSnap = await db.ref(`events/${eventId}`).once('value');
  if (!evSnap.exists()) return json(404, { error: 'Event not found' });

  const ev = evSnap.val();

  // Access check: creator and guests with grantedEvent claim are always allowed;
  // others must have a personal invite, an existing RSVP, or space membership.
  if (ev.createdBy !== uid && !isGuest) {
    const [inviteSnap, existingRsvpSnap] = await Promise.all([
      db.ref(`invites/${uid}/${eventId}`).once('value'),
      db.ref(`userEvents/${uid}/${eventId}`).once('value'),
    ]);
    if (!inviteSnap.exists() && !existingRsvpSnap.exists()) {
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

  // Resolve display name: for guests, look up server-side validated profile
  let name;
  let guestId    = null;
  let guestEmail = null;
  if (isGuest) {
    const uidMapSnap = await db.ref(`guestProfiles/${eventId}/_uid_map/${uid}`).once('value');
    guestId = uidMapSnap.val();
    if (!guestId) return json(400, { error: 'Guest profile required: submit name and email first' });
    const gpSnap = await db.ref(`guestProfiles/${eventId}/${guestId}`).once('value');
    const gp     = gpSnap.val();
    if (!gp || !gp.name || !gp.email) {
      return json(400, { error: 'Guest profile incomplete: name and email required' });
    }
    name       = gp.name;
    guestEmail = gp.email;
  } else {
    const profile = (await db.ref(`users/${uid}`).once('value')).val() || {};
    name = profile.displayName || decoded.email || 'Gast';
  }

  // Find existing RSVP key for this user, or create new
  const rsvpsSnap   = await db.ref(`events/${eventId}/rsvps`).once('value');
  const rsvps       = rsvpsSnap.val() || {};
  const existingKey = Object.entries(rsvps).find(([, r]) => r.userId === uid)?.[0];

  const rsvpKey = existingKey || db.ref(`events/${eventId}/rsvps`).push().key;
  const updates = {
    [`userEvents/${uid}/${eventId}`]:       status,
    [`events/${eventId}/rsvps/${rsvpKey}`]: { name, status, userId: uid, ts: Date.now() },
  };

  await db.ref().update(updates);

  // Send idempotent RSVP confirmation email for 'dabei' guest RSVPs
  if (isGuest && status === 'dabei' && guestEmail) {
    const notifRef  = db.ref(`emailNotified/${eventId}/rsvp_confirmed/${rsvpKey}`);
    const notifSnap = await notifRef.once('value');
    if (!notifSnap.exists()) {
      const appOrigin   = (process.env.APP_ORIGIN || '').replace(/\/$/, '');
      const tokenSnap   = await db.ref(`inviteTokens/${eventId}`).once('value');
      const inviteToken = tokenSnap.val() || '';
      const eventUrl    = inviteToken
        ? `${appOrigin}/?e=${encodeURIComponent(eventId)}&t=${encodeURIComponent(inviteToken)}`
        : `${appOrigin}/`;
      try {
        const result = await sendPollConfirmedEmail({
          to:             guestEmail,
          name,
          eventTitle:     ev.title    || 'Event',
          date:           ev.date     || null,
          time:           ev.time     || null,
          location:       ev.location || null,
          eventUrl,
          idempotencyKey: `${eventId}-${rsvpKey}-rsvpconfirmed`,
        });
        if (result && result.ok) {
          await notifRef.set(true);
        }
      } catch (e) {
        console.error('[event-rsvp] email error:', e.message);
      }
    }
  }

  return json(200, { ok: true, eventId, status });
};
