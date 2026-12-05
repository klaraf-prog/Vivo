'use strict';
// Creator confirms a poll option: closes the poll, sets the event date/time,
// promotes winning voters to 'dabei' RSVP, sends confirmation emails.
// Writes: events/$id.date, events/$id.time, events/$id/poll.active=false,
//         events/$id/poll.confirmedOption, events/$id/rsvps (promote winners)
// Email idempotency: emailNotified/${eventId}/poll_confirmed/${voterKey} = timestamp
const { initAdmin, verifyUserToken, json } = require('./_studio-shared');
const { sendPollConfirmedEmail } = require('./_email');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  const { decoded, errorStatus, errorCode } = await verifyUserToken(event.headers['authorization'] || '');
  if (!decoded) {
    if (errorStatus === 503) return json(503, { error: 'Service temporarily unavailable.' });
    return json(401, { error: errorCode === 'missing-token' ? 'Unauthorized' : 'Invalid token' });
  }

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

  const { eventId, optionId, date, time } = body;
  if (!eventId || typeof eventId !== 'string') return json(400, { error: 'eventId required' });
  if (!optionId || typeof optionId !== 'string') return json(400, { error: 'optionId required' });
  if (!date || !DATE_RE.test(date)) return json(400, { error: 'date must be YYYY-MM-DD' });
  if (time != null && !TIME_RE.test(time)) return json(400, { error: 'time must be HH:MM' });

  const uid = decoded.uid;
  const db  = initAdmin().database();

  // Verify caller is the event creator
  const evSnap = await db.ref(`events/${eventId}`).once('value');
  if (!evSnap.exists()) return json(404, { error: 'Event not found' });
  const ev = evSnap.val();
  if (ev.createdBy !== uid) return json(403, { error: 'Only the event creator can confirm a poll option' });

  // Verify poll is active and option exists
  const poll = ev.poll;
  if (!poll || !poll.active) return json(400, { error: 'No active poll on this event' });
  if (!poll.options || !poll.options[optionId]) return json(400, { error: 'Poll option not found' });

  const now = Date.now();
  const rsvpsSnap = await db.ref(`events/${eventId}/rsvps`).once('value');
  const rsvps = rsvpsSnap.val() || {};

  // Build existing RSVP index: userId → rsvp push-key
  const rsvpPushKey = {};
  Object.entries(rsvps).forEach(([key, r]) => { if (r.userId) rsvpPushKey[r.userId] = key; });

  // Collect winning votes
  const winVotes = poll.options[optionId].votes || {};
  const updates = {
    [`events/${eventId}/date`]:                  date,
    [`events/${eventId}/time`]:                  time || null,
    [`events/${eventId}/poll/active`]:            false,
    [`events/${eventId}/poll/confirmedOption`]:   optionId,
  };

  // Promote winning logged-in voters to 'dabei'
  const needsName = Object.entries(winVotes)
    .filter(([k, val]) => val === true && !rsvpPushKey[k])
    .map(([k]) => k);

  const nameMap = {};
  await Promise.all(needsName.map(async voterUid => {
    const s = await db.ref(`users/${voterUid}/displayName`).once('value');
    nameMap[voterUid] = s.val() || 'Unbekannt';
  }));

  for (const [key, val] of Object.entries(winVotes)) {
    if (val === true) {
      // Logged-in user
      if (rsvpPushKey[key]) {
        updates[`events/${eventId}/rsvps/${rsvpPushKey[key]}/status`] = 'dabei';
      } else {
        const newKey = db.ref(`events/${eventId}/rsvps`).push().key;
        updates[`events/${eventId}/rsvps/${newKey}`] = {
          name: nameMap[key] || 'Unbekannt', status: 'dabei', userId: key, ts: now,
        };
        rsvpPushKey[key] = newKey;
      }
      updates[`userEvents/${key}/${eventId}`] = 'dabei';
    } else if (val && val.name) {
      // Guest voter — key has 'g_' prefix, value is {name, ts}; never a Firebase UID
      const isFirebaseUid = !key.startsWith('g_');
      const existingKey   = isFirebaseUid ? rsvpPushKey[key] : null;
      if (existingKey) {
        updates[`events/${eventId}/rsvps/${existingKey}/status`] = 'dabei';
      } else {
        const newKey = db.ref(`events/${eventId}/rsvps`).push().key;
        const entry  = { name: val.name, status: 'dabei', ts: now };
        if (isFirebaseUid) entry.userId = key;
        updates[`events/${eventId}/rsvps/${newKey}`] = entry;
        if (isFirebaseUid) rsvpPushKey[key] = newKey;
      }
      if (isFirebaseUid) updates[`userEvents/${key}/${eventId}`] = 'dabei';
    }
  }

  await db.ref().update(updates);

  // Notify all winners (authenticated users who voted for this option)
  const title = (ev.emoji ? ev.emoji + ' ' : '') + (ev.title || 'Event');
  const dateLabel = date + (time ? ' · ' + time : '');
  const notifId = `notif_poll_${eventId}`;
  const notifUpdates = {};
  for (const [voterUid, val] of Object.entries(winVotes)) {
    if (val !== true) continue; // skip guest voters (val is {name,ts} for guests, true for auth users)
    if (voterUid === uid) continue; // don't notify the creator
    notifUpdates[`notifications/${voterUid}/${notifId}`] = {
      type: 'poll_confirmed',
      source: 'personal',
      eventId,
      eventTitle: ev.title || '',
      eventEmoji: ev.emoji || null,
      message: `Termin bestätigt: „${title}"`,
      dateLabel,
      createdAt: now,
      readAt: null,
    };
  }
  if (Object.keys(notifUpdates).length) {
    await db.ref().update(notifUpdates);
  }

  // Send confirmation emails — fire-and-forget, never blocks the main response
  _sendConfirmationEmails({ db, ev, eventId, uid, winVotes, date, time }).catch(e => {
    console.error('[poll-confirm] email dispatch error:', e.message);
  });

  return json(200, { ok: true });
};

async function _sendConfirmationEmails({ db, ev, eventId, uid, winVotes, date, time }) {
  if (!process.env.RESEND_API_KEY) return;

  const appOrigin = process.env.APP_ORIGIN || 'https://someday.app';
  const eventUrl  = `${appOrigin}/?e=${encodeURIComponent(eventId)}&t=`;
  const title     = (ev.emoji ? ev.emoji + ' ' : '') + (ev.title || 'Event');
  const location  = ev.location || null;

  // Check which voterKeys were already emailed (idempotency)
  const notifiedSnap = await db.ref(`emailNotified/${eventId}/poll_confirmed`).once('value');
  const alreadyNotified = notifiedSnap.val() || {};

  const emailQueue = [];

  for (const [voterKey, val] of Object.entries(winVotes)) {
    if (voterKey === uid) continue; // don't email the creator
    if (alreadyNotified[voterKey]) continue; // already sent

    if (val === true) {
      // Authenticated user: get email from their RTDB profile
      const profileSnap = await db.ref(`users/${voterKey}`).once('value');
      const profile = profileSnap.val() || {};
      if (profile.email) {
        emailQueue.push({ voterKey, to: profile.email, name: profile.displayName || '' });
      }
    } else if (val && val.name) {
      // Guest voter: voterKey is 'g_{guestId}', look up guestProfiles
      const guestId = voterKey.slice(2); // strip 'g_' prefix
      const guestSnap = await db.ref(`guestProfiles/${eventId}/${guestId}`).once('value');
      const guest = guestSnap.val();
      if (guest && guest.email) {
        // Build invite link so guest can access the confirmed event
        const inviteTokenSnap = await db.ref(`inviteTokens/${eventId}`).once('value');
        const inviteToken = inviteTokenSnap.val() || '';
        emailQueue.push({
          voterKey,
          to:   guest.email,
          name: guest.name || val.name,
          url:  eventUrl + encodeURIComponent(inviteToken),
        });
      }
    }
  }

  if (emailQueue.length === 0) return;

  const sentUpdates = {};
  await Promise.all(emailQueue.map(async ({ voterKey, to, name, url }) => {
    const result = await sendPollConfirmedEmail({
      to,
      name:       name || 'Gast',
      eventTitle: ev.title || 'Event',
      date,
      time,
      location,
      eventUrl:   url || appOrigin,
    });
    if (result.ok || result.skipped) {
      sentUpdates[`emailNotified/${eventId}/poll_confirmed/${voterKey}`] = Date.now();
    }
  }));

  if (Object.keys(sentUpdates).length) {
    await db.ref().update(sentUpdates);
  }
}
