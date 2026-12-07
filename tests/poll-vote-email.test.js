'use strict';
// Regression tests for poll-vote.js email idempotency fix.
// PV0: idempotency flag is NOT set when email send fails
// PV1: idempotency flag IS set when email send succeeds
// PV2: when flag already exists, email is not sent again

// Module-level mocks — shared by reference across all tests (no resetModules needed).
const mockInitAdmin     = jest.fn();
const mockSendVoteEmail = jest.fn();

jest.mock('../netlify/functions/_studio-shared', () => ({
  initAdmin:        mockInitAdmin,
  verifyUserToken:  jest.fn(),
  json: (status, body) => ({ statusCode: status, body: JSON.stringify(body) }),
}));

jest.mock('../netlify/functions/_email', () => ({
  sendPollVoteConfirmedEmail: mockSendVoteEmail,
}));

jest.mock('../netlify/functions/_calendar', () => ({
  googleCalendarLink: () => 'https://calendar.google.com/fake',
}));

const { handler } = require('../netlify/functions/poll-vote');

function makeDb({ notifiedExists = false } = {}) {
  const notifiedRef = {
    once: jest.fn().mockResolvedValue({ exists: () => notifiedExists }),
    set:  jest.fn().mockResolvedValue(undefined),
  };
  const voteRef = {
    once: jest.fn().mockResolvedValue({ exists: () => false }),
    set:  jest.fn().mockResolvedValue(undefined),
  };
  const db = {
    ref: jest.fn((path) => {
      if (path.includes('emailNotified'))      return notifiedRef;
      if (path.includes('inviteTokens'))       return { once: jest.fn().mockResolvedValue({ exists: () => true, val: () => 'tok123' }) };
      if (path.includes('poll/options/opt1/votes')) return voteRef;
      if (path.startsWith('events/ev1'))       return {
        once: jest.fn().mockResolvedValue({
          exists: () => true,
          val: () => ({
            createdBy: 'hostUid',
            title: 'Test Event',
            poll: { active: true, options: { opt1: { label: 'Option 1' } } },
          }),
        }),
      };
      return { once: jest.fn().mockResolvedValue({ exists: () => false, val: () => null }) };
    }),
  };
  return { db, notifiedRef, voteRef };
}

const BASE_EVENT = {
  httpMethod: 'POST',
  headers:    {},
  body: JSON.stringify({
    eventId: 'ev1', optionId: 'opt1',
    inviteToken: 'tok123', guestId: 'g_abc123',
    guestName: 'Test Gast', guestEmail: 'guest@example.com',
  }),
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.APP_ORIGIN    = 'https://staging--somedayy.netlify.app';
  process.env.APP_ENV       = 'production'; // bypass staging guard (correct var)
  process.env.BREVO_API_KEY = 'test-key';
});

afterEach(() => {
  delete process.env.APP_ORIGIN;
  delete process.env.APP_ENV;
  delete process.env.BREVO_API_KEY;
});

// PV0: email send fails → idempotency flag must NOT be set
test('PV0 email send fails → flag not set', async () => {
  const { db, notifiedRef } = makeDb({ notifiedExists: false });
  mockInitAdmin.mockReturnValue({ database: () => db });
  mockSendVoteEmail.mockResolvedValue(null);

  const res = await handler(BASE_EVENT);
  expect(JSON.parse(res.body).voted).toBe(true);
  expect(notifiedRef.set).not.toHaveBeenCalled();
});

// PV1: email send succeeds → idempotency flag IS set
test('PV1 email send succeeds → flag set', async () => {
  const { db, notifiedRef } = makeDb({ notifiedExists: false });
  mockInitAdmin.mockReturnValue({ database: () => db });
  mockSendVoteEmail.mockResolvedValue({ ok: true, id: 'msg_1' });

  const res = await handler(BASE_EVENT);
  expect(JSON.parse(res.body).voted).toBe(true);
  expect(notifiedRef.set).toHaveBeenCalledTimes(1);
});

// PV2: flag already set → email not sent again
test('PV2 flag already set → email not resent', async () => {
  const { db, notifiedRef } = makeDb({ notifiedExists: true });
  mockInitAdmin.mockReturnValue({ database: () => db });

  const res = await handler(BASE_EVENT);
  expect(JSON.parse(res.body).voted).toBe(true);
  expect(mockSendVoteEmail).not.toHaveBeenCalled();
  expect(notifiedRef.set).not.toHaveBeenCalled();
});
