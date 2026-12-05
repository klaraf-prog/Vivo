'use strict';
// Saves or updates a guest's name and email for a given event.
// Requires a valid invite token — proves the caller legitimately accessed the event.
// POST { eventId, guestId, name, email, inviteToken }
// Writes: guestProfiles/${eventId}/${guestId}/{name, email, ts}
// Security: only the event creator can read guestProfiles (enforced in Firebase rules).
const { initAdmin, json } = require('./_studio-shared');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const GUEST_ID_RE = /^[a-z0-9]{7,30}$/i;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

  const { eventId, guestId, name, email, inviteToken } = body;
  if (!eventId || typeof eventId !== 'string' || eventId.length > 128) return json(400, { error: 'eventId invalid' });
  if (!guestId || !GUEST_ID_RE.test(guestId)) return json(400, { error: 'guestId invalid (alphanumeric, 7–30 chars)' });
  if (!name || typeof name !== 'string' || !name.trim()) return json(400, { error: 'name required' });
  if (!email || !EMAIL_RE.test(email)) return json(400, { error: 'email invalid' });
  if (!inviteToken || typeof inviteToken !== 'string') return json(400, { error: 'inviteToken required' });

  let app;
  try { app = initAdmin(); }
  catch (e) { return json(503, { error: 'Service temporarily unavailable.' }); }
  const db = app.database();

  // Validate invite token — prevents writes from parties without access to this event
  const tokenSnap = await db.ref(`inviteTokens/${eventId}`).once('value');
  if (!tokenSnap.exists() || tokenSnap.val() !== inviteToken) {
    return json(403, { error: 'Invalid or expired invite token' });
  }

  await db.ref(`guestProfiles/${eventId}/${guestId}`).set({
    name:  name.trim().slice(0, 100),
    email: email.toLowerCase().trim().slice(0, 200),
    ts:    Date.now(),
  });

  return json(200, { ok: true });
};
