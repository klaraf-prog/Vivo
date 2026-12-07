'use strict';
// Creator confirms a poll option: closes the poll, sets the event date/time,
// promotes winning voters to 'dabei' RSVP, sends confirmation emails.
// Writes: events/$id.date, events/$id.time, events/$id/poll.active=false,
//         events/$id/poll.confirmedOption, events/$id/rsvps (promote winners)
// Email idempotency: emailNotified/${eventId}/poll_confirmed/${voterKey} = timestamp
const { initAdmin, verifyUserToken, json } = require('./_studio-shared');
const { sendPollConfirmedEmail } = require('./_email');
const { googleCalendarLink } = require('./_calendar');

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
      // Guest voter — key has 'g_' prefix, value is {name, ts}.
      // Guests are NOT auto-promoted to RSVP entries: a vote expresses availability,
      // not confirmed attendance. Guests receive a confirmation email with a CTA to
      // explicitly RSVP. Auto-promoting would create a duplicate when they RSVP later.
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

  // Send confirmation emails — awaited so Lambda doesn't freeze mid-send.
  // Email failure must NOT block the confirmation (always return 200).
  try {
    await _sendConfirmationEmails({ db, ev, eventId, uid, winVotes, date, time });
  } catch (e) {
    console.error('[poll-confirm] email dispatch error:', e.message);
  }

  return json(200, { ok: true });
};

async function _sendConfirmationEmails({ db, ev, eventId, uid, winVotes, date, time }) {
  if (!process.env.BREVO_API_KEY) return;

  const appOrigin = process.env.APP_ORIGIN || 'https://someday.app';
  const eventUrlBase = `${appOrigin}/?e=${encodeURIComponent(eventId)}&t=`;
  const location = ev.location || null;
  const title    = (ev.emoji ? ev.emoji + ' ' : '') + (ev.title || 'Event');

  // Look up inviteToken once (used for guest email URLs and ICS links)
  const inviteTokenSnap = await db.ref(`inviteTokens/${eventId}`).once('value');
  const inviteToken = inviteTokenSnap.val() || '';

  // Pre-compute Google Calendar link (same for all recipients)
  const calUrl = googleCalendarLink({ title, date, time, location, durationMinutes: ev.durationMinutes || null });

  // Check which voterKeys were already emailed (idempotency guard)
  const notifiedSnap = await db.ref(`emailNotified/${eventId}/poll_confirmed`).once('value');
  const alreadyNotified = notifiedSnap.val() || {};

  const toSend = [];

  for (const [voterKey, val] of Object.entries(winVotes)) {
    if (voterKey === uid) continue;
    if (alreadyNotified[voterKey]) continue;

    // Atomically claim this send slot — prevents parallel-request double-sends.
    // transaction returns committed=false if the slot is already claimed/sent.
    let claimed = false;
    try {
      const result = await db.ref(`emailQueue/${eventId}/${voterKey}`).transaction(current => {
        if (current === null) {
          claimed = true; return { status: 'processing', ts: Date.now() };
        }
        if (current.status === 'sent') return; // abort — already done
        if (current.status === 'failed') {
          claimed = true; return { status: 'processing', ts: Date.now() };
        }
        // 'processing': allow retry after 60 s in case a prior Lambda timed out
        if (current.status === 'processing' && Date.now() - (current.ts || 0) < 60000) return;
        claimed = true; return { status: 'processing', ts: Date.now() };
      });
      if (!result.committed) claimed = false;
    } catch (e) {
      console.error('[poll-confirm] queue transaction error for', voterKey, e.message);
    }
    if (!claimed) continue;

    if (val === true) {
      const profileSnap = await db.ref(`users/${voterKey}`).once('value');
      const profile = profileSnap.val() || {};
      if (profile.email) {
        // Auth users: Google Calendar link only (no inviteToken for ICS link)
        toSend.push({ voterKey, to: profile.email, name: profile.displayName || '', googleCalUrl: calUrl });
      } else {
        await db.ref(`emailQueue/${eventId}/${voterKey}`).set({ status: 'skipped', ts: Date.now() });
      }
    } else if (val && val.name) {
      const guestId   = voterKey.slice(2);
      const guestSnap = await db.ref(`guestProfiles/${eventId}/${guestId}`).once('value');
      const guest     = guestSnap.val();
      if (guest && guest.email) {
        const guestEventUrl = eventUrlBase + encodeURIComponent(inviteToken);
        const icsUrl = `${appOrigin}/.netlify/functions/generate-ics?eventId=${encodeURIComponent(eventId)}&token=${encodeURIComponent(inviteToken)}`;
        toSend.push({
          voterKey,
          to:          guest.email,
          name:        guest.name || val.name,
          url:         guestEventUrl,
          googleCalUrl: calUrl,
          icsUrl,
        });
      } else {
        await db.ref(`emailQueue/${eventId}/${voterKey}`).set({ status: 'skipped', ts: Date.now() });
      }
    }
  }

  if (toSend.length === 0) return;

  // Deduplicate by email address — if the same address appears as both an auth-user vote
  // and a guest vote (same person voted twice under different identities), keep only one
  // entry. Prefer the guest entry since it carries a personalised event URL and ICS link.
  const seenEmails = new Map();
  for (const entry of toSend) {
    const lc = entry.to.toLowerCase();
    const existing = seenEmails.get(lc);
    if (!existing || entry.icsUrl) seenEmails.set(lc, entry);
  }
  const dedupedToSend = Array.from(seenEmails.values());

  await Promise.all(dedupedToSend.map(async ({ voterKey, to, name, url, googleCalUrl: gCalUrl, icsUrl }) => {
    const result = await sendPollConfirmedEmail({
      to,
      name:           name || 'Gast',
      eventTitle:     ev.title || 'Event',
      date,
      time,
      location,
      eventUrl:       url || appOrigin,
      idempotencyKey: `${eventId}-${voterKey}-pollconfirmed`,
      googleCalUrl:   gCalUrl || null,
      icsUrl:         icsUrl || null,
    });
    if (result.ok || result.skipped) {
      await db.ref().update({
        [`emailNotified/${eventId}/poll_confirmed/${voterKey}`]: Date.now(),
        [`emailQueue/${eventId}/${voterKey}`]: { status: 'sent', ts: Date.now() },
      });
    } else {
      await db.ref(`emailQueue/${eventId}/${voterKey}`).set({
        status: 'failed', error: result.error || 'unknown', ts: Date.now(),
      });
    }
  }));
}
