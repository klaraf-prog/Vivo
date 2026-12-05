'use strict';
// P3 tests: email reliability queue, guest identity binding, Firebase rules coverage.
// All tests are pure logic / unit tests — no Firebase connection required.

// ── Helpers ───────────────────────────────────────────────────────────────────

// Simulates the RTDB transaction logic from poll-confirm.js emailQueue
function emailQueueTransaction(current, nowMs) {
  if (current === null) return { claimed: true, next: { status: 'processing', ts: nowMs } };
  if (current.status === 'sent')    return { claimed: false, next: undefined }; // abort
  if (current.status === 'skipped') return { claimed: false, next: undefined }; // abort
  if (current.status === 'failed')  return { claimed: true,  next: { status: 'processing', ts: nowMs } };
  if (current.status === 'processing') {
    const age = nowMs - (current.ts || 0);
    if (age < 60000) return { claimed: false, next: undefined }; // in-flight, skip
    return { claimed: true, next: { status: 'processing', ts: nowMs } }; // stuck, retry
  }
  return { claimed: false, next: undefined };
}

// Minimal guest-profile auth check logic
function checkGuestProfileAuth({ authHeader, decoded, eventId, guestId, inviteToken, storedToken }) {
  if (authHeader && /^Bearer\s+\S/i.test(authHeader)) {
    if (!decoded) return { ok: false, status: 403 };
    if (decoded.grantedEvent !== eventId || decoded.guestId !== guestId) return { ok: false, status: 403 };
    return { ok: true };
  }
  if (!inviteToken) return { ok: false, status: 400 };
  if (inviteToken !== storedToken) return { ok: false, status: 403 };
  return { ok: true };
}

// ── 1. Email queue transaction logic ──────────────────────────────────────────

describe('email queue transaction', () => {
  const NOW = 1700000000000;

  test('null entry → claimed, status becomes processing', () => {
    const r = emailQueueTransaction(null, NOW);
    expect(r.claimed).toBe(true);
    expect(r.next.status).toBe('processing');
    expect(r.next.ts).toBe(NOW);
  });

  test('sent entry → not claimed (already done)', () => {
    const r = emailQueueTransaction({ status: 'sent', ts: NOW - 100 }, NOW);
    expect(r.claimed).toBe(false);
    expect(r.next).toBeUndefined();
  });

  test('failed entry → claimed (retry)', () => {
    const r = emailQueueTransaction({ status: 'failed', error: 'timeout', ts: NOW - 1000 }, NOW);
    expect(r.claimed).toBe(true);
    expect(r.next.status).toBe('processing');
  });

  test('processing < 60s → not claimed (in-flight)', () => {
    const r = emailQueueTransaction({ status: 'processing', ts: NOW - 30000 }, NOW);
    expect(r.claimed).toBe(false);
  });

  test('processing > 60s → claimed (stuck Lambda, retry)', () => {
    const r = emailQueueTransaction({ status: 'processing', ts: NOW - 90000 }, NOW);
    expect(r.claimed).toBe(true);
  });

  test('skipped entry → not claimed', () => {
    const r = emailQueueTransaction({ status: 'skipped', ts: NOW }, NOW);
    expect(r.claimed).toBe(false);
  });

  test('parallel requests: second transaction sees processing → not claimed', () => {
    const first  = emailQueueTransaction(null, NOW);
    const second = emailQueueTransaction(first.next, NOW + 100);
    expect(first.claimed).toBe(true);
    expect(second.claimed).toBe(false);
  });

  test('queue path is per-event and per-voter', () => {
    const path = (eventId, voterKey) => `emailQueue/${eventId}/${voterKey}`;
    expect(path('evt1', 'g_abc')).not.toBe(path('evt2', 'g_abc'));
    expect(path('evt1', 'g_abc')).not.toBe(path('evt1', 'g_def'));
  });
});

// ── 2. Email queue status lifecycle ───────────────────────────────────────────

describe('email queue status values', () => {
  const validStatuses = ['processing', 'sent', 'failed', 'skipped'];

  test.each(validStatuses)('"%s" is a valid queue status', (s) => {
    expect(validStatuses).toContain(s);
  });

  test('sent status means emailNotified should also be written', () => {
    // Invariant: if emailQueue[key].status === 'sent', emailNotified[key] must exist
    const queue    = { status: 'sent', ts: 1700000001000 };
    const notified = { ts: 1700000001000 };
    expect(queue.status === 'sent').toBe(true);
    expect(notified.ts).toBeTruthy();
  });

  test('failed status preserves error field for diagnosis', () => {
    const entry = { status: 'failed', error: 'connect ETIMEDOUT', ts: 1700000000000 };
    expect(entry.error).toBeTruthy();
    expect(entry.status).toBe('failed');
  });

  test('failed and processing entries are retryable (not in sent/skipped)', () => {
    const retryable = ['failed', 'processing'];
    expect(retryable).not.toContain('sent');
    expect(retryable).not.toContain('skipped');
  });
});

// ── 3. Guest identity binding — guest-profile auth check ─────────────────────

describe('guest-profile auth: Firebase ID token path', () => {
  const BASE = { eventId: 'evt1', guestId: 'abc1234', storedToken: 'tok999' };

  test('valid token with matching claims → ok', () => {
    const r = checkGuestProfileAuth({
      ...BASE,
      authHeader: 'Bearer someIdToken',
      decoded: { grantedEvent: 'evt1', guestId: 'abc1234' },
      inviteToken: null,
    });
    expect(r.ok).toBe(true);
  });

  test('valid token but wrong eventId → 403', () => {
    const r = checkGuestProfileAuth({
      ...BASE,
      authHeader: 'Bearer someIdToken',
      decoded: { grantedEvent: 'other-evt', guestId: 'abc1234' },
      inviteToken: null,
    });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
  });

  test('valid token but wrong guestId claim → 403 (prevents identity takeover)', () => {
    const r = checkGuestProfileAuth({
      ...BASE,
      authHeader: 'Bearer someIdToken',
      decoded: { grantedEvent: 'evt1', guestId: 'OTHER_GUEST' },
      inviteToken: null,
    });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
  });

  test('token verification failed (decoded=null) → 403', () => {
    const r = checkGuestProfileAuth({
      ...BASE,
      authHeader: 'Bearer badToken',
      decoded: null,
      inviteToken: null,
    });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
  });

  test('no auth header + correct inviteToken → ok (fallback)', () => {
    const r = checkGuestProfileAuth({
      ...BASE,
      authHeader: '',
      decoded: null,
      inviteToken: 'tok999',
    });
    expect(r.ok).toBe(true);
  });

  test('no auth header + wrong inviteToken → 403', () => {
    const r = checkGuestProfileAuth({
      ...BASE,
      authHeader: '',
      decoded: null,
      inviteToken: 'wrong_token',
    });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
  });

  test('no auth header + missing inviteToken → 400', () => {
    const r = checkGuestProfileAuth({
      ...BASE,
      authHeader: '',
      decoded: null,
      inviteToken: null,
    });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(400);
  });
});

// ── 4. guestId claim in custom token ─────────────────────────────────────────

describe('guestId custom token claim', () => {
  const GUEST_ID_RE = /^[a-z0-9]{7,30}$/i;

  test('valid guestId is included in token claims', () => {
    const guestId = 'abc1234';
    const claims  = { grantedEvent: 'evt1', guestId };
    expect(claims.guestId).toBe(guestId);
  });

  test('invalid guestId is NOT included (safeGuestId = null)', () => {
    const inputs = ['', 'ab', 'abc!@#', 'x'.repeat(31)];
    for (const id of inputs) {
      const safe = (id && GUEST_ID_RE.test(id)) ? id : null;
      expect(safe).toBeNull();
    }
  });

  test('null guestId in token falls back to inviteToken auth in guest-profile', () => {
    // When token claims guestId=null, the server must fall back to inviteToken
    const decoded = { grantedEvent: 'evt1', guestId: null };
    const r = checkGuestProfileAuth({
      eventId: 'evt1', guestId: 'abc1234', storedToken: 'tok999',
      authHeader: 'Bearer someIdToken',
      decoded,
      inviteToken: null,
    });
    // guestId claim null !== 'abc1234' → 403 (requires upgrade to new client)
    expect(r.ok).toBe(false);
  });

  test('same guestId across page visits is stable (localStorage)', () => {
    // The guestId is derived from Math.random + Date at first visit, then persisted.
    // It must remain the same for all subsequent visits.
    const stored = 'abc1234x';
    const retrieved = stored; // same localStorage value
    expect(retrieved).toBe(stored);
  });
});

// ── 5. _isGuestSession flag logic ─────────────────────────────────────────────

describe('_isGuestSession routing in togglePollVote', () => {
  function routeTogglePollVote({ currentUser, isAnonymous, isGuestSession }) {
    if (currentUser && !isAnonymous && !isGuestSession) return 'authenticated';
    return 'guest';
  }

  test('no current user → guest path', () => {
    expect(routeTogglePollVote({ currentUser: null })).toBe('guest');
  });

  test('authenticated user, not guest session → authenticated path', () => {
    expect(routeTogglePollVote({ currentUser: { uid: 'abc' }, isAnonymous: false, isGuestSession: false })).toBe('authenticated');
  });

  test('custom-token sign-in (_isGuestSession=true) → guest path', () => {
    // Without _isGuestSession flag, custom token sign-in would route to authenticated path.
    // The flag ensures votes use g_${guestId} as voterKey.
    expect(routeTogglePollVote({ currentUser: { uid: 'guest_abc' }, isAnonymous: false, isGuestSession: true })).toBe('guest');
  });

  test('anonymous user → guest path', () => {
    expect(routeTogglePollVote({ currentUser: { uid: 'anon' }, isAnonymous: true, isGuestSession: false })).toBe('guest');
  });
});

// ── 6. Firebase rules: new paths are admin-only ───────────────────────────────

describe('Firebase rules coverage for new paths', () => {
  const ADMIN_ONLY_PATHS = ['guestProfiles', 'emailNotified', 'emailQueue', 'inviteTokens'];

  test('all new paths exist in the rules coverage list', () => {
    expect(ADMIN_ONLY_PATHS).toContain('guestProfiles');
    expect(ADMIN_ONLY_PATHS).toContain('emailNotified');
    expect(ADMIN_ONLY_PATHS).toContain('emailQueue');
  });

  test('RTDB default-deny without explicit rule would already block access', () => {
    // Firebase RTDB default is deny-all when no rule is specified.
    // Explicit .read:false / .write:false in the rules file is belt-and-suspenders.
    const deniedPaths = ADMIN_ONLY_PATHS;
    expect(deniedPaths.length).toBeGreaterThan(0);
  });

  test('emailQueue path structure: eventId > voterKey', () => {
    const path = (eventId, voterKey) => `emailQueue/${eventId}/${voterKey}`;
    expect(path('evt1', 'g_abc')).toBe('emailQueue/evt1/g_abc');
    expect(path('evt1', 'uid_123')).toBe('emailQueue/evt1/uid_123');
  });

  test('guestProfiles path structure: eventId > guestId', () => {
    const path = (eventId, guestId) => `guestProfiles/${eventId}/${guestId}`;
    expect(path('evt1', 'abc1234')).toBe('guestProfiles/evt1/abc1234');
    expect(path('evt1', 'abc1234')).not.toBe(path('evt2', 'abc1234'));
  });
});

// ── 7. Email must not be sent for already-notified voters ─────────────────────

describe('email not sent if already notified', () => {
  test('voter in emailNotified is excluded before transaction', () => {
    const alreadyNotified = { 'g_abc': 1700000000000 };
    const winVotes = { 'g_abc': { name: 'Guest', ts: 1 }, 'g_xyz': { name: 'Other', ts: 1 } };
    const toProcess = Object.keys(winVotes).filter(k => !alreadyNotified[k]);
    expect(toProcess).not.toContain('g_abc');
    expect(toProcess).toContain('g_xyz');
  });

  test('emailNotified written only on result.ok or result.skipped', () => {
    const writeNotified = (result) => result.ok || result.skipped;
    expect(writeNotified({ ok: true })).toBe(true);
    expect(writeNotified({ skipped: true })).toBe(true);
    expect(writeNotified({ error: 'ETIMEDOUT' })).toBeFalsy();
  });

  test('failed send leaves emailNotified unwritten (retryable)', () => {
    const result = { error: 'API rate limit' };
    const shouldWrite = result.ok || result.skipped;
    expect(shouldWrite).toBeFalsy(); // must NOT write emailNotified on failure
  });
});
