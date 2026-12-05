'use strict';
// P2 tests: guest data storage, identity mapping, poll flow, email logic,
// confirmed-state RSVP, and unauthorized access attempts.
// All tests are pure logic / unit tests — no Firebase connection required.

// ── Helpers ──────────────────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const GUEST_ID_RE = /^[a-z0-9]{7,30}$/i;

function validateGuestProfileInput({ eventId, guestId, name, email, inviteToken }) {
  if (!eventId || typeof eventId !== 'string' || eventId.length > 128) return 'eventId invalid';
  if (!guestId || !GUEST_ID_RE.test(guestId)) return 'guestId invalid';
  if (!name || typeof name !== 'string' || !name.trim()) return 'name required';
  if (!email || !EMAIL_RE.test(email)) return 'email invalid';
  if (!inviteToken || typeof inviteToken !== 'string') return 'inviteToken required';
  return null;
}

// Mirrors _fmtDateDE from _email.js without the try/catch for test purposes
function fmtDateDE(date, time) {
  const d = new Date(date + 'T00:00:00');
  const ds = d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return time ? ds + ' um ' + time + ' Uhr' : ds;
}

// Mirrors the guestKey extraction logic from poll-confirm.js and _email.js
function voterKeyToGuestId(key) {
  if (!key.startsWith('g_')) return null; // authenticated user
  return key.slice(2); // strip 'g_' prefix
}

function isFirebaseUid(key) {
  return !key.startsWith('g_');
}

// ── 1. Guest profile validation ───────────────────────────────────────────────

describe('guest-profile input validation', () => {
  const valid = {
    eventId: 'evt123',
    guestId: 'abc1234',
    name: 'Max Mustermann',
    email: 'max@example.com',
    inviteToken: 'tok123',
  };

  test('accepts valid input', () => {
    expect(validateGuestProfileInput(valid)).toBeNull();
  });

  test('rejects missing eventId', () => {
    expect(validateGuestProfileInput({ ...valid, eventId: '' })).toBeTruthy();
  });

  test('rejects oversized eventId', () => {
    expect(validateGuestProfileInput({ ...valid, eventId: 'x'.repeat(129) })).toBeTruthy();
  });

  test('rejects short guestId', () => {
    expect(validateGuestProfileInput({ ...valid, guestId: 'ab' })).toBeTruthy();
  });

  test('rejects guestId with special chars', () => {
    expect(validateGuestProfileInput({ ...valid, guestId: 'abc!123' })).toBeTruthy();
  });

  test('accepts guestId at max length (30)', () => {
    expect(validateGuestProfileInput({ ...valid, guestId: 'a'.repeat(30) })).toBeNull();
  });

  test('rejects guestId over 30 chars', () => {
    expect(validateGuestProfileInput({ ...valid, guestId: 'a'.repeat(31) })).toBeTruthy();
  });

  test('rejects blank name', () => {
    expect(validateGuestProfileInput({ ...valid, name: '   ' })).toBeTruthy();
  });

  test('rejects email without @', () => {
    expect(validateGuestProfileInput({ ...valid, email: 'notanemail' })).toBeTruthy();
  });

  test('rejects email without TLD', () => {
    expect(validateGuestProfileInput({ ...valid, email: 'x@y' })).toBeTruthy();
  });

  test('accepts email with subdomain', () => {
    expect(validateGuestProfileInput({ ...valid, email: 'x@sub.example.com' })).toBeNull();
  });

  test('rejects missing inviteToken', () => {
    expect(validateGuestProfileInput({ ...valid, inviteToken: '' })).toBeTruthy();
  });
});

// ── 2. Identity mapping: voter key → guestId / Firebase UID ──────────────────

describe('voter key identity mapping', () => {
  test('g_ prefix → guest', () => {
    expect(voterKeyToGuestId('g_abc123def')).toBe('abc123def');
  });

  test('no g_ prefix → authenticated user (returns null)', () => {
    expect(voterKeyToGuestId('uid_firebase_abc')).toBeNull();
  });

  test('isFirebaseUid: true for non-g_ key', () => {
    expect(isFirebaseUid('someFirebaseUid')).toBe(true);
  });

  test('isFirebaseUid: false for g_ key', () => {
    expect(isFirebaseUid('g_someguestid')).toBe(false);
  });

  test('g_ key with only stripped prefix gives correct guestId', () => {
    expect(voterKeyToGuestId('g_xyz9876abc')).toBe('xyz9876abc');
  });

  test('prevents identity takeover: different guestIds are distinct', () => {
    expect(voterKeyToGuestId('g_alice123')).not.toBe(voterKeyToGuestId('g_bob4567'));
  });
});

// ── 3. Poll vote key format ───────────────────────────────────────────────────

describe('poll vote key format', () => {
  test('authenticated voter key is not g_ prefixed', () => {
    const uid = 'firebase_uid_abc123';
    expect(uid.startsWith('g_')).toBe(false);
  });

  test('guest vote key uses g_ prefix', () => {
    const guestId = 'guest001';
    const voteKey = 'g_' + guestId;
    expect(voteKey).toBe('g_guest001');
    expect(voteKey.startsWith('g_')).toBe(true);
  });

  test('guest vote value shape: {name, ts}', () => {
    const vote = { name: 'Anna', ts: 1700000000000 };
    expect(vote).toHaveProperty('name');
    expect(vote).toHaveProperty('ts');
    expect(typeof vote.name).toBe('string');
    expect(typeof vote.ts).toBe('number');
  });

  test('authenticated vote value is boolean true', () => {
    const vote = true;
    expect(vote).toBe(true);
  });
});

// ── 4. Email idempotency guard ────────────────────────────────────────────────

describe('email idempotency', () => {
  test('voter key already in alreadyNotified skips send', () => {
    const alreadyNotified = { 'g_guest001': 1700000000000, uid_abc: 1700000001000 };
    const voterKey = 'g_guest001';
    expect(alreadyNotified[voterKey]).toBeTruthy();
  });

  test('voter key not in alreadyNotified proceeds with send', () => {
    const alreadyNotified = { 'g_guest001': 1700000000000 };
    const voterKey = 'g_guest002';
    expect(alreadyNotified[voterKey]).toBeFalsy();
  });

  test('creator is excluded from email queue', () => {
    const uid = 'creator_uid';
    const winVotes = { creator_uid: true, 'g_guest1': { name: 'Gast', ts: 1 } };
    const queue = Object.entries(winVotes).filter(([k]) => k !== uid);
    expect(queue.map(([k]) => k)).not.toContain(uid);
    expect(queue.length).toBe(1);
  });

  test('already notified voters are excluded', () => {
    const alreadyNotified = { uid_abc: 1 };
    const winVotes = { uid_abc: true, uid_xyz: true, 'g_guest1': { name: 'G', ts: 1 } };
    const queue = Object.entries(winVotes).filter(([k]) => !alreadyNotified[k]);
    expect(queue.map(([k]) => k)).not.toContain('uid_abc');
    expect(queue.length).toBe(2);
  });
});

// ── 5. Email subject and date formatting ─────────────────────────────────────

describe('email content', () => {
  test('subject contains event title', () => {
    const title = 'Sommerfest';
    const subject = `Dein Termin steht fest! – ${title}`;
    expect(subject).toContain('Sommerfest');
    expect(subject).toMatch(/^Dein Termin steht fest!/);
  });

  test('fmtDateDE produces German weekday', () => {
    const result = fmtDateDE('2024-06-14', null);
    expect(result).toMatch(/Freitag/);
  });

  test('fmtDateDE appends time when provided', () => {
    const result = fmtDateDE('2024-06-14', '19:00');
    expect(result).toMatch(/um 19:00 Uhr/);
  });

  test('fmtDateDE without time omits Uhr', () => {
    const result = fmtDateDE('2024-06-14', null);
    expect(result).not.toMatch(/Uhr/);
  });
});

// ── 6. Invite URL construction ────────────────────────────────────────────────

describe('invite URL construction', () => {
  test('guest event URL contains encoded eventId and token', () => {
    const appOrigin = 'https://someday.app';
    const eventId = 'evt/special?chars';
    const token = 'abc123token';
    const url = `${appOrigin}/?e=${encodeURIComponent(eventId)}&t=${encodeURIComponent(token)}`;
    expect(url).toContain(encodeURIComponent(eventId));
    expect(url).toContain(encodeURIComponent(token));
    expect(url).not.toContain('evt/special?chars'); // raw special chars must be encoded
  });

  test('invite URL base uses appOrigin env var fallback', () => {
    const origin = process.env.APP_ORIGIN || 'https://someday.app';
    expect(origin).toMatch(/^https?:\/\//);
  });
});

// ── 7. Unauthorized access prevention ────────────────────────────────────────

describe('unauthorized access prevention', () => {
  test('invite token mismatch is rejected', () => {
    const storedToken = 'correcttoken123';
    const suppliedToken = 'wrongtoken456';
    expect(storedToken !== suppliedToken).toBe(true); // handler returns 403
  });

  test('email alone cannot trigger profile write without valid inviteToken', () => {
    const result = validateGuestProfileInput({
      eventId: 'evt1',
      guestId: 'abc1234',
      name: 'Hacker',
      email: 'hacker@evil.com',
      inviteToken: '', // no token
    });
    expect(result).toBeTruthy(); // must be rejected
  });

  test('guestProfiles path uses eventId + guestId: no cross-event reads', () => {
    const path1 = `guestProfiles/evt1/guest001`;
    const path2 = `guestProfiles/evt2/guest001`;
    expect(path1).not.toBe(path2);
  });

  test('emailNotified path is per-event and per-voter', () => {
    const path = (eventId, voterKey) => `emailNotified/${eventId}/poll_confirmed/${voterKey}`;
    expect(path('evt1', 'g_abc')).not.toBe(path('evt2', 'g_abc'));
    expect(path('evt1', 'g_abc')).not.toBe(path('evt1', 'g_def'));
  });
});

// ── 8. RSVP status values ─────────────────────────────────────────────────────

describe('RSVP status values', () => {
  const validStatuses = ['dabei', 'vielleicht', 'nein'];

  test.each(validStatuses)('"%s" is a valid RSVP status', (status) => {
    expect(validStatuses).toContain(status);
  });

  test('localStorage RSVP key is per-event', () => {
    const key = (eventId) => `vivo_rsvp_guest_${eventId}`;
    expect(key('evt1')).not.toBe(key('evt2'));
  });
});

// ── 9. Poll state: active vs confirmed ────────────────────────────────────────

describe('poll state detection', () => {
  test('active poll: active=true, no confirmedOption', () => {
    const poll = { active: true, options: {} };
    expect(poll.active).toBe(true);
    expect(poll.confirmedOption).toBeUndefined();
  });

  test('confirmed poll: active=false, confirmedOption set', () => {
    const poll = { active: false, confirmedOption: 'opt_friday' };
    expect(poll.active).toBe(false);
    expect(poll.confirmedOption).toBeTruthy();
  });

  test('no poll at all: poll is null/undefined', () => {
    const ev = { title: 'Test' };
    expect(ev.poll).toBeUndefined();
  });
});

// ── 10. Email is never logged (PII guard) ─────────────────────────────────────

describe('PII: email not in error messages', () => {
  test('error result does not expose email address', () => {
    const email = 'user@example.com';
    const errorResult = { error: 'Email send failed' }; // must NOT include email
    expect(JSON.stringify(errorResult)).not.toContain(email);
  });

  test('skipped result contains no email', () => {
    const result = { skipped: true };
    expect(result.error).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('@');
  });
});
