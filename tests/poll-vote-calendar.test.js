'use strict';
// Tests for calendar visibility: poll-vote.js writes userEvents for authenticated users.
//
// PVC0: module loads
// PVC1: authenticated new vote → userEvents/${uid}/${eventId} = 'invited' set atomically
// PVC2: authenticated vote with existing RSVP → userEvents not overwritten
// PVC3: authenticated vote toggle off (remove) → userEvents not changed
// PVC4: guest vote → no userEvents change

const { initAdmin, json } = require('../netlify/functions/_studio-shared');

// ── Mock setup ────────────────────────────────────────────────────────────────

const mockVerifyUserToken = jest.fn();
const mockRootUpdate      = jest.fn().mockResolvedValue();
const mockSet             = jest.fn().mockResolvedValue();
const mockRemove          = jest.fn().mockResolvedValue();

let mockOnceMap = {};

const mockRef = jest.fn((path) => ({
  once:   jest.fn().mockImplementation(async () => {
    const snap = mockOnceMap[path];
    if (snap) return snap;
    return { val: () => null, exists: () => false };
  }),
  set:    mockSet,
  remove: mockRemove,
  update: mockRootUpdate,
}));

const mockDatabase      = jest.fn(() => ({ ref: mockRef }));
const mockAuth_         = jest.fn(() => ({ verifyIdToken: jest.fn() }));
const mockInitializeApp = jest.fn(() => ({ auth: mockAuth_, database: mockDatabase }));

jest.mock('firebase-admin', () => ({
  apps: [],
  credential: { cert: jest.fn() },
  initializeApp: (...a) => mockInitializeApp(...a),
}));

jest.mock('../netlify/functions/_studio-shared', () => {
  const actual = jest.requireActual('../netlify/functions/_studio-shared');
  return {
    ...actual,
    verifyUserToken: (...a) => mockVerifyUserToken(...a),
    initAdmin: jest.fn(() => ({ database: mockDatabase })),
    json: actual.json,
  };
});

const FAKE_SA_JSON = JSON.stringify({
  type: 'service_account', project_id: 'someday-test',
  private_key_id: 'k1',
  private_key: '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0Z3VS5JJcds3xHn/ygWep4VB\n-----END RSA PRIVATE KEY-----\n',
  client_email: 'firebase-adminsdk@someday-test.iam.gserviceaccount.com',
  client_id: '1', auth_uri: '', token_uri: '',
});

beforeEach(() => {
  jest.resetModules();
  require('firebase-admin').apps.length = 0;
  mockVerifyUserToken.mockReset();
  mockRootUpdate.mockReset().mockResolvedValue();
  mockSet.mockReset().mockResolvedValue();
  mockRemove.mockReset().mockResolvedValue();
  mockRef.mockClear();
  mockOnceMap = {};
  mockInitializeApp.mockReset().mockReturnValue({ auth: mockAuth_, database: mockDatabase });
  process.env.FIREBASE_SERVICE_ACCOUNT_JSON = FAKE_SA_JSON;
  process.env.FIREBASE_RTDB_URL             = 'https://someday-test.firebaseio.com';
});

function load() { return require('../netlify/functions/poll-vote'); }

function makeAuthReq(body) {
  return {
    httpMethod: 'POST',
    headers:    { authorization: 'Bearer valid-token' },
    body:       JSON.stringify(body),
  };
}

function makeGuestReq(body) {
  return {
    httpMethod: 'POST',
    headers:    {},
    body:       JSON.stringify(body),
  };
}

function snap(value) {
  return { val: () => value, exists: () => value !== null && value !== undefined };
}

// Active-poll event fixture
const EV = {
  title: 'Test',
  poll: {
    active: true,
    options: {
      opt1: { votes: {} },
    },
  },
};

// ── PVC0: module loads ─────────────────────────────────────────────────────────

test('PVC0 module loads without SyntaxError', () => {
  expect(() => load()).not.toThrow();
});

// ── PVC1: authenticated new vote → userEvents set ─────────────────────────────

test('PVC1 authenticated new vote sets userEvents to invited when not present', async () => {
  mockVerifyUserToken.mockResolvedValue({ decoded: { uid: 'u1' }, errorStatus: null, errorCode: null });
  mockOnceMap = {
    'events/ev1':              snap(EV),
    'invites/u1/ev1':          snap(true),
    'events/ev1/poll/options/opt1/votes/u1': snap(null), // no prior vote
    'userEvents/u1/ev1':       snap(null),               // no prior userEvents
  };

  const { handler } = load();
  const r = await handler(makeAuthReq({ eventId: 'ev1', optionId: 'opt1' }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).voted).toBe(true);

  // multi-path update must include both vote and userEvents
  expect(mockRootUpdate).toHaveBeenCalled();
  const paths = mockRootUpdate.mock.calls[0][0];
  expect(paths['events/ev1/poll/options/opt1/votes/u1']).toBe(true);
  expect(paths['userEvents/u1/ev1']).toBe('invited');
});

// ── PVC2: authenticated vote with existing RSVP → userEvents not overwritten ──

test('PVC2 authenticated vote does not overwrite existing RSVP in userEvents', async () => {
  mockVerifyUserToken.mockResolvedValue({ decoded: { uid: 'u1' }, errorStatus: null, errorCode: null });
  mockOnceMap = {
    'events/ev1':              snap(EV),
    'invites/u1/ev1':          snap(true),
    'events/ev1/poll/options/opt1/votes/u1': snap(null),
    'userEvents/u1/ev1':       snap('dabei'), // already has RSVP
  };

  const { handler } = load();
  const r = await handler(makeAuthReq({ eventId: 'ev1', optionId: 'opt1' }));
  expect(r.statusCode).toBe(200);

  expect(mockRootUpdate).toHaveBeenCalled();
  const paths = mockRootUpdate.mock.calls[0][0];
  expect(paths['events/ev1/poll/options/opt1/votes/u1']).toBe(true);
  // userEvents must NOT be in the update (already set)
  expect(paths['userEvents/u1/ev1']).toBeUndefined();
});

// ── PVC3: authenticated vote toggle off → userEvents not changed ───────────────

test('PVC3 authenticated vote removal does not touch userEvents', async () => {
  mockVerifyUserToken.mockResolvedValue({ decoded: { uid: 'u1' }, errorStatus: null, errorCode: null });
  mockOnceMap = {
    'events/ev1':              snap(EV),
    'invites/u1/ev1':          snap(true),
    'events/ev1/poll/options/opt1/votes/u1': snap(true), // has prior vote
  };

  const { handler } = load();
  const r = await handler(makeAuthReq({ eventId: 'ev1', optionId: 'opt1' }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).voted).toBe(false);

  // Vote toggle-off uses remove(), not multi-path update
  expect(mockRemove).toHaveBeenCalled();
  // rootUpdate must NOT have been called (no userEvents write)
  expect(mockRootUpdate).not.toHaveBeenCalled();
});

// ── PVC4: guest vote → no userEvents change ────────────────────────────────────

test('PVC4 guest vote does not write userEvents', async () => {
  mockOnceMap = {
    'events/ev1':              snap(EV),
    'inviteTokens/ev1':        snap('tok1'),
    'events/ev1/poll/options/opt1/votes/g_gid1': snap(null),
  };

  const { handler } = load();
  const r = await handler(makeGuestReq({
    eventId: 'ev1', optionId: 'opt1',
    inviteToken: 'tok1', guestId: 'gid1', guestName: 'Alice',
  }));
  expect(r.statusCode).toBe(200);
  expect(JSON.parse(r.body).voted).toBe(true);

  // Guest path uses voteRef.set(), no rootUpdate
  expect(mockSet).toHaveBeenCalled();
  // rootUpdate must NOT have been called (guests don't get userEvents)
  expect(mockRootUpdate).not.toHaveBeenCalled();
});
