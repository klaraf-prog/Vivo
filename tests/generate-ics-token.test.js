'use strict';
// Tests for netlify/functions/generate-ics-token.js
// All Firebase Admin SDK calls and crypto are mocked.

// ── Mock crypto ───────────────────────────────────────────────────────────────
let mockTokenHex = 'a'.repeat(64);
jest.mock('crypto', () => ({
  randomBytes: jest.fn(() => ({ toString: () => mockTokenHex })),
}));

// ── Mock Firebase Admin via _studio-shared ────────────────────────────────────
let mockDb;
let mockAuth;

jest.mock('../netlify/functions/_studio-shared', () => ({
  initAdmin: jest.fn(() => ({
    auth: () => mockAuth,
    database: () => mockDb,
  })),
  json: (status, body) => ({ statusCode: status, body: JSON.stringify(body) }),
}));

const handler = require('../netlify/functions/generate-ics-token').handler;

function makeEvent(overrides = {}) {
  return {
    httpMethod: 'POST',
    headers: { authorization: 'Bearer valid-token' },
    body: JSON.stringify({ eventId: 'evt123' }),
    queryStringParameters: {},
    ...overrides,
  };
}

function makeDb({ event = null, userEvent = null, setVal = null } = {}) {
  const dbData = {};
  if (event !== null) dbData[`events/evt123`] = event;
  if (userEvent !== null) dbData[`userEvents/uid-user/evt123`] = userEvent;

  // Fluent query chain mock for _icsTokens cleanup (orderByChild…endAt…limitToFirst…once).
  // Returns empty snapshot — no expired tokens in test baseline.
  const emptySnap = { exists: () => false, forEach: () => {} };
  const queryRef = {
    orderByChild: jest.fn(() => queryRef),
    endAt:        jest.fn(() => queryRef),
    limitToFirst: jest.fn(() => queryRef),
    once:         jest.fn(() => Promise.resolve(emptySnap)),
    remove:       jest.fn(() => Promise.resolve()),
  };

  return {
    ref: jest.fn((path) => {
      if (path === '_icsTokens') return queryRef;
      return {
        once: jest.fn(() => {
          const val = dbData[path] !== undefined ? dbData[path] : null;
          return Promise.resolve({ exists: () => val !== null, val: () => val });
        }),
        set: setVal || jest.fn(() => Promise.resolve()),
      };
    }),
  };
}

beforeEach(() => {
  mockTokenHex = 'a'.repeat(64);
  mockAuth = {
    verifyIdToken: jest.fn(() => Promise.resolve({ uid: 'uid-user' })),
  };
  mockDb = makeDb({
    event: { title: 'Party', date: '2025-06-15', createdBy: 'uid-user' },
  });
});

// ── Method guard ──────────────────────────────────────────────────────────────
test('GIT-T1 — rejects non-POST methods', async () => {
  for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) {
    const res = await handler(makeEvent({ httpMethod: method }));
    expect(res.statusCode).toBe(405);
  }
});

// ── Authorization ─────────────────────────────────────────────────────────────
test('GIT-T2 — rejects missing Authorization header', async () => {
  const res = await handler(makeEvent({ headers: {} }));
  expect(res.statusCode).toBe(401);
});

test('GIT-T3 — rejects non-Bearer Authorization header', async () => {
  const res = await handler(makeEvent({ headers: { authorization: 'Basic abc' } }));
  expect(res.statusCode).toBe(401);
});

test('GIT-T4 — rejects invalid Firebase ID token', async () => {
  mockAuth.verifyIdToken = jest.fn(() => Promise.reject(new Error('invalid')));
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(401);
});

// ── Input validation ──────────────────────────────────────────────────────────
test('GIT-T5 — rejects missing eventId', async () => {
  const res = await handler(makeEvent({ body: JSON.stringify({}) }));
  expect(res.statusCode).toBe(400);
});

test('GIT-T6 — rejects eventId longer than 128 chars', async () => {
  const res = await handler(makeEvent({ body: JSON.stringify({ eventId: 'x'.repeat(129) }) }));
  expect(res.statusCode).toBe(400);
});

test('GIT-T7 — rejects malformed JSON body', async () => {
  const res = await handler(makeEvent({ body: 'not-json' }));
  expect(res.statusCode).toBe(400);
});

// ── Event validation ──────────────────────────────────────────────────────────
test('GIT-T8 — 404 for non-existent event', async () => {
  mockDb = makeDb({ event: null });
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(404);
});

test('GIT-T9 — 403 for cancelled event', async () => {
  mockDb = makeDb({ event: { date: '2025-06-15', createdBy: 'uid-user', cancelled: true } });
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(403);
  expect(JSON.parse(res.body).error).toMatch(/cancelled/i);
});

test('GIT-T10 — 403 for event with active poll', async () => {
  mockDb = makeDb({ event: { createdBy: 'uid-user', poll: { active: true } } });
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(403);
  expect(JSON.parse(res.body).error).toMatch(/poll/i);
});

test('GIT-T11 — 400 for event with no confirmed date', async () => {
  mockDb = makeDb({ event: { createdBy: 'uid-user', title: 'No date' } });
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(400);
  expect(JSON.parse(res.body).error).toMatch(/date/i);
});

// ── Access control ────────────────────────────────────────────────────────────
test('GIT-T12 — 403 for user who is neither creator nor RSVPed', async () => {
  mockDb = makeDb({ event: { title: 'X', date: '2025-06-15', createdBy: 'uid-other' } });
  // userEvents/uid-user/evt123 does not exist → makeDb default returns null
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(403);
});

test('GIT-T13 — 200 for event creator', async () => {
  mockDb = makeDb({ event: { title: 'X', date: '2025-06-15', createdBy: 'uid-user' } });
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(200);
  expect(JSON.parse(res.body).token).toBe('a'.repeat(64));
});

test('GIT-T14 — 200 for user with userEvents entry (RSVPed participant)', async () => {
  mockDb = makeDb({
    event: { title: 'X', date: '2025-06-15', createdBy: 'uid-other' },
    userEvent: 'dabei',
  });
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(200);
  expect(JSON.parse(res.body).token).toBeTruthy();
});

// ── Token properties ──────────────────────────────────────────────────────────
test('GIT-T15 — token is 64 hex chars', async () => {
  const res = await handler(makeEvent());
  const { token } = JSON.parse(res.body);
  expect(token).toMatch(/^[0-9a-f]{64}$/);
});

test('GIT-T16 — token stored in RTDB with correct eventId and 60s expiry', async () => {
  let storedVal = null;
  mockDb = {
    ref: jest.fn((dbPath) => ({
      once: jest.fn(() => {
        if (dbPath === 'events/evt123') {
          return Promise.resolve({ exists: () => true, val: () => ({ title: 'X', date: '2025-06-15', createdBy: 'uid-user' }) });
        }
        return Promise.resolve({ exists: () => false, val: () => null });
      }),
      set: jest.fn((val) => { storedVal = { path: dbPath, val }; return Promise.resolve(); }),
    })),
  };
  const before = Date.now();
  await handler(makeEvent());
  const after = Date.now();
  expect(storedVal.path).toBe(`_icsTokens/${'a'.repeat(64)}`);
  expect(storedVal.val.eventId).toBe('evt123');
  expect(storedVal.val.expiresAt).toBeGreaterThanOrEqual(before + 59_000);
  expect(storedVal.val.expiresAt).toBeLessThanOrEqual(after + 61_000);
});

test('GIT-T17 — finalized poll event (poll.active=false, date set) succeeds', async () => {
  mockDb = makeDb({
    event: {
      title: 'Poll done', date: '2025-07-01', createdBy: 'uid-user',
      poll: { active: false, confirmedOption: 'opt1' },
    },
  });
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(200);
});
