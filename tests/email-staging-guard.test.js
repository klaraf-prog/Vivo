'use strict';
// Regression tests for the staging email guard in _email.js.
// Guard logic: fail-closed outside production (CONTEXT !== 'production').
// EG0: production context → guard off → email sent even without allowlist
// EG1: production context → guard off → email sent even with empty allowlist
// EG2: non-production + BLOCK_ALL → all sends blocked
// EG3: non-production + address in allowlist → allowed
// EG4: non-production + address NOT in allowlist → blocked
// EG5: allowlist match is case-insensitive
// EG6: non-production + no CONTEXT + no allowlist → fail-closed (blocked)
// EG7: non-production + no CONTEXT + empty allowlist → fail-closed (blocked)
// EG8: production context → sendEventCancelledEmail allowed without allowlist
// EG9: non-production + allowlist has address → sendEventCancelledEmail allowed
// EG10: non-production + no allowlist → sendPollVoteConfirmedEmail blocked (fail-closed)

// _email.js calls the Brevo API directly; mock the internal REST call so no
// real network is needed, and also mock _calendar to avoid its optional deps.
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
  delete process.env.CONTEXT;
  process.env.BREVO_API_KEY = 'test-brevo-key';
});

afterEach(() => {
  delete process.env.EMAIL_STAGING_ALLOWLIST;
  delete process.env.CONTEXT;
  delete process.env.BREVO_API_KEY;
});

// EG0: production context → guard off → email sent even without allowlist
test('EG0 CONTEXT=production, no allowlist → email sent', async () => {
  process.env.CONTEXT = 'production';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBeUndefined();
  expect(result.skipped).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG1: production context → guard off → email sent even with empty allowlist
// Regression: Netlify stores an unset env var as "" in production contexts.
// The previous `!== undefined` check incorrectly blocked production emails in this case.
test('EG1 CONTEXT=production, empty allowlist → email sent (not blocked)', async () => {
  process.env.CONTEXT = 'production';
  process.env.EMAIL_STAGING_ALLOWLIST = '';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBeUndefined();
  expect(result.skipped).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG2: BLOCK_ALL blocks every address
test('EG2 BLOCK_ALL → all sends blocked', async () => {
  process.env.EMAIL_STAGING_ALLOWLIST = 'BLOCK_ALL';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBe(true);
  expect(result.skipped).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

// EG3: address in allowlist is permitted
test('EG3 address in allowlist → email sent', async () => {
  process.env.EMAIL_STAGING_ALLOWLIST = 'tester@example.com,guest@example.com';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG4: address not in allowlist is blocked
test('EG4 address NOT in allowlist → blocked', async () => {
  process.env.EMAIL_STAGING_ALLOWLIST = 'other@example.com';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

// EG5: allowlist check is case-insensitive
test('EG5 allowlist match is case-insensitive', async () => {
  process.env.EMAIL_STAGING_ALLOWLIST = 'GUEST@EXAMPLE.COM';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG6: fail-closed — non-production context, no allowlist set → blocked
test('EG6 non-production, no allowlist → fail-closed (blocked)', async () => {
  // CONTEXT not set → non-production, EMAIL_STAGING_ALLOWLIST not set
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBe(true);
  expect(result.skipped).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

// EG7: fail-closed — non-production context, empty allowlist → blocked
test('EG7 non-production, empty allowlist → fail-closed (blocked)', async () => {
  process.env.EMAIL_STAGING_ALLOWLIST = '';
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBe(true);
  expect(result.skipped).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});

// EG8: production context → sendEventCancelledEmail guard off
test('EG8 CONTEXT=production → sendEventCancelledEmail allowed without allowlist', async () => {
  process.env.CONTEXT = 'production';
  const { sendEventCancelledEmail } = loadEmail();
  const result = await sendEventCancelledEmail({
    to: 'guest@example.com', name: 'Test', eventTitle: 'Test Event',
    date: '2026-12-20', idempotencyKey: 'ev1-cancel',
  });
  expect(result.stagingBlocked).toBeUndefined();
  expect(result.skipped).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG9: non-production + address in allowlist → sendEventCancelledEmail allowed
test('EG9 non-production, address in allowlist → sendEventCancelledEmail sent', async () => {
  process.env.EMAIL_STAGING_ALLOWLIST = 'guest@example.com';
  const { sendEventCancelledEmail } = loadEmail();
  const result = await sendEventCancelledEmail({
    to: 'guest@example.com', name: 'Test', eventTitle: 'Test Event',
    date: '2026-12-20', idempotencyKey: 'ev1-cancel',
  });
  expect(result.stagingBlocked).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG10: non-production + no allowlist → sendPollVoteConfirmedEmail blocked (fail-closed)
test('EG10 non-production, no allowlist → sendPollVoteConfirmedEmail blocked', async () => {
  const { sendPollVoteConfirmedEmail } = loadEmail();
  const result = await sendPollVoteConfirmedEmail({
    to: 'guest@example.com', name: 'Test', eventTitle: 'Test Event',
    eventUrl: 'https://example.com', idempotencyKey: 'ev1-vote',
  });
  expect(result.stagingBlocked).toBe(true);
  expect(result.skipped).toBe(true);
  expect(mockFetch).not.toHaveBeenCalled();
});
