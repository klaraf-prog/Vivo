'use strict';
// Converts a guest participation into a registered-user account link.
// Proves guest identity via guestSecret (not email matching alone).
// Requires: verified-email Firebase ID token + guestId + guestSecret.
// Idempotent: safe to call multiple times with same (uid, guestId, eventId).
//
// POST { eventId, guestId, guestSecret }
//
// Writes (atomic multi-path update):
//   invites/${uid}/${eventId}              = true
//   userEvents/${uid}/${eventId}           = rsvpStatus  ('dabei' | 'invited')
//   guestMigrations/${eventId}/${guestId}  = { uid, ts }
const crypto = require('crypto');
const { initAdmin, verifyUserToken, json } = require('./_studio-shared');

const GUEST_ID_RE     = /^[a-z0-9]{7,30}$/i;
const GUEST_SECRET_RE = /^[0-9a-f]{32}$/i;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  // Require a verified-email Firebase ID token
  const authHeader = event.headers['authorization'] || '';
  if (!authHeader || !/^Bearer\s+\S/i.test(authHeader)) {
    return json(401, { error: 'Authorization header required' });
  }
  const { decoded, errorStatus } = await verifyUserToken(authHeader);
  if (!decoded) return json(errorStatus === 503 ? 503 : 401, { error: 'Unauthorized' });
  if (!decoded.email_verified) {
    return json(403, { error: 'Email address must be verified before account conversion' });
  }

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

  const { eventId, guestId, guestSecret } = body;
  if (!eventId || typeof eventId !== 'string' || eventId.length > 128) return json(400, { error: 'eventId invalid' });
  if (!guestId || !GUEST_ID_RE.test(guestId)) return json(400, { error: 'guestId invalid' });
  if (!guestSecret || !GUEST_SECRET_RE.test(guestSecret)) return json(400, { error: 'guestSecret required (32 hex chars)' });

  let app;
  try { app = initAdmin(); }
  catch { return json(503, { error: 'Service temporarily unavailable' }); }
  const db  = app.database();
  const uid = decoded.uid;

  // Verify event exists
  const evSnap = await db.ref(`events/${eventId}`).once('value');
  if (!evSnap.exists()) return json(404, { error: 'Event not found' });

  // Verify guestSecret hash
  const secretHash = crypto.createHash('sha256').update(guestSecret).digest('hex');
  const secretSnap = await db.ref(`guestSecrets/${eventId}/${guestId}`).once('value');
  if (!secretSnap.exists()) return json(403, { error: 'Access denied — guest identity not registered' });
  const stored = secretSnap.val();
  if (!stored || stored.hash !== secretHash) return json(403, { error: 'Access denied' });

  // Idempotency: check prior migration
  const migSnap = await db.ref(`guestMigrations/${eventId}/${guestId}`).once('value');
  if (migSnap.exists()) {
    const mig = migSnap.val();
    if (mig.uid === uid) return json(200, { ok: true, alreadyMigrated: true });
    return json(409, { error: 'Guest identity already migrated to a different account' });
  }

  const ev = evSnap.val();
  let rsvpStatus = 'invited';

  // Check new-format guestRsvps path first
  const grSnap = await db.ref(`guestRsvps/${eventId}/${guestId}`).once('value');
  if (grSnap.exists()) {
    const grStatus = grSnap.val();
    if (grStatus === 'dabei') rsvpStatus = 'dabei';
    else if (grStatus === 'vielleicht') rsvpStatus = 'vielleicht';
  }

  // Fall back to scanning rsvp entries (old format: guestId field or name-match)
  if (rsvpStatus === 'invited') {
    const rsvpsSnap = await db.ref(`events/${eventId}/rsvps`).once('value');
    if (rsvpsSnap.exists()) {
      const rsvps = rsvpsSnap.val();
      const guestProfileSnap = await db.ref(`guestProfiles/${eventId}/${guestId}`).once('value');
      const guestName = guestProfileSnap.exists() ? (guestProfileSnap.val().name || '') : '';
      for (const entry of Object.values(rsvps)) {
        if (entry.guestId === guestId && (entry.status === 'dabei' || entry.status === 'vielleicht')) {
          rsvpStatus = entry.status; break;
        }
        if (!entry.userId && guestName && entry.name === guestName && entry.status === 'dabei') {
          rsvpStatus = 'dabei'; break;
        }
      }
    }
  }

  // Also check if poll vote key g_${guestId} exists (confirmed poll = 'dabei')
  if (rsvpStatus !== 'dabei' && ev.poll && !ev.poll.active && ev.poll.confirmedOption) {
    const confirmedVotes = ev.poll.options &&
      ev.poll.options[ev.poll.confirmedOption] &&
      ev.poll.options[ev.poll.confirmedOption].votes;
    if (confirmedVotes && confirmedVotes[`g_${guestId}`]) {
      rsvpStatus = 'dabei';
    }
  }

  // Atomic multi-path write
  await db.ref().update({
    [`invites/${uid}/${eventId}`]:                    true,
    [`userEvents/${uid}/${eventId}`]:                 rsvpStatus,
    [`guestMigrations/${eventId}/${guestId}`]:        { uid, ts: Date.now() },
  });

  return json(200, { ok: true, rsvpStatus });
};
