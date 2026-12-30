'use strict';
// Tests for netlify/functions/generate-ics-user.js
// All Firebase Admin SDK calls are mocked; ICS content is validated.

// ── Mock Firebase Admin via _studio-shared ────────────────────────────────────
let mockDb;

jest.mock('../netlify/functions/_studio-shared', () => ({
  initAdmin: jest.fn(() => ({ database: () => mockDb })),
  json: (status, body) => ({ statusCode: status, body: JSON.stringify(body) }),
}));

const handler = require('../netlify/functions/generate-ics-user').handler;

const VALID_TOKEN = 'b'.repeat(64);

function makeEvent(overrides = {}) {
  return {
    httpMethod: 'GET',
    headers: {},
    queryStringParameters: { token: VALID_TOKEN },
    body: null,
    ...overrides,
  };
}

function makeDb({ tokenData = { eventId: 'evt456', expiresAt: Date.now() + 30_000 }, eventData = null } = {}) {
  const removed = {};
  return {
    ref: jest.fn((dbPath) => ({
      once: jest.fn(() => {
        if (dbPath === `_icsTokens/${VALID_TOKEN}`) {
          if (removed[dbPath]) return Promise.resolve({ exists: () => false, val: () => null });
          return Promise.resolve({ exists: () => tokenData !== null, val: () => tokenData });
        }
        if (dbPath === 'events/evt456') {
          const ev = eventData !== null ? eventData
            : { title: 'Garden Party', date: '2025-08-10', time: '15:00', location: 'Garten', emoji: '🌻' };
          return Promise.resolve({ exists: () => ev !== null, val: () => ev });
        }
        return Promise.resolve({ exists: () => false, val: () => null });
      }),
      remove: jest.fn(() => { removed[dbPath] = true; return Promise.resolve(); }),
    })),
  };
}

beforeEach(() => {
  mockDb = makeDb();
});

// ── Method guard ──────────────────────────────────────────────────────────────
test('GIU-T1 — rejects non-GET methods', async () => {
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = await handler(makeEvent({ httpMethod: method }));
    expect(res.statusCode).toBe(405);
  }
});

// ── Token format validation ───────────────────────────────────────────────────
test('GIU-T2 — rejects missing token param', async () => {
  const res = await handler(makeEvent({ queryStringParameters: {} }));
  expect(res.statusCode).toBe(400);
});

test('GIU-T3 — rejects token that is not 64 hex chars', async () => {
  for (const bad of ['', 'abc', 'x'.repeat(64), 'z'.repeat(63), VALID_TOKEN.toUpperCase()]) {
    const res = await handler(makeEvent({ queryStringParameters: { token: bad } }));
    expect(res.statusCode).toBe(400);
  }
});

// ── Token lookup ──────────────────────────────────────────────────────────────
test('GIU-T4 — 404 for unknown token', async () => {
  mockDb = makeDb({ tokenData: null });
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(404);
});

test('GIU-T5 — 410 for expired token', async () => {
  mockDb = makeDb({ tokenData: { eventId: 'evt456', expiresAt: Date.now() - 1 } });
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(410);
});

test('GIU-T6 — token is deleted from RTDB even when expired', async () => {
  let removeCalled = false;
  const tokenRef = {
    once: jest.fn(() => Promise.resolve({
      exists: () => true,
      val: () => ({ eventId: 'evt456', expiresAt: Date.now() - 1 }),
    })),
    remove: jest.fn(() => { removeCalled = true; return Promise.resolve(); }),
  };
  mockDb = { ref: jest.fn((p) => p === `_icsTokens/${VALID_TOKEN}` ? tokenRef : { once: jest.fn(() => Promise.resolve({ exists: () => false, val: () => null })), remove: jest.fn() }) };
  await handler(makeEvent());
  expect(removeCalled).toBe(true);
});

// ── Successful ICS response ───────────────────────────────────────────────────
test('GIU-T7 — returns 200 with text/calendar Content-Type', async () => {
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(200);
  expect(res.headers['Content-Type']).toMatch(/text\/calendar/);
});

test('GIU-T8 — Content-Disposition is attachment with .ics filename', async () => {
  const res = await handler(makeEvent());
  expect(res.headers['Content-Disposition']).toMatch(/^attachment; filename=".*\.ics"$/);
});

test('GIU-T9 — Cache-Control prevents caching', async () => {
  const res = await handler(makeEvent());
  expect(res.headers['Cache-Control']).toMatch(/no-store/);
});

test('GIU-T10 — ICS body contains event SUMMARY', async () => {
  const res = await handler(makeEvent());
  expect(res.body).toContain('SUMMARY:🌻 Garden Party');
});

test('GIU-T11 — ICS body contains DTSTART with Europe/Berlin timezone', async () => {
  const res = await handler(makeEvent());
  expect(res.body).toContain('DTSTART;TZID=Europe/Berlin:20250810T150000');
});

test('GIU-T12 — ICS body contains correct UID format', async () => {
  const res = await handler(makeEvent());
  expect(res.body).toContain('UID:evt456-20250810@someday.app');
});

test('GIU-T13 — ICS body contains LOCATION when event has location', async () => {
  const res = await handler(makeEvent());
  expect(res.body).toContain('LOCATION:Garten');
});

test('GIU-T14 — 404 when event not found in RTDB', async () => {
  mockDb = makeDb({ eventData: null });
  const fakeDb = {
    ref: jest.fn((dbPath) => ({
      once: jest.fn(() => {
        if (dbPath === `_icsTokens/${VALID_TOKEN}`) {
          return Promise.resolve({ exists: () => true, val: () => ({ eventId: 'evt456', expiresAt: Date.now() + 30_000 }) });
        }
        return Promise.resolve({ exists: () => false, val: () => null });
      }),
      remove: jest.fn(() => Promise.resolve()),
    })),
  };
  mockDb = fakeDb;
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(404);
});

test('GIU-T15 — ICS uses CRLF line endings (RFC 5545)', async () => {
  const res = await handler(makeEvent());
  expect(res.body).toContain('\r\n');
  expect(res.body).not.toMatch(/(?<!\r)\n/);
});

// ── Multi-request within TTL (iOS behavior regression guard) ──────────────────
test('GIU-T16 — token is NOT deleted on successful request', async () => {
  // iOS makes two requests: one when window.location.href is set (shows the
  // "Kalenderdatei verfügbar" dialog) and one when the user taps "Weiter"
  // (the actual Calendar import). Tokens must NOT be deleted on first use.
  let removeCalled = false;
  const eventRef = {
    once: jest.fn(() => Promise.resolve({
      exists: () => true,
      val: () => ({ title: 'Garden Party', date: '2025-08-10', time: '15:00' }),
    })),
    remove: jest.fn(() => Promise.resolve()),
  };
  mockDb = {
    ref: jest.fn((p) => {
      if (p === `_icsTokens/${VALID_TOKEN}`) {
        return {
          once: jest.fn(() => Promise.resolve({
            exists: () => true,
            val: () => ({ eventId: 'evt456', expiresAt: Date.now() + 30_000 }),
          })),
          remove: jest.fn(() => { removeCalled = true; return Promise.resolve(); }),
        };
      }
      return eventRef;
    }),
  };
  const res = await handler(makeEvent());
  expect(res.statusCode).toBe(200);
  expect(removeCalled).toBe(false);
});

test('GIU-T17 — second request within TTL succeeds (iOS multi-request pattern)', async () => {
  // Both requests (navigation preview + calendar import) must return 200.
  const res1 = await handler(makeEvent());
  const res2 = await handler(makeEvent());
  expect(res1.statusCode).toBe(200);
  expect(res2.statusCode).toBe(200);
});
