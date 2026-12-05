'use strict';
/**
 * P4-A integration tests: Guest Identity Security
 *
 * Verifies:
 * 1. guest-event no longer puts guestId in custom token claims
 * 2. guest-profile rejects requests without Firebase ID token
 * 3. guest-profile rejects inviteToken-fallback attempts (no such fallback exists)
 * 4. guestSecret first-write-registers: two guests cannot overwrite each other
 * 5. Cross-identity prevention: attacker with guestId but wrong secret is blocked
 *
 * Run via emulators:exec — same as other integration suites.
 */

const admin  = require('firebase-admin');
const crypto = require('crypto');

const { handler: guestEventHandler }   = require('../../netlify/functions/guest-event');
const { handler: guestProfileHandler } = require('../../netlify/functions/guest-profile');

// ─── Emulator bootstrap ───────────────────────────────────────────────────────
let app, db, auth;

function makeDummySA() {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    type: 'service_account',
    project_id: 'demo-vivo-test',
    private_key_id: 'test-p4',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    client_email: 'p4-test@demo-vivo-test.iam.gserviceaccount.com',
    client_id: '777',
    auth_uri:  'https://accounts.google.com/o/oauth2/auth',
    token_uri: 'https://oauth2.googleapis.com/token',
  };
}

const EMULATOR_AVAILABLE = !!process.env.FIREBASE_DATABASE_EMULATOR_HOST;
if (!EMULATOR_AVAILABLE) {
  test.skip('Firebase Emulator not running — set FIREBASE_DATABASE_EMULATOR_HOST to run these tests', () => {});
}

beforeAll(async () => {
  if (!EMULATOR_AVAILABLE) throw new Error('Emulator not running');

  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify(makeDummySA());
  process.env.FIREBASE_RTDB_URL = `http://127.0.0.1:9000/?ns=demo-vivo-test`;

  require('../../netlify/functions/_studio-shared')._resetForTesting();

  app  = admin.initializeApp({
    credential:  admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)),
    databaseURL: process.env.FIREBASE_RTDB_URL,
    projectId:   'demo-vivo-test',
  }, 'p4-test-' + Date.now());

  db   = app.database();
  auth = app.auth();
}, 30000);

afterAll(async () => {
  if (!EMULATOR_AVAILABLE || !db) return;
  await db.ref('/').remove();
  await app.delete();
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  delete process.env.FIREBASE_RTDB_URL;
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeGuestSecret() {
  return crypto.randomBytes(16).toString('hex'); // 32 hex chars
}

function makeGuestId() {
  return crypto.randomBytes(5).toString('hex') + 'aaa'; // 13 alphanumeric chars
}

/** GET helper for guest-event */
function getGuestEvent(eventId, token) {
  return guestEventHandler({
    httpMethod: 'GET',
    queryStringParameters: { eventId, token },
    headers: {},
    body: null,
  });
}

/** POST helper for guest-profile */
function postGuestProfile(body, idToken) {
  return guestProfileHandler({
    httpMethod: 'POST',
    queryStringParameters: {},
    headers: {
      'content-type': 'application/json',
      ...(idToken ? { authorization: 'Bearer ' + idToken } : {}),
    },
    body: JSON.stringify(body),
  });
}

/** Obtain a Firebase custom token then exchange it for an ID token via emulator REST API */
async function guestIdToken(customToken) {
  const url = `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: customToken, returnSecureToken: true }),
  });
  const data = await resp.json();
  return data.idToken;
}

// ─── Test suite ───────────────────────────────────────────────────────────────

describe('P4-A: guest-event token claims', () => {
  let eventId, inviteToken;

  beforeEach(async () => {
    eventId     = 'evt_p4a_' + Date.now();
    inviteToken = crypto.randomBytes(16).toString('hex');
    await db.ref(`events/${eventId}`).set({ title: 'P4 Test Event', createdBy: 'host123' });
    await db.ref(`inviteTokens/${eventId}`).set(inviteToken);
  });

  afterEach(async () => {
    await db.ref(`events/${eventId}`).remove();
    await db.ref(`inviteTokens/${eventId}`).remove();
  });

  test('custom token does NOT contain guestId claim', async () => {
    const res  = await getGuestEvent(eventId, inviteToken);
    expect(res.statusCode).toBe(200);
    const { customToken } = JSON.parse(res.body);
    expect(customToken).toBeTruthy();

    // Decode the JWT payload (middle segment)
    const payload = JSON.parse(Buffer.from(customToken.split('.')[1], 'base64url').toString());
    // Should have grantedEvent, must NOT have guestId
    expect(payload.claims).toMatchObject({ grantedEvent: eventId });
    expect(payload.claims).not.toHaveProperty('guestId');
  });

  test('custom token rejects wrong invite token', async () => {
    const res = await getGuestEvent(eventId, 'wrong_token_12345678901234567890');
    expect(res.statusCode).toBe(403);
  });
});

describe('P4-A: guest-profile identity protection', () => {
  let eventId, inviteToken;

  beforeEach(async () => {
    eventId     = 'evt_p4b_' + Date.now();
    inviteToken = crypto.randomBytes(16).toString('hex');
    await db.ref(`events/${eventId}`).set({ title: 'P4 Profile Test', createdBy: 'host123' });
    await db.ref(`inviteTokens/${eventId}`).set(inviteToken);
  });

  afterEach(async () => {
    await db.ref(`events/${eventId}`).remove();
    await db.ref(`inviteTokens/${eventId}`).remove();
    await db.ref(`guestProfiles/${eventId}`).remove();
    await db.ref(`guestSecrets/${eventId}`).remove();
  });

  test('rejects request without Authorization header', async () => {
    const res = await postGuestProfile({
      eventId,
      guestId:     makeGuestId(),
      name:        'Alice',
      email:       'alice@example.com',
      guestSecret: makeGuestSecret(),
    }, null /* no token */);
    expect(res.statusCode).toBe(401);
  });

  test('rejects request with invalid token', async () => {
    const res = await postGuestProfile({
      eventId,
      guestId:     makeGuestId(),
      name:        'Alice',
      email:       'alice@example.com',
      guestSecret: makeGuestSecret(),
    }, 'not.a.valid.token');
    expect(res.statusCode).toBeGreaterThanOrEqual(401);
    expect(res.statusCode).toBeLessThan(500);
  });

  test('rejects token for a different event (grantedEvent mismatch)', async () => {
    // Get a valid token but for a different event
    const otherEventId = 'evt_other_' + Date.now();
    const otherToken   = crypto.randomBytes(16).toString('hex');
    await db.ref(`events/${otherEventId}`).set({ title: 'Other Event', createdBy: 'host123' });
    await db.ref(`inviteTokens/${otherEventId}`).set(otherToken);

    const { body: evBody } = await getGuestEvent(otherEventId, otherToken);
    const { customToken }  = JSON.parse(evBody);
    const idToken          = await guestIdToken(customToken);

    const res = await postGuestProfile({
      eventId,          // <-- this event, but token is for otherEvent
      guestId:     makeGuestId(),
      name:        'Attacker',
      email:       'attacker@example.com',
      guestSecret: makeGuestSecret(),
    }, idToken);
    expect(res.statusCode).toBe(403);

    await db.ref(`events/${otherEventId}`).remove();
    await db.ref(`inviteTokens/${otherEventId}`).remove();
  });
});

describe('P4-A: guestSecret first-write-registers', () => {
  let eventId, inviteToken, customToken, idToken;

  beforeAll(async () => {
    if (!EMULATOR_AVAILABLE) return;
    eventId     = 'evt_p4c_' + Date.now();
    inviteToken = crypto.randomBytes(16).toString('hex');
    await db.ref(`events/${eventId}`).set({ title: 'Secret Test', createdBy: 'host123' });
    await db.ref(`inviteTokens/${eventId}`).set(inviteToken);

    const evRes    = await getGuestEvent(eventId, inviteToken);
    ({ customToken } = JSON.parse(evRes.body));
    idToken = await guestIdToken(customToken);
  });

  afterAll(async () => {
    if (!EMULATOR_AVAILABLE) return;
    await db.ref(`events/${eventId}`).remove();
    await db.ref(`inviteTokens/${eventId}`).remove();
    await db.ref(`guestProfiles/${eventId}`).remove();
    await db.ref(`guestSecrets/${eventId}`).remove();
  });

  test('first guest can register and save profile', async () => {
    const guestId     = makeGuestId();
    const guestSecret = makeGuestSecret();

    const res = await postGuestProfile({ eventId, guestId, name: 'Alice', email: 'alice@example.com', guestSecret }, idToken);
    expect(res.statusCode).toBe(200);

    const snap = await db.ref(`guestProfiles/${eventId}/${guestId}`).once('value');
    expect(snap.val()).toMatchObject({ name: 'Alice', email: 'alice@example.com' });

    // Secret hash is stored server-side
    const secretSnap = await db.ref(`guestSecrets/${eventId}/${guestId}`).once('value');
    expect(secretSnap.exists()).toBe(true);
    expect(secretSnap.val().hash).toBeTruthy();
  });

  test('same guest can update profile with correct secret', async () => {
    const guestId     = makeGuestId();
    const guestSecret = makeGuestSecret();

    await postGuestProfile({ eventId, guestId, name: 'Bob', email: 'bob@example.com', guestSecret }, idToken);
    const res2 = await postGuestProfile({ eventId, guestId, name: 'Bob Updated', email: 'bob2@example.com', guestSecret }, idToken);
    expect(res2.statusCode).toBe(200);
  });

  test('attacker with guestId but wrong secret is rejected (cross-identity prevention)', async () => {
    const victimId     = makeGuestId();
    const victimSecret = makeGuestSecret();
    const attackSecret = makeGuestSecret();

    // Victim registers first
    await postGuestProfile({ eventId, guestId: victimId, name: 'Victim', email: 'victim@example.com', guestSecret: victimSecret }, idToken);

    // Attacker knows victimId (visible in poll keys as g_{guestId}) but has a different secret
    const attackRes = await postGuestProfile({
      eventId,
      guestId:     victimId,
      name:        'Attacker',
      email:       'attacker@example.com',
      guestSecret: attackSecret,
    }, idToken);
    expect(attackRes.statusCode).toBe(403);

    // Victim's profile is unchanged
    const snap = await db.ref(`guestProfiles/${eventId}/${victimId}`).once('value');
    expect(snap.val().name).toBe('Victim');
    expect(snap.val().email).toBe('victim@example.com');
  });

  test('two different guests can each save their own profile independently', async () => {
    const guest1Id     = makeGuestId();
    const guest1Secret = makeGuestSecret();
    const guest2Id     = makeGuestId();
    const guest2Secret = makeGuestSecret();

    const [res1, res2] = await Promise.all([
      postGuestProfile({ eventId, guestId: guest1Id, name: 'Guest One', email: 'g1@example.com', guestSecret: guest1Secret }, idToken),
      postGuestProfile({ eventId, guestId: guest2Id, name: 'Guest Two', email: 'g2@example.com', guestSecret: guest2Secret }, idToken),
    ]);
    expect(res1.statusCode).toBe(200);
    expect(res2.statusCode).toBe(200);

    const [snap1, snap2] = await Promise.all([
      db.ref(`guestProfiles/${eventId}/${guest1Id}`).once('value'),
      db.ref(`guestProfiles/${eventId}/${guest2Id}`).once('value'),
    ]);
    expect(snap1.val().name).toBe('Guest One');
    expect(snap2.val().name).toBe('Guest Two');
  });
});
