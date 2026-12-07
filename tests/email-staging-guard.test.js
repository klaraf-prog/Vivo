'use strict';
// Regression tests for EMAIL_STAGING_ALLOWLIST guard in _email.js.
// EG0: guard inactive when env var is unset (production)
// EG1: guard inactive when env var is empty string (production — Netlify stores unset as "")
// EG2: guard blocks all when set to BLOCK_ALL
// EG3: guard permits listed address
// EG4: guard blocks unlisted address
// EG5: guard is case-insensitive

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
  process.env.BREVO_API_KEY = 'test-brevo-key';
});

afterEach(() => {
  delete process.env.EMAIL_STAGING_ALLOWLIST;
  delete process.env.BREVO_API_KEY;
});

// EG0: guard inactive when env var is unset (production)
test('EG0 unset EMAIL_STAGING_ALLOWLIST → email sent (production behaviour)', async () => {
  const { sendPollConfirmedEmail } = loadEmail();
  const result = await sendPollConfirmedEmail(SEND_OPTS);
  expect(result.stagingBlocked).toBeUndefined();
  expect(result.skipped).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG1: guard inactive when env var is empty string
// This is the regression case: Netlify stores an unset var as "" in some contexts,
// and the previous `!== undefined` check incorrectly activated the guard.
test('EG1 empty string EMAIL_STAGING_ALLOWLIST → email sent (not blocked)', async () => {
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

// EG6: same guard applies to sendEventCancelledEmail
test('EG6 sendEventCancelledEmail: empty string → email sent', async () => {
  process.env.EMAIL_STAGING_ALLOWLIST = '';
  const { sendEventCancelledEmail } = loadEmail();
  const result = await sendEventCancelledEmail({
    to: 'guest@example.com', name: 'Test', eventTitle: 'Test Event',
    date: '2026-12-20', idempotencyKey: 'ev1-cancel',
  });
  expect(result.stagingBlocked).toBeUndefined();
  expect(result.skipped).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG7: same guard applies to sendDateChangedEmail
test('EG7 sendDateChangedEmail: empty string → email sent', async () => {
  process.env.EMAIL_STAGING_ALLOWLIST = '';
  const { sendDateChangedEmail } = loadEmail();
  const result = await sendDateChangedEmail({
    to: 'guest@example.com', name: 'Test', eventTitle: 'Test Event',
    oldDate: '2026-12-20', newDate: '2026-12-27', eventUrl: 'https://example.com',
    idempotencyKey: 'ev1-datechange',
  });
  expect(result.stagingBlocked).toBeUndefined();
  expect(result.skipped).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// EG8: same guard applies to sendPollVoteConfirmedEmail
test('EG8 sendPollVoteConfirmedEmail: empty string → email sent', async () => {
  process.env.EMAIL_STAGING_ALLOWLIST = '';
  const { sendPollVoteConfirmedEmail } = loadEmail();
  const result = await sendPollVoteConfirmedEmail({
    to: 'guest@example.com', name: 'Test', eventTitle: 'Test Event',
    eventUrl: 'https://example.com', idempotencyKey: 'ev1-vote',
  });
  expect(result.stagingBlocked).toBeUndefined();
  expect(result.skipped).toBeUndefined();
  expect(mockFetch).toHaveBeenCalledTimes(1);
});
