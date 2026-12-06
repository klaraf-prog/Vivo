'use strict';
// Saves or updates a guest's name and email for a given event.
// Auth: Firebase ID token (grantedEvent claim) + guestSecret.
// guestSecret is a 32-hex-char client-generated random stored in localStorage.
// First write registers sha256(guestSecret) under guestSecrets/${eventId}/${guestId}.
// Subsequent writes verify the secret matches the stored hash.
// This prevents an attacker who knows a guestId (visible in poll vote keys) from
// overwriting another guest's profile — they would need the 128-bit guestSecret too.
// POST { eventId, guestId, name, email, guestSecret }
// Writes: guestProfiles/${eventId}/${guestId}/{name, email, ts}
//         guestSecrets/${eventId}/${guestId}/{hash, ts}  (admin-only, first write)
const crypto = require('crypto');
const { initAdmin, verifyUserToken, json } = require('./_studio-shared');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const GUEST_ID_RE = /^[a-z0-9]{7,30}$/i;
const GUEST_SECRET_RE = /^[0-9a-f]{32}$/i;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method Not Allowed' });

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON' }); }

  const { eventId, guestId, name, email, guestSecret } = body;
  if (!eventId || typeof eventId !== 'string' || eventId.length > 128) return json(400, { error: 'eventId invalid' });
  if (!guestId || !GUEST_ID_RE.test(guestId)) return json(400, { error: 'guestId invalid' });
  if (!name || typeof name !== 'string' || !name.trim()) return json(400, { error: 'name required' });
  if (!email || !EMAIL_RE.test(email)) return json(400, { error: 'email invalid' });
  if (!guestSecret || !GUEST_SECRET_RE.test(guestSecret)) return json(400, { error: 'guestSecret required (32 hex chars)' });

  let app;
  try { app = initAdmin(); }
  catch (e) { return json(503, { error: 'Service temporarily unavailable.' }); }
  const db = app.database();

  // Require Firebase ID token with grantedEvent claim.
  // No fallback to inviteToken — that would allow any guest to overwrite any profile.
  const authHeader = event.headers['authorization'] || '';
  if (!authHeader || !/^Bearer\s+\S/i.test(authHeader)) {
    return json(401, { error: 'Authorization header required' });
  }
  const { decoded, errorStatus } = await verifyUserToken(authHeader);
  if (!decoded) return json(errorStatus === 503 ? 503 : 403, { error: 'Access denied' });
  if (decoded.grantedEvent !== eventId) {
    return json(403, { error: 'Access denied' });
  }

  // Verify or register guestSecret — atomically via RTDB transaction.
  // This prevents a race where two parallel first-writes both see null and both succeed.
  const secretHash = crypto.createHash('sha256').update(guestSecret).digest('hex');
  const secretRef  = db.ref(`guestSecrets/${eventId}/${guestId}`);
  let allowed = false;
  try {
    const txResult = await secretRef.transaction(current => {
      if (current === null) {
        allowed = true;
        return { hash: secretHash, ts: Date.now() }; // first-write-registers
      }
      if (current && current.hash === secretHash) {
        allowed = true;
        return current; // correct secret — no change needed
      }
      return undefined; // abort: wrong secret
    });
    if (!txResult.committed) allowed = false;
  } catch (e) {
    console.error('[guest-profile] secret transaction error:', e.message);
    return json(503, { error: 'Service temporarily unavailable' });
  }
  if (!allowed) return json(403, { error: 'Access denied' });

  const uid = decoded.uid;
  await db.ref(`guestProfiles/${eventId}/${guestId}`).set({
    name:  name.trim().slice(0, 100),
    email: email.toLowerCase().trim().slice(0, 200),
    ts:    Date.now(),
  });
  await db.ref(`guestProfiles/${eventId}/_uid_map/${uid}`).set(guestId);

  return json(200, { ok: true });
};
