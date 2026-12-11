'use strict';
// Regression tests for the rendering flash that occurred when _inviteGuestEventId
// was set too late (after async network calls) in _guestInlineRsvp and _guestFormActivate.
//
// Root cause: after signInWithCustomToken resolves, onAuthStateChanged fires its own
// render() before _inviteGuestEventId was set. _hideShell Branch 2 requires
// _isGuestSession && _inviteGuestEventId === S.eventId — if that is null the shell
// renders and _authEventPage falls through to the internal event view.
//
// Fix: _inviteGuestEventId is now set immediately after _isGuestSession = true,
// before any further await (getIdToken / fetch). These tests verify that invariant.
//
// FGF0: functions extract without error
// FGF1: _guestInlineRsvp sets _inviteGuestEventId before guest-profile fetch
// FGF2: _guestInlineRsvp does NOT set _inviteGuestEventId on sign-in failure
// FGF3: _guestFormActivate sets _inviteGuestEventId before guest-profile fetch
// FGF4: _guestFormActivate does NOT set _inviteGuestEventId on sign-in failure
// FGF5: _guestInlineRsvp skips sign-in block when _currentUser already set (_inviteGuestEventId stays null, set later)
// FGF6: _guestFormActivate skips sign-in block when _currentUser already set

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf-8');

// Extract a top-level async/sync function by its opening signature.
function extractFn(html, signature) {
  const needle = '\n' + signature;
  const idx = html.indexOf(needle);
  if (idx < 0) throw new Error(`Function not found in index.html: "${signature}"`);
  const start = idx + 1;
  let depth = 0, i = start, started = false;
  while (i < html.length) {
    const ch = html[i];
    if (ch === '{') { depth++; started = true; }
    else if (ch === '}') { if (--depth === 0 && started) return html.slice(start, i + 1); }
    i++;
  }
  throw new Error(`Unclosed function: "${signature}"`);
}

// Flush enough microtask ticks for a mockResolvedValue Promise to resolve and
// for the async-function continuation to run up to its next await.
async function flushMicrotasks(n = 4) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

function makeContext(overrides = {}) {
  const ctx = {
    _currentUser:           null,
    _isGuestSession:        false,
    _inviteGuestEventId:    null,
    _inviteChoice:          null,
    _fbAuth:                null,
    _pendingRsvp:           null,
    _inviteSubmittedRsvp:   null,
    _inviteSubmittedRsvpEventId: null,
    _pendingPollEventId:    null,
    _pendingPollVotes:      new Set(),
    _inviteSubmittedVotes:  new Set(),
    _inviteSubmittedEventId: null,
    getGuestId:             jest.fn().mockReturnValue('gid1'),
    getGuestSecret:         jest.fn().mockReturnValue('secret1'),
    _rsvpCheckGuestIdentity: jest.fn(),
    togglePollVote:         jest.fn(),
    render:                 jest.fn(),
    fetch:                  jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }),
    document: {
      getElementById: jest.fn((id) => {
        if (id === 'guest-inline-name')  return { value: 'Alice' };
        if (id === 'guest-inline-email') return { value: 'alice@example.com' };
        if (id === 'guest-inline-err')   return { textContent: '' };
        return null;
      }),
    },
    localStorage: {
      getItem:    jest.fn().mockReturnValue(null),
      setItem:    jest.fn(),
      removeItem: jest.fn(),
    },
    Promise,
    console,
    JSON,
    String,
    RegExp,
    ...overrides,
  };
  vm.createContext(ctx);
  return ctx;
}

function loadFunctions(ctx) {
  const rsvpSrc = extractFn(HTML, 'async function _guestInlineRsvp(eventId, fbStatus) {');
  const actSrc  = extractFn(HTML, 'async function _guestFormActivate(eventId) {');
  vm.runInContext(rsvpSrc, ctx);
  vm.runInContext(actSrc, ctx);
}

// --- FGF0 ---
test('FGF0: functions extract and run without error', () => {
  expect(() => loadFunctions(makeContext())).not.toThrow();
});

// --- FGF1 ---
test('FGF1: _guestInlineRsvp sets _inviteGuestEventId before guest-profile fetch', async () => {
  const ctx = makeContext();
  loadFunctions(ctx);

  // getIdToken returns a never-resolving Promise so we can inspect state before the fetch.
  const userMock = { uid: 'u1', getIdToken: jest.fn().mockReturnValue(new Promise(() => {})) };
  ctx._fbAuth = {
    signInWithCustomToken: jest.fn().mockImplementation(() => {
      ctx._currentUser = userMock;
      return Promise.resolve();
    }),
  };
  ctx._inviteChoice = { eventId: 'evt1', customToken: 'ct1', inviteToken: 'tok1' };

  const p = ctx._guestInlineRsvp('evt1', 'yes');
  await flushMicrotasks();

  // Must be set before getIdToken / fetch completes.
  expect(ctx._inviteGuestEventId).toBe('evt1');
  expect(ctx._isGuestSession).toBe(true);
  expect(ctx._inviteChoice).toBeNull();

  // Let the async function hang (getIdToken never resolves) — just ensure no unhandled rejection.
  p.catch(() => {});
});

// --- FGF2 ---
test('FGF2: _guestInlineRsvp does NOT set _inviteGuestEventId on sign-in failure', async () => {
  const ctx = makeContext();
  loadFunctions(ctx);

  ctx._fbAuth = {
    signInWithCustomToken: jest.fn().mockRejectedValue(new Error('auth/invalid-custom-token')),
  };
  ctx._inviteChoice = { eventId: 'evt1', customToken: 'bad-ct', inviteToken: 'tok1' };

  await ctx._guestInlineRsvp('evt1', 'yes');

  expect(ctx._inviteGuestEventId).toBeNull();
  expect(ctx._isGuestSession).toBe(false);
});

// --- FGF3 ---
test('FGF3: _guestFormActivate sets _inviteGuestEventId before guest-profile fetch', async () => {
  const ctx = makeContext();
  loadFunctions(ctx);

  const userMock = { uid: 'u1', getIdToken: jest.fn().mockReturnValue(new Promise(() => {})) };
  ctx._fbAuth = {
    signInWithCustomToken: jest.fn().mockImplementation(() => {
      ctx._currentUser = userMock;
      return Promise.resolve();
    }),
  };
  ctx._inviteChoice = { eventId: 'evt2', customToken: 'ct2', inviteToken: 'tok2' };

  const p = ctx._guestFormActivate('evt2');
  await flushMicrotasks();

  expect(ctx._inviteGuestEventId).toBe('evt2');
  expect(ctx._isGuestSession).toBe(true);
  expect(ctx._inviteChoice).toBeNull();

  p.catch(() => {});
});

// --- FGF4 ---
test('FGF4: _guestFormActivate does NOT set _inviteGuestEventId on sign-in failure', async () => {
  const ctx = makeContext();
  loadFunctions(ctx);

  ctx._fbAuth = {
    signInWithCustomToken: jest.fn().mockRejectedValue(new Error('auth/invalid-custom-token')),
  };
  ctx._inviteChoice = { eventId: 'evt2', customToken: 'bad-ct', inviteToken: 'tok2' };

  await ctx._guestFormActivate('evt2');

  expect(ctx._inviteGuestEventId).toBeNull();
  expect(ctx._isGuestSession).toBe(false);
});

// --- FGF5 ---
test('FGF5: _guestInlineRsvp skips sign-in block when _currentUser already set', async () => {
  const ctx = makeContext();
  loadFunctions(ctx);

  // Simulate already-signed-in guest (_currentUser set, no inviteChoice).
  const userMock = { uid: 'u1', getIdToken: jest.fn().mockResolvedValue('tok') };
  ctx._currentUser    = userMock;
  ctx._isGuestSession = true;
  ctx._inviteGuestEventId = 'evt3'; // already set by an earlier sign-in
  // No _inviteChoice (already authenticated), so the sign-in block is skipped.

  // fetch resolves normally.
  ctx.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) });

  await ctx._guestInlineRsvp('evt3', 'yes');

  // Should not change _inviteGuestEventId.
  expect(ctx._inviteGuestEventId).toBe('evt3');
  expect(ctx._rsvpCheckGuestIdentity).toHaveBeenCalledWith('evt3', 'yes');
});

// --- FGF6 ---
test('FGF6: _guestFormActivate skips sign-in block and completes normally when already authenticated', async () => {
  const ctx = makeContext();
  loadFunctions(ctx);

  const userMock = { uid: 'u1', getIdToken: jest.fn().mockResolvedValue('tok') };
  ctx._currentUser    = userMock;
  ctx._isGuestSession = true;
  ctx._inviteGuestEventId = 'evt4';

  ctx.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) });

  await ctx._guestFormActivate('evt4');

  expect(ctx._inviteGuestEventId).toBe('evt4');
  // render() is called at the end of a successful activation.
  expect(ctx.render).toHaveBeenCalled();
});
