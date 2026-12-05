'use strict';
// Retries failed confirmation emails for an event without re-triggering poll-confirm.
// POST { eventId } with the event creator's Firebase ID token.
// Processes all emailQueue entries with status='failed' for the given event.
// Uses the same transaction logic as poll-confirm to prevent parallel double-sends.
const { initAdmin, verifyUserToken, json } = require('./_studio-shared');
const { sendPollConfirmedEmail } = require('./_email');
const { googleCalendarLink } = require('./_calendar');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  const { decoded, errorStatus } = await verifyUserToken(event.headers['authorization'] || '');
  if (!decoded) return json(errorStatus === 503 ? 503 : 401, { error: 'Unauthorized' });

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

  const { eventId } = body;
  if (!eventId || typeof eventId !== 'string') return json(400, { error: 'eventId required' });

  if (!process.env.BREVO_API_KEY) return json(503, { error: 'Email provider not configured' });

  let app;
  try { app = initAdmin(); }
  catch { return json(503, { error: 'Service unavailable' }); }
  const db = app.database();

  // Verify the caller is the event creator
  const evSnap = await db.ref(`events/${eventId}`).once('value');
  if (!evSnap.exists()) return json(404, { error: 'Event not found' });
  const ev = evSnap.val();
  if (ev.createdBy !== decoded.uid) return json(403, { error: 'Only the event creator can retry emails' });

  // Event must have a confirmed date (poll closed)
  if (!ev.date) return json(400, { error: 'Event has no confirmed date — confirm the poll first' });
  if (ev.poll && ev.poll.active) return json(400, { error: 'Poll is still active' });

  const queueSnap = await db.ref(`emailQueue/${eventId}`).once('value');
  if (!queueSnap.exists()) return json(200, { ok: true, retried: 0, message: 'No email queue entries found' });

  const queue = queueSnap.val();
  const failedKeys = Object.entries(queue)
    .filter(([, v]) => v && v.status === 'failed')
    .map(([k]) => k);

  if (failedKeys.length === 0) return json(200, { ok: true, retried: 0, message: 'No failed entries to retry' });

  const appOrigin = process.env.APP_ORIGIN || 'https://someday.app';
  const inviteTokenSnap = await db.ref(`inviteTokens/${eventId}`).once('value');
  const inviteToken = inviteTokenSnap.val() || '';
  const title    = (ev.emoji ? ev.emoji + ' ' : '') + (ev.title || 'Event');
  const calUrl   = googleCalendarLink({ title, date: ev.date, time: ev.time || null, location: ev.location || null });
  const location = ev.location || null;

  let succeeded = 0;
  let stillFailed = 0;

  await Promise.all(failedKeys.map(async (voterKey) => {
    // Claim slot atomically — same logic as poll-confirm
    let claimed = false;
    try {
      const result = await db.ref(`emailQueue/${eventId}/${voterKey}`).transaction(current => {
        if (!current || current.status !== 'failed') return; // abort if status changed
        claimed = true;
        return { status: 'processing', ts: Date.now() };
      });
      if (!result.committed) claimed = false;
    } catch (e) {
      console.error('[email-retry] transaction error for', voterKey, e.message);
    }
    if (!claimed) return;

    // Look up email address
    let to, name, eventUrl, icsUrl;
    const isGuest = voterKey.startsWith('g_');
    if (isGuest) {
      const guestId   = voterKey.slice(2);
      const guestSnap = await db.ref(`guestProfiles/${eventId}/${guestId}`).once('value');
      const guest     = guestSnap.val();
      if (!guest || !guest.email) {
        await db.ref(`emailQueue/${eventId}/${voterKey}`).set({ status: 'skipped', ts: Date.now() });
        return;
      }
      to       = guest.email;
      name     = guest.name || '';
      eventUrl = `${appOrigin}/?e=${encodeURIComponent(eventId)}&t=${encodeURIComponent(inviteToken)}`;
      icsUrl   = `${appOrigin}/.netlify/functions/generate-ics?eventId=${encodeURIComponent(eventId)}&token=${encodeURIComponent(inviteToken)}`;
    } else {
      const profileSnap = await db.ref(`users/${voterKey}`).once('value');
      const profile     = profileSnap.val() || {};
      if (!profile.email) {
        await db.ref(`emailQueue/${eventId}/${voterKey}`).set({ status: 'skipped', ts: Date.now() });
        return;
      }
      to       = profile.email;
      name     = profile.displayName || '';
      eventUrl = appOrigin;
      icsUrl   = null;
    }

    const result = await sendPollConfirmedEmail({
      to, name: name || 'Gast',
      eventTitle:     ev.title || 'Event',
      date:           ev.date,
      time:           ev.time || null,
      location,
      eventUrl,
      idempotencyKey: `${eventId}-${voterKey}-pollconfirmed-retry`,
      googleCalUrl:   calUrl,
      icsUrl,
    });

    if (result.ok || result.skipped) {
      succeeded++;
      await db.ref().update({
        [`emailNotified/${eventId}/poll_confirmed/${voterKey}`]: Date.now(),
        [`emailQueue/${eventId}/${voterKey}`]: { status: 'sent', ts: Date.now() },
      });
    } else {
      stillFailed++;
      await db.ref(`emailQueue/${eventId}/${voterKey}`).set({
        status: 'failed', error: result.error || 'unknown', ts: Date.now(),
      });
    }
  }));

  return json(200, { ok: true, retried: failedKeys.length, succeeded, stillFailed });
};
