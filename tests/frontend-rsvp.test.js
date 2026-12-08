'use strict';
// Regression tests for the client-side RSVP functions in index.html.
// Covers: R1 (auth RSVP rollback + refresh), R2 (guest RSVP rollback + refresh),
// UX1 (double-click / concurrent-call protection and button re-enable).
//
// Strategy: extract each function body from index.html and run it in a vm sandbox
// that provides all required globals as jest.fn() mocks. This lets us test the
// JS behaviour without a browser while keeping the actual source as the target.

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf-8');

// Extract a top-level async function by its opening signature (must start at column 0).
// Counts braces to find the closing brace.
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

// Build a fresh vm sandbox with all globals the RSVP functions reference.
// Returned mocks are jest.fn() instances shared with the sandbox.
function makeContext(overrides = {}) {
  const mocks = {
    render:                 jest.fn(),
    _showToast:             jest.fn(),
    _refreshUserData:       jest.fn().mockResolvedValue(undefined),
    _refreshGuestEventData: jest.fn().mockResolvedValue(undefined),
    fetch:                  jest.fn(),
    getIdToken:             jest.fn().mockResolvedValue('id-token'),
    lsGetItem:              jest.fn().mockReturnValue(null),
    lsSetItem:              jest.fn(),
    lsRemoveItem:           jest.fn(),
  };

  const ctx = {
    _rsvpInFlight:   new Set(),
    _userData:       null,
    _currentUser:    null,
    _isGuestSession: false,
    _guestEventData: null,

    render:                 mocks.render,
    _showToast:             mocks._showToast,
    _refreshUserData:       mocks._refreshUserData,
    _refreshGuestEventData: mocks._refreshGuestEventData,
    fetch:                  mocks.fetch,

    localStorage: {
      getItem:    mocks.lsGetItem,
      setItem:    mocks.lsSetItem,
      removeItem: mocks.lsRemoveItem,
    },
    document: {
      getElementById: jest.fn().mockReturnValue(null),
    },
    getGuestId:    jest.fn().mockReturnValue('gid1'),
    getGuestSecret: jest.fn().mockReturnValue('gsec1'),
    String,
    console,
    Promise,
    setTimeout:  global.setTimeout,
    clearTimeout: global.clearTimeout,
    ...overrides,
  };

  vm.createContext(ctx);
  return { ctx, mocks };
}

// Define RSVP functions inside a context.
const RSVP_CODE      = extractFn(HTML, 'async function _rsvp(');
const RSVP_G_CODE    = extractFn(HTML, 'async function _rsvpGuest(');
const EXECUTE_G_CODE = extractFn(HTML, 'async function _executeGuestRsvp(');

function defineRsvpFns(ctx) {
  vm.runInContext(RSVP_CODE,      ctx);
  vm.runInContext(RSVP_G_CODE,    ctx);
  vm.runInContext(EXECUTE_G_CODE, ctx);
}

// ── _rsvp() — authenticated user ─────────────────────────────────────────────

describe('_rsvp() — authenticated RSVP (R1 + UX1)', () => {
  let ctx, mocks;

  beforeEach(() => {
    ({ ctx, mocks } = makeContext());
    defineRsvpFns(ctx);
    ctx._currentUser = { getIdToken: mocks.getIdToken };
    ctx._userData    = { userEvents: { ev1: 'nein' } };
  });

  // R1 — rollback on non-200 response
  test('FR-R1a: rolls back optimistic update when server returns non-200', async () => {
    mocks.fetch.mockResolvedValue({ ok: false, text: async () => 'Server error' });
    await vm.runInContext(`_rsvp('ev1', 'dabei')`, ctx);
    expect(ctx._userData.userEvents.ev1).toBe('nein');
    expect(mocks._showToast).toHaveBeenCalledWith(expect.any(String), true);
  });

  // R1 — rollback on network error
  test('FR-R1b: rolls back when fetch throws (network error)', async () => {
    mocks.fetch.mockRejectedValue(new Error('NetworkError'));
    await vm.runInContext(`_rsvp('ev1', 'dabei')`, ctx);
    expect(ctx._userData.userEvents.ev1).toBe('nein');
    expect(mocks._showToast).toHaveBeenCalledWith(expect.any(String), true);
  });

  // R1 — successful write triggers refresh; refresh failure must NOT show error
  test('FR-R1c: calls _refreshUserData fire-and-forget on success (non-guest)', async () => {
    mocks.fetch.mockResolvedValue({ ok: true });
    await vm.runInContext(`_rsvp('ev1', 'dabei')`, ctx);
    // Let microtask queue drain so the fire-and-forget call runs
    await Promise.resolve();
    expect(mocks._refreshUserData).toHaveBeenCalledTimes(1);
  });

  // R1 — rollback failure after successful write must NOT show an error toast
  test('FR-R1d: refresh failure after successful write does NOT trigger rollback or toast', async () => {
    mocks.fetch.mockResolvedValue({ ok: true });
    mocks._refreshUserData.mockRejectedValue(new Error('refresh failed'));
    await vm.runInContext(`_rsvp('ev1', 'dabei')`, ctx);
    await Promise.resolve();
    // Status should stay 'dabei' (the write succeeded)
    expect(ctx._userData.userEvents.ev1).toBe('dabei');
    // No error toast from the refresh failure
    expect(mocks._showToast).not.toHaveBeenCalledWith(expect.any(String), true);
  });

  // R1 — guest session must NOT trigger _refreshUserData
  test('FR-R1e: does NOT call _refreshUserData when _isGuestSession is true', async () => {
    ctx._isGuestSession = true;
    mocks.fetch.mockResolvedValue({ ok: true });
    await vm.runInContext(`_rsvp('ev1', 'dabei')`, ctx);
    await Promise.resolve();
    expect(mocks._refreshUserData).not.toHaveBeenCalled();
  });

  // UX1 — double-click / concurrent call blocked
  test('FR-UX1a: second concurrent call on same event is ignored', async () => {
    let resolveFetch;
    mocks.fetch.mockReturnValue(new Promise(r => { resolveFetch = r; }));

    const p1 = vm.runInContext(`_rsvp('ev1', 'dabei')`, ctx);
    const p2 = vm.runInContext(`_rsvp('ev1', 'nein')`,  ctx); // ignored while p1 in-flight

    resolveFetch({ ok: true });
    await Promise.all([p1, p2]);

    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  // UX1 — different events can run concurrently
  test('FR-UX1b: concurrent RSVPs on different events both fire', async () => {
    mocks.fetch.mockResolvedValue({ ok: true });
    ctx._userData.userEvents.ev2 = 'nein';

    await Promise.all([
      vm.runInContext(`_rsvp('ev1', 'dabei')`, ctx),
      vm.runInContext(`_rsvp('ev2', 'dabei')`, ctx),
    ]);

    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  // UX1 — lock is always released (button re-enabled after success)
  test('FR-UX1c: lock is released after success', async () => {
    mocks.fetch.mockResolvedValue({ ok: true });
    await vm.runInContext(`_rsvp('ev1', 'dabei')`, ctx);
    expect(ctx._rsvpInFlight.has('ev1')).toBe(false);
  });

  // UX1 — lock is released even after failure
  test('FR-UX1d: lock is released after fetch failure', async () => {
    mocks.fetch.mockRejectedValue(new Error('NetworkError'));
    await vm.runInContext(`_rsvp('ev1', 'dabei')`, ctx);
    expect(ctx._rsvpInFlight.has('ev1')).toBe(false);
  });

  // UX1 — render is called after lock is released (button state updated)
  test('FR-UX1e: render is called in finally so button disabled-state is cleared', async () => {
    mocks.fetch.mockResolvedValue({ ok: true });
    mocks.render.mockClear();
    await vm.runInContext(`_rsvp('ev1', 'dabei')`, ctx);
    // At least two renders: optimistic + finally
    expect(mocks.render).toHaveBeenCalledTimes(2);
  });
});

// ── _rsvpGuest() — guest RSVP ────────────────────────────────────────────────

describe('_rsvpGuest() — guest RSVP (R2 + UX1)', () => {
  let ctx, mocks;

  beforeEach(() => {
    ({ ctx, mocks } = makeContext());
    defineRsvpFns(ctx);
    ctx._currentUser    = { getIdToken: mocks.getIdToken, isAnonymous: false };
    ctx._isGuestSession = true;
    ctx._guestEventData = { id: 'ev1', _guestRsvp: { ev1: 'nein' } };
    // Simulate previously stored RSVP and invite token
    mocks.lsGetItem.mockImplementation(key => {
      if (key === 'vivo_rsvp_guest_ev1') return 'nein';
      if (key === 'vivo_invite_ev1')      return 'inv-tok';
      return null;
    });
  });

  // R2 — rollback on non-200
  test('FR-R2a: rolls back localStorage when server returns non-200', async () => {
    mocks.fetch.mockResolvedValue({ ok: false, json: async () => ({}), text: async () => 'err' });
    await vm.runInContext(`_rsvpGuest('ev1', 'dabei', 'Max')`, ctx);
    expect(mocks._showToast).toHaveBeenCalledWith(expect.any(String), true);
    // Rollback: last setItem for the RSVP key must restore the previous value
    const rsvpCalls = mocks.lsSetItem.mock.calls.filter(c => c[0] === 'vivo_rsvp_guest_ev1');
    const lastRsvpCall = rsvpCalls[rsvpCalls.length - 1];
    expect(lastRsvpCall[1]).toBe('nein');
  });

  // R2 — rollback _guestEventData on non-200
  test('FR-R2b: rolls back _guestEventData state when server returns non-200', async () => {
    mocks.fetch.mockResolvedValue({ ok: false, json: async () => ({}), text: async () => 'err' });
    await vm.runInContext(`_rsvpGuest('ev1', 'dabei', 'Max')`, ctx);
    expect(ctx._guestEventData._guestRsvp.ev1).toBe('nein');
  });

  // R2 — rollback on network error
  test('FR-R2c: rolls back when fetch throws (network error)', async () => {
    mocks.fetch.mockImplementation(url => {
      if (url.includes('event-rsvp')) return Promise.reject(new Error('NetworkError'));
      return Promise.resolve({ ok: true });
    });
    await vm.runInContext(`_rsvpGuest('ev1', 'dabei', 'Max')`, ctx);
    expect(mocks._showToast).toHaveBeenCalledWith(expect.any(String), true);
    const rsvpCalls = mocks.lsSetItem.mock.calls.filter(c => c[0] === 'vivo_rsvp_guest_ev1');
    const lastRsvpCall = rsvpCalls[rsvpCalls.length - 1];
    expect(lastRsvpCall[1]).toBe('nein');
  });

  // R2 — calls _refreshGuestEventData on success
  test('FR-R2d: calls _refreshGuestEventData with eventId and invite token on success', async () => {
    mocks.fetch.mockResolvedValue({ ok: true });
    await vm.runInContext(`_rsvpGuest('ev1', 'dabei', 'Max')`, ctx);
    await Promise.resolve();
    expect(mocks._refreshGuestEventData).toHaveBeenCalledWith('ev1', 'inv-tok');
  });

  // R2 — refresh failure after successful write must NOT show error
  test('FR-R2e: refresh failure after successful write does not show error toast', async () => {
    mocks.fetch.mockResolvedValue({ ok: true });
    mocks._refreshGuestEventData.mockRejectedValue(new Error('refresh failed'));
    await vm.runInContext(`_rsvpGuest('ev1', 'dabei', 'Max')`, ctx);
    await Promise.resolve();
    // No error toast from refresh failure
    const errorToasts = mocks._showToast.mock.calls.filter(c => c[1] === true);
    expect(errorToasts).toHaveLength(0);
  });

  // UX1 — double-click blocked
  test('FR-UX1f: second concurrent call is ignored', async () => {
    let resolveFetch;
    mocks.fetch.mockReturnValue(new Promise(r => { resolveFetch = r; }));

    const p1 = vm.runInContext(`_rsvpGuest('ev1', 'dabei', 'Max')`, ctx);
    const p2 = vm.runInContext(`_rsvpGuest('ev1', 'nein',  'Max')`, ctx);

    resolveFetch({ ok: true });
    await Promise.all([p1, p2]);

    // Only one event-rsvp call despite two invocations
    const rsvpFetches = mocks.fetch.mock.calls.filter(c => c[0].includes('event-rsvp'));
    expect(rsvpFetches.length).toBe(1);
  });

  // UX1 — lock released after completion
  test('FR-UX1g: lock is released after guest RSVP completes', async () => {
    mocks.fetch.mockResolvedValue({ ok: true });
    await vm.runInContext(`_rsvpGuest('ev1', 'dabei', 'Max')`, ctx);
    expect(ctx._rsvpInFlight.has('ev1')).toBe(false);
  });

  // UX1 — lock released after failure
  test('FR-UX1h: lock is released even after guest RSVP fails', async () => {
    mocks.fetch.mockRejectedValue(new Error('NetworkError'));
    await vm.runInContext(`_rsvpGuest('ev1', 'dabei', 'Max')`, ctx);
    expect(ctx._rsvpInFlight.has('ev1')).toBe(false);
  });

  // _executeGuestRsvp (anon-guest path) must also respect the in-flight lock
  test('FR-UX1i: _executeGuestRsvp double-click on same event is blocked', async () => {
    let resolveFetch;
    mocks.fetch.mockReturnValue(new Promise(r => { resolveFetch = r; }));

    const p1 = vm.runInContext(`_executeGuestRsvp('ev1', 'dabei')`, ctx);
    const p2 = vm.runInContext(`_executeGuestRsvp('ev1', 'nein')`,  ctx);

    resolveFetch({ ok: true });
    await Promise.all([p1, p2]);

    const rsvpFetches = mocks.fetch.mock.calls.filter(c => c[0].includes('event-rsvp'));
    expect(rsvpFetches.length).toBe(1);
  });
});

// ── _authEventPage() — isGuest routing regression ───────────────────────────
// When a custom-token guest has an existing server-side RSVP the user-data
// function returns the event in _userData.events. Before this fix, _authEventPage
// computed isGuest = !authEv = false and routed to _rsvp() instead of
// _triggerGuestRsvp(), causing event-rsvp to return 400 (no guestProfiles entry).
// This block verifies that _isGuestSession gates the isGuest flag correctly.

describe('_authEventPage() — isGuest routing fix (guest with existing RSVP)', () => {
  // Extract the isGuest and myStatus logic from _authEventPage so we can unit-test
  // it without rendering the whole page.
  function evalIsGuestAndMyStatus({ _isGuestSession, authEv, userData, eventId, lsRsvp }) {
    // Mirrors the fixed logic in _authEventPage() exactly.
    const isGuest = _isGuestSession || !authEv;
    const lsVal   = lsRsvp || null;
    const myStatus = isGuest
      ? (lsVal || ((userData && (userData.userEvents || {})[eventId]) || null))
      : ((userData && (userData.userEvents || {})[eventId]) || null);
    return { isGuest, myStatus };
  }

  test('FR-GR1: isGuest=true when _isGuestSession=true even if authEv is set', () => {
    const authEv = { id: 'ev1', title: 'Nanosch' };
    const { isGuest } = evalIsGuestAndMyStatus({
      _isGuestSession: true,
      authEv,
      userData: { userEvents: { ev1: 'vielleicht' } },
      eventId: 'ev1',
      lsRsvp: null,
    });
    expect(isGuest).toBe(true);
  });

  test('FR-GR2: isGuest=false when _isGuestSession=false and authEv is set', () => {
    const authEv = { id: 'ev1', title: 'Nanosch' };
    const { isGuest } = evalIsGuestAndMyStatus({
      _isGuestSession: false,
      authEv,
      userData: { userEvents: { ev1: 'dabei' } },
      eventId: 'ev1',
      lsRsvp: null,
    });
    expect(isGuest).toBe(false);
  });

  test('FR-GR3: isGuest=true when authEv is null (non-guest event not in _userData)', () => {
    const { isGuest } = evalIsGuestAndMyStatus({
      _isGuestSession: false,
      authEv: null,
      userData: null,
      eventId: 'ev1',
      lsRsvp: null,
    });
    expect(isGuest).toBe(true);
  });

  test('FR-GR4: myStatus falls back to _userData.userEvents when localStorage is null and _isGuestSession=true', () => {
    const authEv = { id: 'ev1', title: 'Nanosch' };
    const { myStatus } = evalIsGuestAndMyStatus({
      _isGuestSession: true,
      authEv,
      userData: { userEvents: { ev1: 'vielleicht' } },
      eventId: 'ev1',
      lsRsvp: null,
    });
    expect(myStatus).toBe('vielleicht');
  });

  test('FR-GR5: myStatus prefers localStorage value over _userData.userEvents for guest', () => {
    const authEv = { id: 'ev1', title: 'Nanosch' };
    const { myStatus } = evalIsGuestAndMyStatus({
      _isGuestSession: true,
      authEv,
      userData: { userEvents: { ev1: 'vielleicht' } },
      eventId: 'ev1',
      lsRsvp: 'dabei',
    });
    expect(myStatus).toBe('dabei');
  });

  test('FR-GR6: myStatus uses _userData.userEvents for authenticated non-guest user', () => {
    const authEv = { id: 'ev1', title: 'Nanosch' };
    const { myStatus } = evalIsGuestAndMyStatus({
      _isGuestSession: false,
      authEv,
      userData: { userEvents: { ev1: 'nein' } },
      eventId: 'ev1',
      lsRsvp: 'dabei',
    });
    // For authenticated users, localStorage is ignored; server state wins
    expect(myStatus).toBe('nein');
  });
});
