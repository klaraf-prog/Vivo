'use strict';
// Unit tests for netlify/functions/event-cancel.js
// EC1: module loads, EC2: method guard, EC3: auth guard, EC4: creator only,
// EC5: already cancelled → 200 already:true, EC6: cancels event + notifies users,
// EC7: guest email sent on cancellation, EC8: guest email idempotency guard

jest.mock('../netlify/functions/_email', () => ({
  sendEventCancelledEmail: jest.fn().mockResolvedValue({ ok: true }),
  sendPollConfirmedEmail:  jest.fn().mockResolvedValue({ ok: true }),
  sendDateChangedEmail:    jest.fn().mockResolvedValue({ ok: true }),
}));

const FAKE_SA_JSON = JSON.stringify({
  type: 'service_account', project_id: 'someday-test',
  private_key_id: 'k1',
  private_key: '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0Z3VS5JJcds3xHn/ygWep4VB\n-----END RSA PRIVATE KEY-----\n',
  client_email: 'firebase-adminsdk@someday-test.iam.gserviceaccount.com',
  client_id: '1', auth_uri: '', token_uri: '',
});

const mockVerifyIdToken = jest.fn();
const mockRootUpdate    = jest.fn();
const mockSet           = jest.fn();

let mockOnceMap = {};

const mockRef = jest.fn((path) => ({
  once: jest.fn().mockImplementation(async () => mockOnceMap[path] || { val: () => null, exists: () => false }),
  update: mockRootUpdate,
  set:    mockSet,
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
  mockSet.mockReset().mockResolvedValue();
  mockRef.mockClear();
  mockOnceMap = {};
  mockInitializeApp.mockReset();
  mockInitializeApp.mockReturnValue({ auth: mockAuth_, database: mockDatabase });

  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = FAKE_SA_JSON;
  process.env.FIREBASE_RTDB_URL             = 'https://someday-test.firebaseio.com';
});

function load() { return require('../netlify/functions/event-cancel'); }

function makeEvent(body, token = 'Bearer valid') {
  return { httpMethod: 'POST', headers: { authorization: token }, body: JSON.stringify(body) };
}

// ── EC1 ───────────────────────────────────────────────────────────────────

test('EC1 module loads without SyntaxError', () => {
  expect(() => load()).not.toThrow();
});

// ── EC2 ───────────────────────────────────────────────────────────────────

test('EC2 GET → 405', async () => {
  const { handler } = load();
  const r = await handler({ httpMethod: 'GET', headers: {}, body: '' });
  expect(r.statusCode).toBe(405);
});

// ── EC3 ───────────────────────────────────────────────────────────────────

test('EC3 missing token → 401', async () => {
  const { handler } = load();
  const r = await handler({ httpMethod: 'POST', headers: {}, body: '{}' });
  expect(r.statusCode).toBe(401);
});

// ── EC4 ───────────────────────────────────────────────────────────────────

test('EC4 non-creator → 403', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'other' });
  mockOnceMap['events/ev1'] = { val: () => ({ createdBy: 'creator1', title: 'Test' }), exists: () => true };
  const { handler } = load();
  const r = await handler(makeEvent({ eventId: 'ev1' }));
  expect(r.statusCode).toBe(403);
});

// ── EC5 ───────────────────────────────────────────────────────────────────

test('EC5 already cancelled → 200 already:true', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  mockOnceMap['events/ev1'] = { val: () => ({ createdBy: 'creator1', cancelled: true }), exists: () => true };
  const { handler } = load();
  const r = await handler(makeEvent({ eventId: 'ev1' }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).already).toBe(true);
});

// ── EC6 ───────────────────────────────────────────────────────────────────

test('EC6 creator cancels event → writes cancelled flag + in-app notifications', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  mockOnceMap['events/ev1'] = { val: () => ({ createdBy: 'creator1', title: 'Test Event', rsvps: null }), exists: () => true };
  mockOnceMap['userSpaces/creator1'] = { val: () => null, exists: () => false };
  mockOnceMap['userEvents'] = {
    val: () => ({ otherUser: { ev1: 'dabei' } }),
    exists: () => true,
  };
  mockOnceMap['guestProfiles/ev1/_uid_map'] = { val: () => null, exists: () => false };
  mockOnceMap['inviteTokens/ev1'] = { val: () => null, exists: () => false };

  const { handler } = load();
  const r = await handler(makeEvent({ eventId: 'ev1' }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).ok).toBe(true);

  const allUpdates = mockRootUpdate.mock.calls.flatMap(c => Object.keys(c[0]));
  expect(allUpdates).toContain('events/ev1/cancelled');
  expect(allUpdates.some(k => k.startsWith('notifications/otherUser/'))).toBe(true);
});

// ── EC7 ───────────────────────────────────────────────────────────────────

test('EC7 guest with dabei RSVP receives cancellation email', async () => {
  const { sendEventCancelledEmail } = require('../netlify/functions/_email');
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  mockOnceMap['events/ev1'] = {
    val: () => ({
      createdBy: 'creator1', title: 'Dinner', date: '2025-06-01', time: '19:00',
      rsvps: { r1: { userId: 'guest_abc', status: 'dabei' } },
    }),
    exists: () => true,
  };
  mockOnceMap['userSpaces/creator1'] = { val: () => null, exists: () => false };
  mockOnceMap['userEvents']           = { val: () => ({}), exists: () => true };
  mockOnceMap['guestProfiles/ev1/_uid_map'] = { val: () => ({ guest_abc: 'gid1' }), exists: () => true };
  mockOnceMap['guestProfiles/ev1/gid1']     = { val: () => ({ name: 'Hans', email: 'hans@example.com' }), exists: () => true };
  mockOnceMap['emailNotified/ev1/event_cancelled/gid1'] = { val: () => null, exists: () => false };
  mockOnceMap['inviteTokens/ev1'] = { val: () => null, exists: () => false };

  const { handler } = load();
  const r = await handler(makeEvent({ eventId: 'ev1' }));
  expect(r.statusCode).toBe(200);
  expect(sendEventCancelledEmail).toHaveBeenCalledWith(expect.objectContaining({
    to: 'hans@example.com', name: 'Hans', eventTitle: 'Dinner',
  }));
  expect(mockSet).toHaveBeenCalledWith(true);
});

// ── EC8 ───────────────────────────────────────────────────────────────────

test('EC8 guest email not resent if idempotency flag already set', async () => {
  const { sendEventCancelledEmail } = require('../netlify/functions/_email');
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  mockOnceMap['events/ev1'] = {
    val: () => ({
      createdBy: 'creator1', title: 'Dinner',
      rsvps: { r1: { userId: 'guest_abc', status: 'dabei' } },
    }),
    exists: () => true,
  };
  mockOnceMap['userSpaces/creator1'] = { val: () => null, exists: () => false };
  mockOnceMap['userEvents']           = { val: () => ({}), exists: () => true };
  mockOnceMap['guestProfiles/ev1/_uid_map'] = { val: () => ({ guest_abc: 'gid1' }), exists: () => true };
  mockOnceMap['guestProfiles/ev1/gid1']     = { val: () => ({ name: 'Hans', email: 'hans@example.com' }), exists: () => true };
  // Already sent — idempotency flag set
  mockOnceMap['emailNotified/ev1/event_cancelled/gid1'] = { val: () => true, exists: () => true };
  mockOnceMap['inviteTokens/ev1'] = { val: () => null, exists: () => false };

  const { handler } = load();
  await handler(makeEvent({ eventId: 'ev1' }));
  expect(sendEventCancelledEmail).not.toHaveBeenCalled();
});
