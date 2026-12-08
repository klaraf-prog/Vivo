'use strict';
// Updates a user's RSVP for a Firebase event.
// Guest path:  guestRsvps/$eventId/$guestId = status
//              events/$eventId/rsvps/r_$guestId = { name, status, guestId, ts }
// Auth path:   userEvents/$uid/$eventId = status
//              events/$eventId/rsvps/$rsvpKey = { name, status, userId, ts }
// Status values: 'dabei' | 'vielleicht' | 'nein'
const crypto = require('crypto');
const { initAdmin, verifyUserToken, json } = require('./_studio-shared');
const { sendPollConfirmedEmail }           = require('./_email');

const VALID_STATUSES  = new Set(['dabei', 'vielleicht', 'nein']);
const GUEST_ID_RE     = /^[a-z0-9]{7,30}$/i;
const GUEST_SECRET_RE = /^[0-9a-f]{32}$/i;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  const { decoded, errorStatus, errorCode } = await verifyUserToken(event.headers['authorization'] || '');
  if (!decoded) {
    if (errorStatus === 503) return json(503, { error: 'Service temporarily unavailable. Check server configuration.' });
    return json(401, { error: errorCode === 'missing-token' ? 'Unauthorized' : 'Invalid token' });
  }

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

  const { eventId, status, guestId: bodyGuestId, guestSecret: bodyGuestSecret, inviteToken } = body;
  if (!eventId) return json(400, { error: 'eventId required' });
  if (!VALID_STATUSES.has(status)) return json(400, { error: 'status must be dabei|vielleicht|nein' });

  const uid     = decoded.uid;
  const isGuest = decoded.grantedEvent === eventId;
  const db      = initAdmin().database();

  const evSnap = await db.ref(`events/${eventId}`).once('value');
  if (!evSnap.exists()) return json(404, { error: 'Event not found' });
  const ev = evSnap.val();

  // Access check for non-guest, non-creator users
  if (!isGuest && ev.createdBy !== uid) {
    const [inviteSnap, existingRsvpSnap] = await Promise.all([
      db.ref(`invites/${uid}/${eventId}`).once('value'),
      db.ref(`userEvents/${uid}/${eventId}`).once('value'),
    ]);
    if (!inviteSnap.exists() && !existingRsvpSnap.exists()) {
      if (inviteToken && typeof inviteToken === 'string') {
        const tokenSnap = await db.ref(`inviteTokens/${eventId}`).once('value');
        if (!tokenSnap.exists() || tokenSnap.val() !== inviteToken) {
          return json(403, { error: 'Access denied' });
        }
        await db.ref(`invites/${uid}/${eventId}`).set(true);
      } else {
        const userSpacesSnap = await db.ref(`userSpaces/${uid}`).once('value');
        const memberSpaceIds = Object.keys(userSpacesSnap.val() || {});
        const spEvSnaps = await Promise.all(memberSpaceIds.map(spId => db.ref(`spaceEvents/${spId}/${eventId}`).once('value')));
        if (!spEvSnaps.some(s => s.exists())) return json(403, { error: 'Access denied: not invited to this event' });
      }
    }
  }

  let name, guestId = null, guestEmail = null;
  if (isGuest) {
    if (!bodyGuestId || !GUEST_ID_RE.test(bodyGuestId)) return json(400, { error: 'guestId required' });
    if (!bodyGuestSecret || !GUEST_SECRET_RE.test(bodyGuestSecret)) return json(400, { error: 'guestSecret required (32 hex chars)' });
    const secretHash = crypto.createHash('sha256').update(bodyGuestSecret).digest('hex');
    const secretSnap = await db.ref(`guestSecrets/${eventId}/${bodyGuestId}`).once('value');
    if (!secretSnap.exists()) return json(400, { error: 'Guest profile required: submit name and email first' });
    const stored = secretSnap.val();
    if (!stored || stored.hash !== secretHash) return json(403, { error: 'Access denied' });
    const gpSnap = await db.ref(`guestProfiles/${eventId}/${bodyGuestId}`).once('value');
    const gp     = gpSnap.val();
    if (!gp || !gp.name || !gp.email) return json(400, { error: 'Guest profile incomplete: name and email required' });
    guestId = bodyGuestId; name = gp.name; guestEmail = gp.email;
  } else {
    const profile = (await db.ref(`users/${uid}`).once('value')).val() || {};
    name = profile.displayName || decoded.email || 'Gast';
  }

  const now = Date.now();
  let updates;
  if (isGuest) {
    const rsvpKey = `r_${guestId}`;
    updates = {
      [`guestRsvps/${eventId}/${guestId}`]:   status,
      [`events/${eventId}/rsvps/${rsvpKey}`]: { name, status, guestId, ts: now },
    };
  } else {
    const rsvpsSnap = await db.ref(`events/${eventId}/rsvps`).once('value');
    const rsvps = rsvpsSnap.val() || {};
    const existingKey = Object.entries(rsvps).find(([, r]) => r.userId === uid)?.[0];
    const rsvpKey = existingKey || db.ref(`events/${eventId}/rsvps`).push().key;
    updates = {
      [`userEvents/${uid}/${eventId}`]:       status,
      [`events/${eventId}/rsvps/${rsvpKey}`]: { name, status, userId: uid, ts: now },
    };
  }
  await db.ref().update(updates);

  // Confirmation email for guest 'dabei'
  if (isGuest && status === 'dabei' && guestEmail) {
    const rsvpKey = `r_${guestId}`;
    const notifRef = db.ref(`emailNotified/${eventId}/rsvp_confirmed/${rsvpKey}`);
    const notifSnap = await notifRef.once('value');
    if (!notifSnap.exists()) {
      const appOrigin = (process.env.APP_ORIGIN || '').replace(/\/$/, '');
      const tokenSnap = await db.ref(`inviteTokens/${eventId}`).once('value');
      const invTok = tokenSnap.val() || '';
      const eventUrl = invTok ? `${appOrigin}/?e=${encodeURIComponent(eventId)}&t=${encodeURIComponent(invTok)}` : `${appOrigin}/`;
      try {
        const result = await sendPollConfirmedEmail({ to: guestEmail, name, eventTitle: ev.title || 'Event', date: ev.date || null, time: ev.time || null, location: ev.location || null, eventUrl, idempotencyKey: `${eventId}-${rsvpKey}-rsvpconfirmed` });
        if (result && result.ok) await notifRef.set(true);
      } catch (e) { console.error('[event-rsvp] email error:', e.message); }
    }
  }

  return json(200, { ok: true, eventId, status });
};
