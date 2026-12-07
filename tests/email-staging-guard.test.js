'use strict';
// Regression tests for the staging email guard in _email.js.
//
// Guard logic (after hotfix for CONTEXT bug):
//   _isStagingGuardActive() = process.env.APP_ENV !== 'production'
//   - APP_ENV=production  → guard OFF  → email sent freely
//   - APP_ENV=staging     → guard ON   → require EMAIL_STAGING_ALLOWLIST
//   - APP_ENV unset       → guard ON   → fail-closed (block all)
//
// IMPORTANT regression: Netlify's CONTEXT env var is build-time only and is
// undefined at Function runtime. The guard must NOT use CONTEXT.
//
// EG0:  APP_ENV=production, no allowlist → email sent
// EG1:  APP_ENV=production, empty allowlist → email sent (Netlify stores unset as "")
// EG2:  APP_ENV=staging,    BLOCK_ALL → all sends blocked
// EG3:  APP_ENV=staging,    address in allowlist → allowed
// EG4:  APP_ENV=staging,    address NOT in allowlist → blocked
// EG5:  APP_ENV=staging,    allowlist match is case-insensitive
// EG6:  APP_ENV unset,      no allowlist → fail-closed (blocked)
// EG7:  APP_ENV unset,      empty allowlist → fail-closed (blocked)
// EG8:  APP_ENV=production  → sendEventCancelledEmail allowed without allowlist
// EG9:  APP_ENV=staging,    address in allowlist → sendEventCancelledEmail allowed
// EG10: APP_ENV unset,      no allowlist → sendPollVoteConfirmedEmail blocked
// EG11: CONTEXT=production (Netlify build var), APP_ENV unset → still blocked
//       (regression guard: CONTEXT must have no effect on email guard)
// EG12: CONTEXT=production, APP_ENV=production → email sent
//       (confirms APP_ENV is the sole gate, CONTEXT is harmless when APP_ENV is set)

jest.mock('../netlify/functions/_calendar', () => ({
  googleCalendarLink: () => 'https://calendar.google.com/fake',
}));

// Intercept the actual fetch used inside _callBrevoApi
const mockFetch = jest.fn();
const _originalFetch = global.fetch;
beforeAll(() => { global.fetch = mockFetch; });
afterAll(() => { global.fetch = _originalFetch; });

const SEND_OPTS = {
  to:        'guest@example.com',
  name:      'Test Gast',
  eventTitle:'Test Event',
  date:      '2026-12-20',
  eventUrl:  'https://staging--somedayy.netlify.app/?e=ev1',
  idempotencyKey: 'ev1-k1',
};

function loadEmail() { return require('../netlify/functions/_email'); }

beforeEach(() => {
  jest.resetModules();
  mockFetch.mockReset();
  // Default: Brevo API succeeds
  mockFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ messageId: 'msg_123' }),
    text: async () => JSON.stringify({ messageId: 'msg_123' }),
  });
  delete process.env.EMAIL_STAGING_ALLOWLIST;
  delete process.env.APP_ENV;
  delete process.env.CONTEXT;
  process.env.BREVO_API_KEY = 'test-brevo-key';
});

afterEach(() => {
  delete process.env.EMAIL_STAGING_ALLOWLIST;
  delete process.env.APP_ENV;
  delete process.env.CONTEXT;
  delete process.env.BREVO_API_KEY;
});

// EG0: production context → guard off → email sent even without allowlist
test('EG0 APP_ENV=production, no allowlist → email sent', async () => {
  process.env.APP_ENV = 'production';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBeUndefined();
  expect(result.skipped).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG1: production context → guard off → email sent even with empty allowlist
// Regression: Netlify stores an unset env var as "" in some contexts.
test('EG1 APP_ENV=production, empty allowlist → email sent (not blocked)', async () => {
  process.env.APP_ENV = 'production';
  process.env.EMAIL_STAGING_ALLOWLIST = '';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBeUndefined();
  expect(result.skipped).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG2: BLOCK_ALL blocks every address
test('EG2 APP_ENV=staging, BLOCK_ALL → all sends blocked', async () => {
  process.env.APP_ENV = 'staging';
  process.env.EMAIL_STAGING_ALLOWLIST = 'BLOCK_ALL';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBe(true);
  expect(result.skipped).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

// EG3: address in allowlist is permitted
test('EG3 APP_ENV=staging, address in allowlist → email sent', async () => {
  process.env.APP_ENV = 'staging';
  process.env.EMAIL_STAGING_ALLOWLIST = 'tester@example.com,guest@example.com';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG4: address not in allowlist is blocked
test('EG4 APP_ENV=staging, address NOT in allowlist → blocked', async () => {
  process.env.APP_ENV = 'staging';
  process.env.EMAIL_STAGING_ALLOWLIST = 'other@example.com';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

// EG5: allowlist check is case-insensitive
test('EG5 APP_ENV=staging, allowlist match is case-insensitive', async () => {
  process.env.APP_ENV = 'staging';
  process.env.EMAIL_STAGING_ALLOWLIST = 'GUEST@EXAMPLE.COM';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG6: fail-closed — APP_ENV not set, no allowlist → blocked
test('EG6 APP_ENV unset, no allowlist → fail-closed (blocked)', async () => {
  // APP_ENV not set, EMAIL_STAGING_ALLOWLIST not set
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBe(true);
  expect(result.skipped).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

// EG7: fail-closed — APP_ENV not set, empty allowlist → blocked
test('EG7 APP_ENV unset, empty allowlist → fail-closed (blocked)', async () => {
  process.env.EMAIL_STAGING_ALLOWLIST = '';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBe(true);
  expect(result.skipped).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

// EG8: production context → sendEventCancelledEmail guard off
test('EG8 APP_ENV=production → sendEventCancelledEmail allowed without allowlist', async () => {
  process.env.APP_ENV = 'production';
  const { sendEventCancelledEmail } = loadEmail();
  const result = await sendEventCancelledEmail({
    to: 'guest@example.com', name: 'Test', eventTitle: 'Test Event',
    date: '2026-12-20', idempotencyKey: 'ev1-cancel',
  });
  expect(result.stagingBlocked).toBeUndefined();
  expect(result.skipped).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG9: staging + address in allowlist → sendEventCancelledEmail allowed
test('EG9 APP_ENV=staging, address in allowlist → sendEventCancelledEmail sent', async () => {
  process.env.APP_ENV = 'staging';
  process.env.EMAIL_STAGING_ALLOWLIST = 'guest@example.com';
  const { sendEventCancelledEmail } = loadEmail();
  const result = await sendEventCancelledEmail({
    to: 'guest@example.com', name: 'Test', eventTitle: 'Test Event',
    date: '2026-12-20', idempotencyKey: 'ev1-cancel',
  });
  expect(result.stagingBlocked).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG10: APP_ENV unset, no allowlist → sendPollVoteConfirmedEmail blocked (fail-closed)
test('EG10 APP_ENV unset, no allowlist → sendPollVoteConfirmedEmail blocked', async () => {
  const { sendPollVoteConfirmedEmail } = loadEmail();
  const result = await sendPollVoteConfirmedEmail({
    to: 'guest@example.com', name: 'Test', eventTitle: 'Test Event',
    eventUrl: 'https://example.com', idempotencyKey: 'ev1-vote',
  });
  expect(result.stagingBlocked).toBe(true);
  expect(result.skipped).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

// EG11: REGRESSION — CONTEXT=production (Netlify build var) but APP_ENV unset → still blocked
// This is the exact scenario that broke production: CONTEXT is NOT available at
// Function runtime (undefined), but we also verify here that even if someone sets
// CONTEXT=production manually, it has zero effect on the guard. Only APP_ENV gates.
test('EG11 CONTEXT=production but APP_ENV unset → still fail-closed (CONTEXT ignored)', async () => {
  process.env.CONTEXT = 'production'; // simulates someone mistakenly relying on CONTEXT
  // APP_ENV still unset
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBe(true);
  expect(result.skipped).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

// EG12: CONTEXT=production AND APP_ENV=production → email sent
// Confirms APP_ENV is the sole gate; harmless combination.
test('EG12 CONTEXT=production AND APP_ENV=production → email sent', async () => {
  process.env.CONTEXT = 'production';
  process.env.APP_ENV = 'production';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBeUndefined();
  expect(result.skipped).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});
