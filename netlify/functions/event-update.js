'use strict';
// Updates an event's date and/or time. Only the event creator may call this.
// Writes: events/$eventId/date, events/$eventId/time
// Sends idempotent in-app notifications to auth users who RSVPed (excluding creator).
// Sends idempotent date-change emails to guests who RSVPed dabei or vielleicht.
// Idempotency key for guest emails stores the new date+time value so a subsequent
// different change will still trigger a new notification.
// Uses Admin SDK — bypasses RTDB security rules (server-side only).
const { initAdmin, verifyUserToken, json } = require('./_studio-shared');
const { sendDateChangedEmail }             = require('./_email');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  const { decoded, errorStatus, errorCode } = await verifyUserToken(event.headers['authorization'] || '');
  if (!decoded) {
    if (errorStatus === 503) return json(503, { error: 'Service temporarily unavailable. Check server configuration.' });
    return json(401, { error: errorCode === 'missing-token' ? 'Unauthorized' : 'Invalid token' });
  }

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

  const { eventId, date, time } = body;
  if (!eventId || typeof eventId !== 'string') return json(400, { error: 'eventId required' });
  if (!date || !DATE_RE.test(date)) return json(400, { error: 'date must be YYYY-MM-DD' });
  if (time != null && !TIME_RE.test(time)) return json(400, { error: 'time must be HH:MM or HH:MM:SS' });

  const uid = decoded.uid;
  const db  = initAdmin().database();

  const evSnap = await db.ref(`events/${eventId}`).once('value');
  if (!evSnap.exists()) return json(404, { error: 'Event not found' });
  const ev = evSnap.val();
  if (ev.createdBy !== uid) return json(403, { error: 'Only the event creator can update this event' });
  if (ev.cancelled) return json(400, { error: 'Cannot update a cancelled event' });

  const oldDate = ev.date || null;
  const oldTime = ev.time || null;
  const newTime = time !== undefined ? (time || null) : oldTime;

  // No-op if nothing changed
  if (date === oldDate && newTime === oldTime) {
    return json(200, { ok: true, noChange: true });
  }

  await db.ref().update({
    [`events/${eventId}/date`]: date,
    [`events/${eventId}/time`]: newTime,
  });

  const now       = Date.now();
  const title     = (ev.emoji ? ev.emoji + ' ' : '') + (ev.title || 'Event');
  const dateLabel = date + (newTime ? ' · ' + newTime : '');
  const notifId   = `notif_datechange_${eventId}`;

  // In-app notifications to auth users who have this event in userEvents (except creator)
  const userEventsSnap = await db.ref('userEvents').once('value');
  const allUserEvents  = userEventsSnap.val() || {};
  const notifUpdates   = {};
  for (const [invUid, evMap] of Object.entries(allUserEvents)) {
    if (invUid === uid) continue;
    if (!evMap[eventId]) continue;
    notifUpdates[`notifications/${invUid}/${notifId}`] = {
      type: 'date_changed',
      source: 'personal',
      eventId,
      eventTitle: ev.title || '',
      eventEmoji: ev.emoji || null,
      message: `Neuer Termin: „${title}"`,
      dateLabel,
      createdAt: now,
      readAt: null,
    };
  }
  if (Object.keys(notifUpdates).length) {
    await db.ref().update(notifUpdates);
  }

  // Guest emails: dabei or vielleicht RSVPs only
  const rsvpsData = ev.rsvps || {};
  const guestUids = Object.values(rsvpsData)
    .filter(r => r.userId && r.userId.startsWith('guest_') &&
                 (r.status === 'dabei' || r.status === 'vielleicht'))
    .map(r => r.userId);

  if (guestUids.length > 0) {
    const uidMapSnap  = await db.ref(`guestProfiles/${eventId}/_uid_map`).once('value');
    const uidMap      = uidMapSnap.val() || {};
    const appOrigin   = (process.env.APP_ORIGIN || '').replace(/\/$/, '');
    const tokenSnap   = await db.ref(`inviteTokens/${eventId}`).once('value');
    const inviteToken = tokenSnap.val() || '';

    const newDateTimeKey = date + (newTime || '');

    await Promise.all(guestUids.map(async (gUid) => {
      const guestId = uidMap[gUid];
      if (!guestId) return;
      const gpSnap = await db.ref(`guestProfiles/${eventId}/${guestId}`).once('value');
      const gp     = gpSnap.val();
      if (!gp || !gp.email) return;

      // Idempotency: skip if the last-notified key matches the new date+time
      const notifRef  = db.ref(`emailNotified/${eventId}/date_changed/${guestId}`);
      const notifSnap = await notifRef.once('value');
      if (notifSnap.val() === newDateTimeKey) return;

      const eventUrl = inviteToken
        ? `${appOrigin}/?e=${encodeURIComponent(eventId)}&t=${encodeURIComponent(inviteToken)}`
        : `${appOrigin}/`;

      try {
        const result = await sendDateChangedEmail({
          to:             gp.email,
          name:           gp.name || 'Gast',
          eventTitle:     ev.title   || 'Event',
          oldDate,
          oldTime,
          newDate:        date,
          newTime,
          location:       ev.location || null,
          eventUrl,
          idempotencyKey: `${eventId}-${guestId}-datechange-${newDateTimeKey}`,
        });
        if (result && result.ok) {
          await notifRef.set(newDateTimeKey);
        }
      } catch (e) {
        console.error('[event-update] guest email error for', guestId, ':', e.message);
      }
    }));
  }

  return json(200, { ok: true, date, time: newTime });
};
