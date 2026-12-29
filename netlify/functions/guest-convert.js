'use strict';
// Converts a guest participation into a registered-user account link.
// Proves guest identity via guestSecret (not email matching alone).
// Requires: Firebase ID token (not a guest custom token) + guestId + guestSecret.
// Idempotent: safe to call multiple times with same (uid, guestId, eventId),
//   even after the guestSecret record has been removed.
//
// POST { eventId, guestId, guestSecret }
//
// Writes (atomic multi-path update after transaction lock):
//   invites/${uid}/${eventId}                                   = true
//   userEvents/${uid}/${eventId}                                = rsvpStatus
//   guestMigrations/${eventId}/${guestId}                       = { uid, ts }  (via transaction)
//   events/${eventId}/rsvps/${pushKey}                          = { name, status, userId, ts }
//   events/${eventId}/rsvps/r_${guestId}                       = null  (removed)
//   guestRsvps/${eventId}/${guestId}                            = null  (removed)
//   guestProfiles/${eventId}/${guestId}                         = null  (removed)
//   events/${eventId}/poll/options/${optId}/votes/${uid}        = true  (for each guest vote)
//   events/${eventId}/poll/options/${optId}/votes/g_${guestId} = null  (for each guest vote)

const crypto = require('crypto');
const { initAdmin, verifyUserToken, json } = require('./_studio-shared');

const GUEST_ID_RE     = /^[a-z0-9]{7,30}$/i;
const GUEST_SECRET_RE = /^[0-9a-f]{32}$/i;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  // Require a Firebase ID token (not a guest custom-token — those carry a grantedEvent claim)
  const authHeader = event.headers['authorization'] || '';
  if (!authHeader || !/^Bearer\s+\S/i.test(authHeader)) {
    return json(401, { error: 'Authorization header required' });
  }
  const { decoded, errorStatus } = await verifyUserToken(authHeader);
  if (!decoded) return json(errorStatus === 503 ? 503 : 401, { error: 'Unauthorized' });

  // Block guest custom-token sessions (they carry a grantedEvent claim)
  if (decoded.grantedEvent) {
    return json(403, { error: 'Guest sessions may not perform account conversion' });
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

  // Idempotency: check migration marker BEFORE guestSecret so retries work
  // even after the guestSecret record has been removed.
  // Distinguishes completed migrations (completed: true) from interrupted ones.
  const migSnap = await db.ref(`guestMigrations/${eventId}/${guestId}`).once('value');
  let incompleteRetry = false;
  if (migSnap.exists()) {
    const mig = migSnap.val();
    if (!mig || mig.uid !== uid) {
      return json(409, { error: 'Guest identity already migrated to a different account' });
    }
    if (mig.completed) return json(200, { ok: true, alreadyMigrated: true });
    // Marker claimed by this user but data transfer was not completed — retry
    incompleteRetry = true;
  }

  if (!incompleteRetry) {
    // Verify guestSecret hash (only reached on first attempt, not retries)
    const secretHash = crypto.createHash('sha256').update(guestSecret).digest('hex');
    const secretSnap = await db.ref(`guestSecrets/${eventId}/${guestId}`).once('value');
    if (!secretSnap.exists()) return json(403, { error: 'Access denied — guest identity not registered' });
    const stored = secretSnap.val();
    if (!stored || stored.hash !== secretHash) return json(403, { error: 'Access denied' });

    // Atomic concurrency: claim migration slot via transaction (prevents double migration)
    let txResult;
    try {
      txResult = await db.ref(`guestMigrations/${eventId}/${guestId}`).transaction(current => {
        if (current === null) return { uid, ts: Date.now() };
        return; // abort — another request already claimed this slot
      });
    } catch {
      return json(503, { error: 'Service temporarily unavailable' });
    }

    if (!txResult.committed) {
      // Another concurrent request won the transaction
      const existing = txResult.snapshot ? txResult.snapshot.val() : null;
      if (existing && existing.uid === uid) {
        // Same account won: only treat as done if the winning request fully completed
        if (existing.completed) return json(200, { ok: true, alreadyMigrated: true });
        // Migration is still in-flight: tell client to retain credentials and retry later
        return json(202, { pending: true });
      }
      return json(409, { error: 'Guest identity already migrated to a different account' });
    }
  }

  if (incompleteRetry) {
    // Serialize concurrent retries using a transaction on the migration marker.
    // Prevents two open tabs from simultaneously entering the data transfer and
    // generating duplicate RSVP entries with different push keys.
    let retryTx;
    try {
      const nowTs = Date.now();
      retryTx = await db.ref(`guestMigrations/${eventId}/${guestId}`).transaction(current => {
        if (!current || current.uid !== uid) return; // abort
        if (current.completed) return;              // abort — another retry already finished
        if (current.retrying && (nowTs - current.retrying) < 60000) return; // abort — another active
        return { ...current, retrying: nowTs };     // claim exclusive retry right
      });
    } catch {
      return json(503, { error: 'Service temporarily unavailable' });
    }
    if (!retryTx.committed) {
      const ex = retryTx.snapshot ? retryTx.snapshot.val() : null;
      if (ex && ex.uid === uid && ex.completed) return json(200, { ok: true, alreadyMigrated: true });
      return json(503, { error: 'Migration in progress; retry later', retryAfter: 60 });
    }
  }

  const ev = evSnap.val();
  const now = Date.now();
  const update = {};

  // --- Poll vote transfer ---
  // Guest votes: g_${guestId} with value { name, ts }
  // User votes:  ${uid} with value true
  let votesTransferred = 0;
  const guestVoteKey = `g_${guestId}`;
  if (ev.poll && ev.poll.options) {
    for (const [optId, opt] of Object.entries(ev.poll.options)) {
      if (!opt || !opt.votes) continue;
      if (!opt.votes[guestVoteKey]) continue;
      // Transfer guest vote to user (keep user's existing vote if present)
      if (!opt.votes[uid]) {
        update[`events/${eventId}/poll/options/${optId}/votes/${uid}`] = true;
      }
      update[`events/${eventId}/poll/options/${optId}/votes/${guestVoteKey}`] = null;
      votesTransferred++;
    }
  }

  // --- RSVP transfer ---
  let rsvpStatus = 'invited';
  let rsvpConflict = false;
  let guestName = '';

  // Get guest RSVP status from guestRsvps
  const grSnap = await db.ref(`guestRsvps/${eventId}/${guestId}`).once('value');
  if (grSnap.exists()) {
    const grStatus = grSnap.val();
    if (grStatus === 'dabei' || grStatus === 'vielleicht' || grStatus === 'nein') {
      rsvpStatus = grStatus;
    }
  }

  // Get guest display name from RSVP record (r_${guestId}) or guestProfile
  const rsvpEntrySnap = await db.ref(`events/${eventId}/rsvps/r_${guestId}`).once('value');
  if (rsvpEntrySnap.exists()) {
    const entry = rsvpEntrySnap.val();
    if (entry && entry.name) guestName = entry.name;
  }
  if (!guestName) {
    const gpSnap = await db.ref(`guestProfiles/${eventId}/${guestId}`).once('value');
    if (gpSnap.exists()) {
      const gp = gpSnap.val();
      if (gp && gp.name) guestName = gp.name;
    }
  }

  // Check if user already has an RSVP — if so, preserve it (no overwrite)
  const existingUserSnap = await db.ref(`userEvents/${uid}/${eventId}`).once('value');
  if (existingUserSnap.exists()) {
    rsvpConflict = true;
    rsvpStatus = existingUserSnap.val() || rsvpStatus;
  } else {
    // Write user RSVP record and userEvents entry
    update[`userEvents/${uid}/${eventId}`] = rsvpStatus;
    if (grSnap.exists()) {
      // Create user RSVP entry with push key (no email triggered — migration only)
      const pushKey = db.ref(`events/${eventId}/rsvps`).push().key;
      if (pushKey) {
        update[`events/${eventId}/rsvps/${pushKey}`] = {
          name: guestName || '(Gast)',
          status: rsvpStatus,
          userId: uid,
          ts: now,
        };
      }
    } else {
      // No RSVP on record — grant invite-level access only
      update[`userEvents/${uid}/${eventId}`] = 'invited';
      rsvpStatus = 'invited';
    }
  }

  // Grant event access
  update[`invites/${uid}/${eventId}`] = true;

  // Remove all guest data (participation is now under the user account)
  update[`guestRsvps/${eventId}/${guestId}`]     = null;
  update[`events/${eventId}/rsvps/r_${guestId}`] = null;
  update[`guestProfiles/${eventId}/${guestId}`]  = null;

  // Mark migration as fully completed atomically with the data transfer.
  // Also clear any retrying lock so the marker is clean after success.
  update[`guestMigrations/${eventId}/${guestId}/completed`] = true;
  update[`guestMigrations/${eventId}/${guestId}/retrying`]  = null;

  await db.ref().update(update);

  return json(200, { ok: true, rsvpStatus, votesTransferred, rsvpConflict, alreadyMigrated: false });
};
