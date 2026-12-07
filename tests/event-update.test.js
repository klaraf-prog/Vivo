'use strict';
// Unit tests for netlify/functions/event-update.js
// EU1: module loads, EU2: method guard, EU3: auth guard, EU4: validation,
// EU5: creator only, EU6: cancelled event → 400, EU7: no-op when no change,
// EU8: updates date + in-app notifications, EU9: guest date-change email sent,
// EU10: idempotency guard prevents duplicate email for same date+time,
// EU11: re-send allowed for a subsequent different change

jest.mock('../netlify/functions/_email', () => ({
  sendDateChangedEmail:   jest.fn().mockResolvedValue({ ok: true }),
  sendPollConfirmedEmail: jest.fn().mockResolvedValue({ ok: true }),
  sendEventCancelledEmail: jest.fn().mockResolvedValue({ ok: true }),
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

function load() { return require('../netlify/functions/event-update'); }

function makeEvent(body, token = 'Bearer valid') {
  return { httpMethod: 'POST', headers: { authorization: token }, body: JSON.stringify(body) };
}

// ── EU1 ───────────────────────────────────────────────────────────────────

test('EU1 module loads without SyntaxError', () => {
  expect(() => load()).not.toThrow();
});

// ── EU2 ───────────────────────────────────────────────────────────────────

test('EU2 GET → 405', async () => {
  const { handler } = load();
  const r = await handler({ httpMethod: 'GET', headers: {}, body: '' });
  expect(r.statusCode).toBe(405);
});

// ── EU3 ───────────────────────────────────────────────────────────────────

test('EU3 missing token → 401', async () => {
  const { handler } = load();
  const r = await handler({ httpMethod: 'POST', headers: {}, body: '{}' });
  expect(r.statusCode).toBe(401);
});

// ── EU4 ───────────────────────────────────────────────────────────────────

test('EU4 missing date → 400', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  const { handler } = load();
  const r = await handler(makeEvent({ eventId: 'ev1' }));
  expect(r.statusCode).toBe(400);
  expect(JSON.parse(r.body).error).toMatch(/date/i);
});

test('EU4b invalid date format → 400', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  const { handler } = load();
  const r = await handler(makeEvent({ eventId: 'ev1', date: '01.06.2025' }));
  expect(r.statusCode).toBe(400);
});

// ── EU5 ───────────────────────────────────────────────────────────────────

test('EU5 non-creator → 403', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'other' });
  mockOnceMap['events/ev1'] = { val: () => ({ createdBy: 'creator1' }), exists: () => true };
  const { handler } = load();
  const r = await handler(makeEvent({ eventId: 'ev1', date: '2025-06-01' }));
  expect(r.statusCode).toBe(403);
});

// ── EU6 ───────────────────────────────────────────────────────────────────

test('EU6 cancelled event → 400', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  mockOnceMap['events/ev1'] = { val: () => ({ createdBy: 'creator1', cancelled: true }), exists: () => true };
  const { handler } = load();
  const r = await handler(makeEvent({ eventId: 'ev1', date: '2025-06-01' }));
  expect(r.statusCode).toBe(400);
  expect(JSON.parse(r.body).error).toMatch(/cancelled/i);
});

// ── EU7 ───────────────────────────────────────────────────────────────────

test('EU7 same date and time → 200 noChange:true, no RTDB writes', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  mockOnceMap['events/ev1'] = { val: () => ({ createdBy: 'creator1', date: '2025-06-01', time: '19:00' }), exists: () => true };
  const { handler } = load();
  const r = await handler(makeEvent({ eventId: 'ev1', date: '2025-06-01', time: '19:00' }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).noChange).toBe(true);
  expect(mockRootUpdate).not.toHaveBeenCalled();
});

// ── EU8 ───────────────────────────────────────────────────────────────────

test('EU8 valid date change → updates RTDB and sends in-app notifications', async () => {
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  mockOnceMap['events/ev1'] = {
    val: () => ({ createdBy: 'creator1', title: 'Party', date: '2025-06-01', time: '19:00', rsvps: null }),
    exists: () => true,
  };
  mockOnceMap['userEvents'] = {
    val: () => ({ otherUser: { ev1: 'dabei' } }),
    exists: () => true,
  };
  mockOnceMap['guestProfiles/ev1/_uid_map'] = { val: () => null, exists: () => false };
  mockOnceMap['inviteTokens/ev1'] = { val: () => null, exists: () => false };

  const { handler } = load();
  const r = await handler(makeEvent({ eventId: 'ev1', date: '2025-07-15', time: '20:00' }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).date).toBe('2025-07-15');

  const firstUpdateArg = mockRootUpdate.mock.calls[0][0];
  expect(firstUpdateArg['events/ev1/date']).toBe('2025-07-15');
  expect(firstUpdateArg['events/ev1/time']).toBe('20:00');

  const allUpdateKeys = mockRootUpdate.mock.calls.flatMap(c => Object.keys(c[0]));
  expect(allUpdateKeys.some(k => k.startsWith('notifications/otherUser/'))).toBe(true);
});

// ── EU9 ───────────────────────────────────────────────────────────────────

test('EU9 guest with dabei RSVP receives date-change email', async () => {
  const { sendDateChangedEmail } = require('../netlify/functions/_email');
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  mockOnceMap['events/ev1'] = {
    val: () => ({
      createdBy: 'creator1', title: 'Party', date: '2025-06-01', time: '19:00',
      rsvps: { r1: { userId: 'guest_abc', status: 'dabei' } },
    }),
    exists: () => true,
  };
  mockOnceMap['userEvents'] = { val: () => ({}), exists: () => true };
  mockOnceMap['guestProfiles/ev1/_uid_map'] = { val: () => ({ guest_abc: 'gid1' }), exists: () => true };
  mockOnceMap['guestProfiles/ev1/gid1']     = { val: () => ({ name: 'Hans', email: 'hans@example.com' }), exists: () => true };
  mockOnceMap['emailNotified/ev1/date_changed/gid1'] = { val: () => null, exists: () => false };
  mockOnceMap['inviteTokens/ev1'] = { val: () => 'tok123', exists: () => true };

  const { handler } = load();
  const r = await handler(makeEvent({ eventId: 'ev1', date: '2025-07-15', time: '20:00' }));
  expect(r.statusCode).toBe(200);
  expect(sendDateChangedEmail).toHaveBeenCalledWith(expect.objectContaining({
    to: 'hans@example.com', name: 'Hans', eventTitle: 'Party',
    newDate: '2025-07-15', newTime: '20:00',
    oldDate: '2025-06-01', oldTime: '19:00',
  }));
  expect(mockSet).toHaveBeenCalledWith('2025-07-1520:00');
});

// ── EU10 ──────────────────────────────────────────────────────────────────

test('EU10 guest email not resent for same date+time (idempotency)', async () => {
  const { sendDateChangedEmail } = require('../netlify/functions/_email');
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  mockOnceMap['events/ev1'] = {
    val: () => ({
      createdBy: 'creator1', title: 'Party', date: '2025-06-01', time: '19:00',
      rsvps: { r1: { userId: 'guest_abc', status: 'dabei' } },
    }),
    exists: () => true,
  };
  mockOnceMap['userEvents'] = { val: () => ({}), exists: () => true };
  mockOnceMap['guestProfiles/ev1/_uid_map'] = { val: () => ({ guest_abc: 'gid1' }), exists: () => true };
  mockOnceMap['guestProfiles/ev1/gid1']     = { val: () => ({ name: 'Hans', email: 'hans@example.com' }), exists: () => true };
  // Idempotency key already set for this exact date+time
  mockOnceMap['emailNotified/ev1/date_changed/gid1'] = { val: () => '2025-07-1520:00', exists: () => true };
  mockOnceMap['inviteTokens/ev1'] = { val: () => null, exists: () => false };

  const { handler } = load();
  await handler(makeEvent({ eventId: 'ev1', date: '2025-07-15', time: '20:00' }));
  expect(sendDateChangedEmail).not.toHaveBeenCalled();
});

// ── EU11 ──────────────────────────────────────────────────────────────────

test('EU11 guest email re-sent for a subsequent different change', async () => {
  const { sendDateChangedEmail } = require('../netlify/functions/_email');
  mockVerifyIdToken.mockResolvedValue({ uid: 'creator1' });
  mockOnceMap['events/ev1'] = {
    val: () => ({
      createdBy: 'creator1', title: 'Party', date: '2025-07-15', time: '20:00',
      rsvps: { r1: { userId: 'guest_abc', status: 'dabei' } },
    }),
    exists: () => true,
  };
  mockOnceMap['userEvents'] = { val: () => ({}), exists: () => true };
  mockOnceMap['guestProfiles/ev1/_uid_map'] = { val: () => ({ guest_abc: 'gid1' }), exists: () => true };
  mockOnceMap['guestProfiles/ev1/gid1']     = { val: () => ({ name: 'Hans', email: 'hans@example.com' }), exists: () => true };
  // Previous notification was for a different date — allow re-send
  mockOnceMap['emailNotified/ev1/date_changed/gid1'] = { val: () => '2025-07-1520:00', exists: () => true };
  mockOnceMap['inviteTokens/ev1'] = { val: () => null, exists: () => false };

  const { handler } = load();
  // New change to a different date
  const r = await handler(makeEvent({ eventId: 'ev1', date: '2025-08-20', time: '18:00' }));
  expect(r.statusCode).toBe(200);
  expect(sendDateChangedEmail).toHaveBeenCalledWith(expect.objectContaining({
    to: 'hans@example.com', newDate: '2025-08-20', newTime: '18:00',
  }));
});
