'use strict';
// Unit tests for netlify/functions/guest-convert.js (guest-to-account migration).
//
// GM0:  module loads
// GM1:  method guard
// GM2:  auth guard — missing / invalid token → 401
// GM3:  guest session blocked — grantedEvent claim → 403
// GM4:  input validation
// GM5:  event not found → 404
// GM6:  idempotency — same uid → 200 alreadyMigrated (even without guestSecret)
// GM7:  idempotency — different uid → 409
// GM8:  wrong secret → 403
// GM9:  guestSecret not in RTDB → 403
// GM10: happy path — RSVP + votes transferred, guest entries removed
// GM11: vote-only guest (no RSVP record) — votes transferred, access granted
// GM12: RSVP conflict — user already has RSVP → 200 rsvpConflict: true, votes still transferred
// GM13: poll vote conflict — user already voted same option → user vote kept, guest vote removed
// GM14: no votes, no RSVP — 200 ok, 'invited' status
// GM15: concurrency — transaction abort (different uid won) → 409
// GM16: concurrency — transaction abort (same uid won) → 200 alreadyMigrated
// GM17: no secrets or tokens in multi-path update payload
// GM18: studioAdminUsers path never touched

const crypto = require('crypto');

const FAKE_SA_JSON = JSON.stringify({
  type: 'service_account', project_id: 'someday-test',
  private_key_id: 'k1',
  private_key: '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0Z3VS5JJcds3xHn/ygWep4VB\n-----END RSA PRIVATE KEY-----\n',
  client_email: 'firebase-adminsdk@someday-test.iam.gserviceaccount.com',
  client_id: '1', auth_uri: '', token_uri: '',
});

// ── Mock setup ────────────────────────────────────────────────────────────────

const mockVerifyIdToken = jest.fn();
const mockRootUpdate    = jest.fn().mockResolvedValue();
const mockPushKey       = jest.fn(() => ({ key: 'pushkey_x1' }));
const mockTransaction   = jest.fn();

// Per-path once responses — set in each test
let mockOnceMap = {};

const mockRef = jest.fn((path) => ({
  once:        jest.fn().mockImplementation(async () => {
    const snap = mockOnceMap[path];
    if (snap) return snap;
    return { val: () => null, exists: () => false };
  }),
  update:      mockRootUpdate,
  push:        mockPushKey,
  transaction: mockTransaction,
}));

const mockDatabase      = jest.fn(() => ({ ref: mockRef }));
const mockAuth_         = jest.fn(() => ({ verifyIdToken: mockVerifyIdToken }));
const mockInitializeApp = jest.fn(() => ({ auth: mockAuth_, database: mockDatabase }));

jest.mock('firebase-admin', () => ({
  apps: [],
  credential: { cert: jest.fn() },
  initializeApp: (...a) => mockInitializeApp(...a),
}));

beforeEach(() => {
  jest.resetModules();
  require('firebase-admin').apps.length = 0;
  mockVerifyIdToken.mockReset();
  mockRootUpdate.mockReset().mockResolvedValue();
  mockRef.mockClear();
  mockOnceMap = {};
  mockPushKey.mockReturnValue({ key: 'pushkey_x1' });
  mockInitializeApp.mockReset().mockReturnValue({ auth: mockAuth_, database: mockDatabase });
  // Default transaction: commits (no existing marker)
  mockTransaction.mockReset();
  mockTransaction.mockImplementation(async (updateFn) => {
    updateFn(null); // call it to simulate the Firebase runtime
    return {
      committed: true,
      snapshot: { val: () => null, exists: () => false },
    };
  });

  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = FAKE_SA_JSON;
  process.env.FIREBASE_RTDB_URL             = 'https://someday-test.firebaseio.com';
});

function load() { return require('../netlify/functions/guest-convert'); }

function makeReq(body, token = 'Bearer valid') {
  return { httpMethod: 'POST', headers: { authorization: token }, body: JSON.stringify(body) };
}

const GID          = 'guestid1'; // 8 chars — passes /^[a-z0-9]{7,30}$/i
const GSECRET      = 'aabbccddaabbccddaabbccddaabbccdd'; // 32 hex chars
const SECRET_HASH  = crypto.createHash('sha256').update(GSECRET).digest('hex');

function snap(value) {
  return { val: () => value, exists: () => value !== null && value !== undefined };
}

// Build a standard mockOnceMap for the happy path
function baseMap({ eventId = 'ev1', guestId = GID, uid = 'u1', hasRsvp = true, hasVotes = true } = {}) {
  const ev = {
    title: 'Test Event',
    poll: hasVotes ? {
      active: false,
      confirmedOption: 'opt1',
      options: {
        opt1: { votes: { ['g_' + guestId]: { name: 'Test Guest', ts: 1000 } } },
        opt2: { votes: {} },
      },
    } : null,
  };

  const result = {
    ['events/' + eventId]:                              snap(ev),
    ['guestMigrations/' + eventId + '/' + guestId]:    snap(null),
    ['guestSecrets/' + eventId + '/' + guestId]:       snap({ hash: SECRET_HASH }),
    ['guestProfiles/' + eventId + '/' + guestId]:      snap({ name: 'Test Guest' }),
    ['userEvents/' + uid + '/' + eventId]:              snap(null),
  };

  if (hasRsvp) {
    result['guestRsvps/' + eventId + '/' + guestId]           = snap('dabei');
    result['events/' + eventId + '/rsvps/r_' + guestId]       = snap({ name: 'Test Guest', status: 'dabei', guestId, ts: 999 });
  } else {
    result['guestRsvps/' + eventId + '/' + guestId]           = snap(null);
    result['events/' + eventId + '/rsvps/r_' + guestId]       = snap(null);
  }

  return result;
}

// ── GM0: module loads ──────────────────────────────────────────────────────────

test('GM0 module loads without SyntaxError', () => {
  expect(() => load()).not.toThrow();
});

// ── GM1: method guard ──────────────────────────────────────────────────────────

test('GM1 GET → 405', async () => {
  const { handler } = load();
  const r = await handler({ httpMethod: 'GET', headers: {}, body: '' });
  expect(r.statusCode).toBe(405);
});

// ── GM2: auth guard ────────────────────────────────────────────────────────────

test('GM2a missing Authorization header → 401', async () => {
  const { handler } = load();
  const r = await handler({ httpMethod: 'POST', headers: {}, body: '{}' });
  expect(r.statusCode).toBe(401);
});

test('GM2b invalid token → 401', async () => {
  mockVerifyIdToken.mockResolvedValue(null);
  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(401);
});

// ── GM3: guest session blocked ─────────────────────────────────────────────────

test('GM3 grantedEvent claim → 403 (guest tokens cannot convert)', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1', grantedEvent: 'ev1' });
  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(403);
  expect(JSON.parse(r.body).error).toMatch(/Guest sessions/);
});

// ── GM4: input validation ──────────────────────────────────────────────────────

test('GM4a missing eventId → 400', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  const { handler } = load();
  const r = await handler(makeReq({ guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(400);
  expect(JSON.parse(r.body).error).toMatch(/eventId/);
});

test('GM4b missing guestId → 400', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestSecret: GSECRET }));
  expect(r.statusCode).toBe(400);
  expect(JSON.parse(r.body).error).toMatch(/guestId/);
});

test('GM4c missing guestSecret → 400', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID }));
  expect(r.statusCode).toBe(400);
  expect(JSON.parse(r.body).error).toMatch(/guestSecret/);
});

test('GM4d guestSecret wrong format (too short) → 400', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: 'tooshort' }));
  expect(r.statusCode).toBe(400);
  expect(JSON.parse(r.body).error).toMatch(/guestSecret/);
});

// ── GM5: event not found ───────────────────────────────────────────────────────

test('GM5 event not found → 404', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap['events/ev1'] = snap(null);
  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(404);
});

// ── GM6: idempotency — same uid ────────────────────────────────────────────────

test('GM6a already migrated same uid (completed: true) → 200 alreadyMigrated', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = {
    'events/ev1':                          snap({ title: 'T' }),
    ['guestMigrations/ev1/' + GID]:        snap({ uid: 'u1', ts: 1000, completed: true }),
  };
  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);
  const body = JSON.parse(r.body);
  expect(body.ok).toBe(true);
  expect(body.alreadyMigrated).toBe(true);
  expect(mockRootUpdate).not.toHaveBeenCalled();
});

test('GM6b completed migration survives guestSecret deletion — marker checked before secret', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = {
    'events/ev1':                    snap({ title: 'T' }),
    ['guestMigrations/ev1/' + GID]:  snap({ uid: 'u1', ts: 1000, completed: true }),
    // guestSecrets deliberately absent — but migration should still return alreadyMigrated
  };
  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).alreadyMigrated).toBe(true);
  expect(mockRootUpdate).not.toHaveBeenCalled();
});

// ── GM7: idempotency — different uid ──────────────────────────────────────────

test('GM7 already migrated to different uid → 409', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u2' });
  mockOnceMap = {
    'events/ev1':                    snap({ title: 'T' }),
    ['guestMigrations/ev1/' + GID]:  snap({ uid: 'u1', ts: 1000 }),
  };
  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(409);
  expect(JSON.parse(r.body).error).toMatch(/different account/);
});

// ── GM8: wrong secret ──────────────────────────────────────────────────────────

test('GM8 wrong guestSecret → 403', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = {
    'events/ev1':                    snap({ title: 'T' }),
    ['guestMigrations/ev1/' + GID]:  snap(null),
    ['guestSecrets/ev1/' + GID]:     snap({ hash: 'deadbeef'.repeat(8) }), // wrong hash
  };
  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(403);
  expect(JSON.parse(r.body).error).toMatch(/Access denied/);
});

// ── GM9: guestSecret missing in RTDB ──────────────────────────────────────────

test('GM9 guestSecret not in RTDB → 403', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = {
    'events/ev1':                    snap({ title: 'T' }),
    ['guestMigrations/ev1/' + GID]:  snap(null),
    ['guestSecrets/ev1/' + GID]:     snap(null),
  };
  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(403);
  expect(JSON.parse(r.body).error).toMatch(/guest identity not registered/);
});

// ── GM10: happy path ───────────────────────────────────────────────────────────

test('GM10 happy path — RSVP + votes transferred, guest entries removed', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = baseMap();

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);

  const body = JSON.parse(r.body);
  expect(body.ok).toBe(true);
  expect(body.alreadyMigrated).toBe(false);
  expect(body.rsvpStatus).toBe('dabei');
  expect(body.votesTransferred).toBe(1);
  expect(body.rsvpConflict).toBe(false);

  expect(mockRootUpdate).toHaveBeenCalled();
  const written = mockRootUpdate.mock.calls[0][0];

  // Vote transferred to user, guest vote removed
  expect(written['events/ev1/poll/options/opt1/votes/u1']).toBe(true);
  expect(written['events/ev1/poll/options/opt1/votes/g_' + GID]).toBeNull();

  // User RSVP record created with userId (no guestId field, no email triggered)
  const rsvpKey = Object.keys(written).find(k => /^events\/ev1\/rsvps\/[^r]/.test(k));
  expect(rsvpKey).toBeTruthy();
  const rsvpEntry = written[rsvpKey];
  expect(rsvpEntry.userId).toBe('u1');
  expect(rsvpEntry.status).toBe('dabei');
  expect(rsvpEntry).not.toHaveProperty('guestId');

  // userEvents and access
  expect(written['userEvents/u1/ev1']).toBe('dabei');
  expect(written['invites/u1/ev1']).toBe(true);

  // Guest RSVP entries removed
  expect(written['guestRsvps/ev1/' + GID]).toBeNull();
  expect(written['events/ev1/rsvps/r_' + GID]).toBeNull();
  expect(written['guestProfiles/ev1/' + GID]).toBeNull();
});

// ── GM11: vote-only guest (no RSVP) ───────────────────────────────────────────

test('GM11 vote-only guest — votes transferred, invited status granted', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = baseMap({ hasRsvp: false, hasVotes: true });

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);

  const body = JSON.parse(r.body);
  expect(body.ok).toBe(true);
  expect(body.votesTransferred).toBe(1);
  expect(body.rsvpStatus).toBe('invited');
  expect(body.rsvpConflict).toBe(false);

  const written = mockRootUpdate.mock.calls[0][0];
  expect(written['events/ev1/poll/options/opt1/votes/u1']).toBe(true);
  expect(written['events/ev1/poll/options/opt1/votes/g_' + GID]).toBeNull();
  expect(written['userEvents/u1/ev1']).toBe('invited');
  expect(written['invites/u1/ev1']).toBe(true);
  // No push-key RSVP entry since no prior RSVP record
  const rsvpKey = Object.keys(written).find(k => /^events\/ev1\/rsvps\/[^r]/.test(k));
  expect(rsvpKey).toBeUndefined();
});

// ── GM12: RSVP conflict ────────────────────────────────────────────────────────

test('GM12 RSVP conflict — user already has RSVP, votes still transferred', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = {
    ...baseMap(),
    'userEvents/u1/ev1': snap('vielleicht'), // existing user RSVP
  };

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);

  const body = JSON.parse(r.body);
  expect(body.rsvpConflict).toBe(true);
  expect(body.rsvpStatus).toBe('vielleicht'); // preserves user's existing status
  expect(body.votesTransferred).toBe(1);       // votes still transferred

  const written = mockRootUpdate.mock.calls[0][0];
  // userEvents NOT overwritten
  expect(written['userEvents/u1/ev1']).toBeUndefined();
  // Vote still transferred
  expect(written['events/ev1/poll/options/opt1/votes/u1']).toBe(true);
  // Guest entries cleaned up
  expect(written['guestRsvps/ev1/' + GID]).toBeNull();
  expect(written['guestProfiles/ev1/' + GID]).toBeNull();
});

// ── GM13: poll vote conflict ───────────────────────────────────────────────────

test('GM13 poll vote conflict — user vote kept, guest vote slot removed', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  const m = baseMap();
  // Add existing user vote for opt1 to the event snapshot
  const ev = m['events/ev1'].val();
  ev.poll.options.opt1.votes['u1'] = true;
  mockOnceMap = { ...m, 'events/ev1': snap(ev) };

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);

  const body = JSON.parse(r.body);
  expect(body.votesTransferred).toBe(1); // guest slot removed

  const written = mockRootUpdate.mock.calls[0][0];
  // User vote key NOT written (no overwrite of existing user vote)
  expect(written['events/ev1/poll/options/opt1/votes/u1']).toBeUndefined();
  // Guest vote slot removed
  expect(written['events/ev1/poll/options/opt1/votes/g_' + GID]).toBeNull();
});

// ── GM14: no votes, no RSVP ───────────────────────────────────────────────────

test('GM14 no votes, no RSVP — 200 ok with invited status', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = baseMap({ hasRsvp: false, hasVotes: false });

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);

  const body = JSON.parse(r.body);
  expect(body.ok).toBe(true);
  expect(body.votesTransferred).toBe(0);
  expect(body.rsvpStatus).toBe('invited');
  expect(body.rsvpConflict).toBe(false);

  const written = mockRootUpdate.mock.calls[0][0];
  expect(written['invites/u1/ev1']).toBe(true);
  expect(written['userEvents/u1/ev1']).toBe('invited');
});

// ── GM15/GM16: concurrency ────────────────────────────────────────────────────

test('GM15 concurrency — transaction aborted (different uid won) → 409', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u2' });
  mockOnceMap = {
    'events/ev1':                    snap({ title: 'T' }),
    ['guestMigrations/ev1/' + GID]:  snap(null),
    ['guestSecrets/ev1/' + GID]:     snap({ hash: SECRET_HASH }),
    'userEvents/u2/ev1':             snap(null),
    ['guestRsvps/ev1/' + GID]:       snap(null),
    ['events/ev1/rsvps/r_' + GID]:   snap(null),
    ['guestProfiles/ev1/' + GID]:    snap(null),
  };
  // Simulate concurrent win by another uid
  mockTransaction.mockResolvedValueOnce({
    committed: false,
    snapshot: { val: () => ({ uid: 'u1', ts: 1000 }), exists: () => true },
  });

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(409);
  expect(JSON.parse(r.body).error).toMatch(/different account/);
  expect(mockRootUpdate).not.toHaveBeenCalled();
});

test('GM16 concurrency — transaction aborted (same uid won, NOT yet completed) → 202 pending', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = {
    'events/ev1':                    snap({ title: 'T' }),
    ['guestMigrations/ev1/' + GID]:  snap(null),
    ['guestSecrets/ev1/' + GID]:     snap({ hash: SECRET_HASH }),
    'userEvents/u1/ev1':             snap(null),
    ['guestRsvps/ev1/' + GID]:       snap(null),
    ['events/ev1/rsvps/r_' + GID]:   snap(null),
    ['guestProfiles/ev1/' + GID]:    snap(null),
  };
  // Concurrent request won the transaction but hasn't set completed: true yet
  mockTransaction.mockResolvedValueOnce({
    committed: false,
    snapshot: { val: () => ({ uid: 'u1', ts: 1000 }), exists: () => true },
  });

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(202);
  expect(JSON.parse(r.body).pending).toBe(true);
  expect(mockRootUpdate).not.toHaveBeenCalled();
});

test('GM16b concurrency — transaction aborted (same uid won AND completed) → 200 alreadyMigrated', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = {
    'events/ev1':                    snap({ title: 'T' }),
    ['guestMigrations/ev1/' + GID]:  snap(null),
    ['guestSecrets/ev1/' + GID]:     snap({ hash: SECRET_HASH }),
    'userEvents/u1/ev1':             snap(null),
    ['guestRsvps/ev1/' + GID]:       snap(null),
    ['events/ev1/rsvps/r_' + GID]:   snap(null),
    ['guestProfiles/ev1/' + GID]:    snap(null),
  };
  // Concurrent request already finished (completed: true)
  mockTransaction.mockResolvedValueOnce({
    committed: false,
    snapshot: { val: () => ({ uid: 'u1', ts: 1000, completed: true }), exists: () => true },
  });

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).alreadyMigrated).toBe(true);
  expect(mockRootUpdate).not.toHaveBeenCalled();
});

// ── GM17: security — no secrets or tokens in update payload ───────────────────

test('GM17 multi-path update contains no guestSecret or token values', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = baseMap();

  const { handler } = load();
  await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));

  expect(mockRootUpdate).toHaveBeenCalled();
  const written = mockRootUpdate.mock.calls[0][0];
  const stringified = JSON.stringify(written);
  expect(stringified).not.toContain(GSECRET);
  expect(stringified).not.toContain(SECRET_HASH);
  expect(stringified).not.toContain('valid'); // token value never persisted
});

// ── GM18: no studioAdminUsers touched ─────────────────────────────────────────

test('GM18 studioAdminUsers path never written', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = baseMap();

  const { handler } = load();
  await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));

  const readPaths   = mockRef.mock.calls.map(c => c[0] || '');
  const writePaths  = Object.keys(mockRootUpdate.mock.calls.length ? mockRootUpdate.mock.calls[0][0] : {});
  [...readPaths, ...writePaths].forEach(p => {
    expect(p).not.toMatch(/studioAdminUsers/);
  });
});

// ── GM19: completed flag written atomically with data transfer ────────────────

test('GM19 happy path writes completed: true and retrying: null in multi-path update', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  mockOnceMap = baseMap();

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);

  expect(mockRootUpdate).toHaveBeenCalled();
  const written = mockRootUpdate.mock.calls[0][0];
  expect(written['guestMigrations/ev1/' + GID + '/completed']).toBe(true);
  expect(written['guestMigrations/ev1/' + GID + '/retrying']).toBeNull();
});

// ── GM20: incomplete migration retry (completed: false) ───────────────────────

// Helper: sets up mockTransaction to simulate a successful retry serialization
// (the existing marker belongs to uid u1, not completed, no active retrying lock).
function setupRetryTx(existingMarker) {
  mockTransaction.mockImplementation(async (updateFn) => {
    const result = updateFn(existingMarker);
    if (result === undefined) return { committed: false, snapshot: { val: () => existingMarker } };
    return { committed: true, snapshot: { val: () => result } };
  });
}

test('GM20a incomplete migration (completed: false) → retry tx succeeds, data transferred, 200 ok', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  const existingMarker = { uid: 'u1', ts: 1000, completed: false };
  mockOnceMap = {
    ...baseMap(),
    ['guestMigrations/ev1/' + GID]: snap(existingMarker),
  };
  setupRetryTx(existingMarker);

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);

  const body = JSON.parse(r.body);
  expect(body.ok).toBe(true);
  expect(body.alreadyMigrated).toBe(false);
  // Data transfer must have happened
  expect(mockRootUpdate).toHaveBeenCalled();
});

test('GM20b incomplete retry skips secret check; retry serialization transaction is called', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  // guestSecrets absent — secret check would fail on first attempt, but retry skips it
  const existingMarker = { uid: 'u1', ts: 1000, completed: false };
  mockOnceMap = {
    ...baseMap(),
    ['guestMigrations/ev1/' + GID]: snap(existingMarker),
    ['guestSecrets/ev1/' + GID]:    snap(null), // secret deleted, still retries
  };
  setupRetryTx(existingMarker);

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).ok).toBe(true);
  // Retry serialization transaction IS called (Fix 2 guard)
  expect(mockTransaction).toHaveBeenCalledTimes(1);
});

test('GM20c incomplete retry writes completed: true and retrying: null in update', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  const existingMarker = { uid: 'u1', ts: 1000, completed: false };
  mockOnceMap = {
    ...baseMap(),
    ['guestMigrations/ev1/' + GID]: snap(existingMarker),
  };
  setupRetryTx(existingMarker);

  const { handler } = load();
  await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));

  const written = mockRootUpdate.mock.calls[0][0];
  expect(written['guestMigrations/ev1/' + GID + '/completed']).toBe(true);
  expect(written['guestMigrations/ev1/' + GID + '/retrying']).toBeNull();
});

test('GM20d active retrying flag (<60s) → retry serialization tx aborts → 503', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  const recentTs = Date.now() - 10000; // 10s ago — well within the 60s window
  const existingMarker = { uid: 'u1', ts: 1000, completed: false, retrying: recentTs };
  mockOnceMap = {
    ...baseMap(),
    ['guestMigrations/ev1/' + GID]: snap(existingMarker),
  };
  // The retry tx aborts because retrying is active (<60s)
  mockTransaction.mockResolvedValueOnce({
    committed: false,
    snapshot: { val: () => existingMarker },
  });

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(503);
  expect(JSON.parse(r.body).retryAfter).toBe(60);
  expect(mockRootUpdate).not.toHaveBeenCalled();
});

test('GM20e retry serialization tx finds completed: true → 200 alreadyMigrated', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  const completedMarker = { uid: 'u1', ts: 1000, completed: true };
  mockOnceMap = {
    ...baseMap(),
    ['guestMigrations/ev1/' + GID]: snap({ uid: 'u1', ts: 1000, completed: false }),
  };
  // Another concurrent retry finished between the idempotency check and the retry tx
  mockTransaction.mockResolvedValueOnce({
    committed: false,
    snapshot: { val: () => completedMarker },
  });

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).alreadyMigrated).toBe(true);
  expect(mockRootUpdate).not.toHaveBeenCalled();
});

test('GM20f stale retrying flag (>60s) → retry serialization tx succeeds, 200 ok', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'u1' });
  const staleTs = Date.now() - 120000; // 2 minutes ago — older than 60s limit
  const existingMarker = { uid: 'u1', ts: 1000, completed: false, retrying: staleTs };
  mockOnceMap = {
    ...baseMap(),
    ['guestMigrations/ev1/' + GID]: snap(existingMarker),
  };
  // Stale lock is overrideable; retry tx succeeds
  setupRetryTx(existingMarker);

  const { handler } = load();
  const r = await handler(makeReq({ eventId: 'ev1', guestId: GID, guestSecret: GSECRET }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).ok).toBe(true);
  expect(mockRootUpdate).toHaveBeenCalled();
});
