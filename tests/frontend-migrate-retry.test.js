'use strict';
// Frontend regression tests for the guest migration retry logic in index.html.
// Tests _tryGuestMigration and _retryPendingMigrations in a vm sandbox.
//
// FMR0: functions extract without error
// FMR1: _tryGuestMigration sets UID-bound pending marker before fetch
// FMR2: _tryGuestMigration deletes credentials on {ok: true} response
// FMR3: _tryGuestMigration keeps credentials on network error (fetch throws)
// FMR4: _tryGuestMigration deletes credentials and shows toast on 409
// FMR5: _retryPendingMigrations skips event when stored UID != current user UID
// FMR6: _retryPendingMigrations calls _tryGuestMigration when UID matches
// FMR7: _retryPendingMigrations cleans up stale pending marker when event in userEvents

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf-8');

// Extract a top-level async function by its opening signature (must start at column 0).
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

// Build a fake localStorage with key-iteration support.
function makeLocalStorage(initialData = {}) {
  const data = { ...initialData };
  const lsKeys = () => Object.keys(data);
  return {
    getItem:    jest.fn((k) => Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
    setItem:    jest.fn((k, v) => { data[k] = String(v); }),
    removeItem: jest.fn((k) => { delete data[k]; }),
    get length() { return lsKeys().length; },
    key:        jest.fn((i) => lsKeys()[i] !== undefined ? lsKeys()[i] : null),
    _data:      data,
  };
}

// Build a vm sandbox context for the migration functions.
function makeContext(overrides = {}) {
  const tryMigMock = jest.fn().mockResolvedValue(undefined);
  const lsMock     = makeLocalStorage();

  const ctx = {
    _isGuestSession: false,
    _userData:       null,
    _currentUser:    null,
    render:          jest.fn(),
    _showToast:      jest.fn(),
    fetch:           jest.fn(),
    localStorage:    lsMock,
    // _retryPendingMigrations calls _tryGuestMigration — may be overridden per test
    _tryGuestMigration: tryMigMock,
    // Promise, etc. for async
    Promise,
    console,
    JSON,
    String,
    setTimeout:  global.setTimeout,
    clearTimeout: global.clearTimeout,
  };

  Object.assign(ctx, overrides);
  vm.createContext(ctx);
  return { ctx, lsMock, tryMigMock };
}

function runFn(code, ctx) {
  return vm.runInContext(`(${code})`, ctx);
}

// ── FMR0: extract without error ────────────────────────────────────────────────

test('FMR0a _tryGuestMigration extracts without error', () => {
  expect(() => extractFn(HTML, 'async function _tryGuestMigration(')).not.toThrow();
});

test('FMR0b _retryPendingMigrations extracts without error', () => {
  expect(() => extractFn(HTML, 'async function _retryPendingMigrations(')).not.toThrow();
});

// ── FMR1: pending marker set before fetch ─────────────────────────────────────

test('FMR1 _tryGuestMigration sets UID-bound pending marker before fetch', async () => {
  const { ctx, lsMock } = makeContext();
  // Set up guest credentials
  lsMock._data['vivo_guest_ev1']        = 'guestid1';
  lsMock._data['vivo_guest_secret_ev1'] = 'aabbccddaabbccddaabbccddaabbccdd';
  lsMock.getItem.mockImplementation((k) =>
    Object.prototype.hasOwnProperty.call(lsMock._data, k) ? lsMock._data[k] : null
  );

  let markerSetBeforeFetch = false;
  ctx.fetch = jest.fn().mockImplementation(() => {
    markerSetBeforeFetch = lsMock.setItem.mock.calls.some(
      ([k, v]) => k === 'vivo_migrate_pending_ev1' && v === 'uid_a'
    );
    return Promise.resolve({ status: 200, ok: true, json: async () => ({ ok: true }) });
  });

  const fnCode = extractFn(HTML, 'async function _tryGuestMigration(');
  const fn = runFn(fnCode, ctx);
  const user = { uid: 'uid_a', getIdToken: jest.fn().mockResolvedValue('tok') };
  await fn('ev1', user);

  expect(markerSetBeforeFetch).toBe(true);
});

// ── FMR2: credentials deleted on success ──────────────────────────────────────

test('FMR2 _tryGuestMigration deletes guest credentials after {ok: true} response', async () => {
  const { ctx, lsMock } = makeContext();
  lsMock._data['vivo_guest_ev1']        = 'guestid1';
  lsMock._data['vivo_guest_secret_ev1'] = 'aabbccddaabbccddaabbccddaabbccdd';
  lsMock.getItem.mockImplementation((k) =>
    Object.prototype.hasOwnProperty.call(lsMock._data, k) ? lsMock._data[k] : null
  );

  ctx.fetch = jest.fn()
    .mockResolvedValueOnce({ status: 200, ok: true, json: async () => ({ ok: true }) }) // guest-convert
    .mockResolvedValueOnce({ ok: false }); // user-data reload (doesn't matter)

  const fnCode = extractFn(HTML, 'async function _tryGuestMigration(');
  const fn = runFn(fnCode, ctx);
  const user = { uid: 'uid_a', getIdToken: jest.fn().mockResolvedValue('tok') };
  await fn('ev1', user);

  const removedKeys = lsMock.removeItem.mock.calls.map(([k]) => k);
  expect(removedKeys).toContain('vivo_guest_ev1');
  expect(removedKeys).toContain('vivo_guest_secret_ev1');
  expect(removedKeys).toContain('vivo_migrate_pending_ev1');
});

// ── FMR3: credentials kept on network error ───────────────────────────────────

test('FMR3 _tryGuestMigration keeps credentials when fetch throws (network error)', async () => {
  const { ctx, lsMock } = makeContext();
  lsMock._data['vivo_guest_ev1']        = 'guestid1';
  lsMock._data['vivo_guest_secret_ev1'] = 'aabbccddaabbccddaabbccddaabbccdd';
  lsMock.getItem.mockImplementation((k) =>
    Object.prototype.hasOwnProperty.call(lsMock._data, k) ? lsMock._data[k] : null
  );

  ctx.fetch = jest.fn().mockRejectedValue(new Error('Network error'));

  const fnCode = extractFn(HTML, 'async function _tryGuestMigration(');
  const fn = runFn(fnCode, ctx);
  const user = { uid: 'uid_a', getIdToken: jest.fn().mockResolvedValue('tok') };
  await fn('ev1', user);

  // Credentials must NOT have been removed
  const removedKeys = lsMock.removeItem.mock.calls.map(([k]) => k);
  expect(removedKeys).not.toContain('vivo_guest_ev1');
  expect(removedKeys).not.toContain('vivo_guest_secret_ev1');
});

// ── FMR4: credentials deleted + toast on 409 ─────────────────────────────────

test('FMR4 _tryGuestMigration deletes credentials and shows toast on 409', async () => {
  const { ctx, lsMock } = makeContext();
  lsMock._data['vivo_guest_ev1']        = 'guestid1';
  lsMock._data['vivo_guest_secret_ev1'] = 'aabbccddaabbccddaabbccddaabbccdd';
  lsMock.getItem.mockImplementation((k) =>
    Object.prototype.hasOwnProperty.call(lsMock._data, k) ? lsMock._data[k] : null
  );

  ctx.fetch = jest.fn().mockResolvedValue({ status: 409, ok: false });

  const fnCode = extractFn(HTML, 'async function _tryGuestMigration(');
  const fn = runFn(fnCode, ctx);
  const user = { uid: 'uid_a', getIdToken: jest.fn().mockResolvedValue('tok') };
  await fn('ev1', user);

  // Toast must have been shown
  expect(ctx._showToast).toHaveBeenCalled();
  // Credentials must have been removed
  const removedKeys = lsMock.removeItem.mock.calls.map(([k]) => k);
  expect(removedKeys).toContain('vivo_guest_ev1');
  expect(removedKeys).toContain('vivo_guest_secret_ev1');
  expect(removedKeys).toContain('vivo_migrate_pending_ev1');
});

// ── FMR5: shared-device — different UID skipped ───────────────────────────────

test('FMR5 _retryPendingMigrations skips event when stored UID differs from current user', async () => {
  // Stored marker belongs to user_A; current user is user_B
  const { ctx, lsMock, tryMigMock } = makeContext();
  lsMock._data['vivo_migrate_pending_ev1'] = 'uid_a'; // stored by user A
  lsMock.getItem.mockImplementation((k) =>
    Object.prototype.hasOwnProperty.call(lsMock._data, k) ? lsMock._data[k] : null
  );

  ctx._tryGuestMigration = tryMigMock;

  const fnCode = extractFn(HTML, 'async function _retryPendingMigrations(');
  const fn = runFn(fnCode, ctx);
  const userB = { uid: 'uid_b' }; // different user
  await fn(userB);

  // Migration must NOT have been attempted for user B
  expect(tryMigMock).not.toHaveBeenCalled();
  // Marker must remain (it belongs to user A)
  expect(lsMock.removeItem).not.toHaveBeenCalled();
});

// ── FMR6: matching UID triggers retry ─────────────────────────────────────────

test('FMR6 _retryPendingMigrations calls _tryGuestMigration when UID matches', async () => {
  const { ctx, lsMock, tryMigMock } = makeContext();
  lsMock._data['vivo_migrate_pending_ev1'] = 'uid_a';
  lsMock.getItem.mockImplementation((k) =>
    Object.prototype.hasOwnProperty.call(lsMock._data, k) ? lsMock._data[k] : null
  );

  ctx._tryGuestMigration = tryMigMock;

  const fnCode = extractFn(HTML, 'async function _retryPendingMigrations(');
  const fn = runFn(fnCode, ctx);
  const userA = { uid: 'uid_a' };
  await fn(userA);

  expect(tryMigMock).toHaveBeenCalledWith('ev1', userA);
});

// ── FMR7: stale marker cleaned up when event already in userEvents ─────────────

test('FMR7 _retryPendingMigrations removes stale pending marker when event already migrated', async () => {
  const { ctx, lsMock, tryMigMock } = makeContext();
  lsMock._data['vivo_migrate_pending_ev1'] = 'uid_a';
  lsMock.getItem.mockImplementation((k) =>
    Object.prototype.hasOwnProperty.call(lsMock._data, k) ? lsMock._data[k] : null
  );

  // Event already visible in userEvents (migration completed successfully)
  ctx._userData = { userEvents: { ev1: 'dabei' } };
  ctx._tryGuestMigration = tryMigMock;

  const fnCode = extractFn(HTML, 'async function _retryPendingMigrations(');
  const fn = runFn(fnCode, ctx);
  const userA = { uid: 'uid_a' };
  await fn(userA);

  // Migration must NOT be re-attempted (already done)
  expect(tryMigMock).not.toHaveBeenCalled();
  // Stale marker must be removed
  expect(lsMock.removeItem).toHaveBeenCalledWith('vivo_migrate_pending_ev1');
});
