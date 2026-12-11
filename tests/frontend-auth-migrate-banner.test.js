'use strict';
// Regression tests for the migration banner in _authEventPage() (index.html).
//
// Covers the acceptance criteria from the owner's approval:
// FAMB1  Banner shown for registered user when _pendingMigrationConfirmEventId === eventId
// FAMB2  Banner NOT shown when _pendingMigrationConfirmEventId is null
// FAMB3  Banner NOT shown when pending ID is a different event
// FAMB4  Banner NOT shown for a guest session (_isGuestSession = true)
// FAMB5  Banner NOT shown for an anonymous user (_currentUser.isAnonymous = true)
// FAMB6  _confirmGuestMigration triggers _tryGuestMigration and clears the flag
// FAMB7  _declineGuestMigration clears the flag without calling _tryGuestMigration
// FAMB8  Decline does not remove guest credentials from localStorage
//
// Server-side acceptance criteria are covered by existing test suites:
//   • RSVP + poll transfer, guest entry removal, duplicate prevention: GM10 (guest-migrate.test.js)
//   • Event appears in calendar (userEvents write): GM10, GM14
//   • Different email OK — email not checked in guest-convert.js: implicit in all GM tests
//   • Invalid/foreign identity rejected: GM8, GM9
//   • Idempotency: GM6, GM7
//   • Failure preserves credentials: FMR3 (frontend-migrate-retry.test.js)

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf-8');

function extractBetween(html, startLine, nextLine) {
  const startIdx = html.indexOf('\n' + startLine);
  if (startIdx < 0) throw new Error(`Not found in index.html: "${startLine}"`);
  const endIdx = html.indexOf('\n' + nextLine, startIdx);
  if (endIdx < 0) throw new Error(`Next boundary not found: "${nextLine}"`);
  return html.slice(startIdx + 1, endIdx);
}

// Minimal fixed-date event (no poll, not cancelled)
const EV = {
  title: 'Sommerfest',
  creatorName: 'Alice',
  createdBy: 'host-uid',
  date: null,
  rsvps: {},
};

function makeContext(overrides = {}) {
  const base = {
    S: { eventId: 'evt1' },
    _userData: {
      events: { evt1: EV },
      userEvents: {},
      uid: 'user1',
      userSpaces: {},
      spaceEvents: {},
      spaces: {},
    },
    _guestEventData: null,
    _currentUser: { uid: 'user1', isAnonymous: false },
    _isGuestSession: false,
    _inviteGuestEventId: null,
    _inviteChoice: null,
    _pendingMigrationConfirmEventId: null,
    _autoPendingEventId: null,
    _pendingRsvp: null,
    _pendingPollEventId: null,
    _pendingPollVotes: new Set(),
    _rsvpInFlight: new Set(),
    _refreshedForEventId: null,
    _refreshUserData: jest.fn(),
    _rsvpToLabel: { dabei: 'Zugesagt', vielleicht: 'Vielleicht', nein: 'Abgesagt', invited: 'Eingeladen' },
    esc: s => String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    _t: jest.fn().mockReturnValue('(offener Termin)'),
    _inviteEventPage: jest.fn().mockReturnValue('<div>invite-page</div>'),
    eventPage: jest.fn().mockReturnValue('<div>event-page</div>'),
    buildPollSection: jest.fn().mockReturnValue(''),
    localStorage: { getItem: jest.fn().mockReturnValue(null) },
    window: { location: { origin: 'https://test.example.com' } },
    encodeURIComponent,
    setTimeout: jest.fn(),
    Object, String, Array, console,
  };
  const ctx = { ...base, ...overrides };
  vm.createContext(ctx);
  return ctx;
}

function buildAuthFn(ctx) {
  const fnSrc = extractBetween(
    HTML,
    'function _authEventPage() {',
    'function _shareEventWhatsApp(eventId) {'
  );
  vm.runInContext(fnSrc, ctx);
  return ctx._authEventPage;
}

// --- Banner rendering tests ---

describe('_authEventPage – migration banner visibility', () => {

  test('FAMB1: banner shown when pending migration matches event and user is real non-guest', () => {
    const ctx = makeContext({ _pendingMigrationConfirmEventId: 'evt1' });
    const html = buildAuthFn(ctx)();
    expect(html).toContain('Abstimmung verknüpfen?');
    expect(html).toContain('onclick="_confirmGuestMigration()"');
    expect(html).toContain('onclick="_declineGuestMigration()"');
    expect(html).toContain('Ja, verknüpfen');
    expect(html).toContain('Nein danke');
  });

  test('FAMB2: banner NOT shown when _pendingMigrationConfirmEventId is null', () => {
    const ctx = makeContext({ _pendingMigrationConfirmEventId: null });
    const html = buildAuthFn(ctx)();
    expect(html).not.toContain('Abstimmung verknüpfen?');
    expect(html).not.toContain('_confirmGuestMigration');
  });

  test('FAMB3: banner NOT shown when pending ID belongs to a different event', () => {
    const ctx = makeContext({ _pendingMigrationConfirmEventId: 'other-event-id' });
    const html = buildAuthFn(ctx)();
    expect(html).not.toContain('Abstimmung verknüpfen?');
  });

  test('FAMB4: banner NOT shown for a guest session (isGuest overrides isRealSession)', () => {
    const ctx = makeContext({
      _pendingMigrationConfirmEventId: 'evt1',
      _isGuestSession: true,
      _inviteGuestEventId: 'other-event', // prevent early delegate to _inviteEventPage
    });
    const html = buildAuthFn(ctx)();
    // isGuest=true → !isGuest=false → banner condition fails
    expect(html).not.toContain('Abstimmung verknüpfen?');
  });

  test('FAMB5: banner NOT shown for anonymous user (_currentUser.isAnonymous = true)', () => {
    const ctx = makeContext({
      _pendingMigrationConfirmEventId: 'evt1',
      _currentUser: { uid: 'anon1', isAnonymous: true },
    });
    const html = buildAuthFn(ctx)();
    // isRealSession = false (isAnonymous=true) → banner condition fails
    expect(html).not.toContain('Abstimmung verknüpfen?');
  });

  test('FAMB1b: banner appears before the RSVP buttons in the DOM order', () => {
    const ctx = makeContext({ _pendingMigrationConfirmEventId: 'evt1' });
    const html = buildAuthFn(ctx)();
    const bannerPos  = html.indexOf('Abstimmung verknüpfen?');
    // The RSVP participation section has "✓ Dabei" buttons
    const rsvpBtnPos = html.indexOf('✓ Dabei');
    expect(bannerPos).toBeGreaterThan(-1);
    expect(rsvpBtnPos).toBeGreaterThan(-1);
    expect(bannerPos).toBeLessThan(rsvpBtnPos);
  });

});

// --- Confirm / Decline behavior tests ---

describe('_confirmGuestMigration – confirm path', () => {

  function buildConfirmFn(ctx) {
    const fnSrc = extractBetween(
      HTML,
      'function _confirmGuestMigration() {',
      'function _declineGuestMigration() {'
    );
    vm.runInContext(fnSrc, ctx);
    return ctx._confirmGuestMigration;
  }

  test('FAMB6: clears _pendingMigrationConfirmEventId, calls _tryGuestMigration, calls render()', () => {
    const tryMig = jest.fn().mockResolvedValue(undefined);
    const render  = jest.fn();
    const ctx = {
      _pendingMigrationConfirmEventId: 'evt1',
      _currentUser: { uid: 'user1' },
      _isGuestSession: false,
      _tryGuestMigration: tryMig,
      render,
      Promise,
    };
    vm.createContext(ctx);
    buildConfirmFn(ctx)();
    expect(ctx._pendingMigrationConfirmEventId).toBeNull();
    expect(tryMig).toHaveBeenCalledWith('evt1', ctx._currentUser);
    expect(render).toHaveBeenCalled();
  });

  test('FAMB6b: does NOT call _tryGuestMigration when _currentUser is null', () => {
    const tryMig = jest.fn();
    const render  = jest.fn();
    const ctx = {
      _pendingMigrationConfirmEventId: 'evt1',
      _currentUser: null,
      _isGuestSession: false,
      _tryGuestMigration: tryMig,
      render,
      Promise,
    };
    vm.createContext(ctx);
    buildConfirmFn(ctx)();
    expect(tryMig).not.toHaveBeenCalled();
    expect(ctx._pendingMigrationConfirmEventId).toBeNull();
    expect(render).toHaveBeenCalled();
  });

  test('FAMB6c: does NOT call _tryGuestMigration when _isGuestSession is true', () => {
    const tryMig = jest.fn();
    const render  = jest.fn();
    const ctx = {
      _pendingMigrationConfirmEventId: 'evt1',
      _currentUser: { uid: 'user1' },
      _isGuestSession: true,
      _tryGuestMigration: tryMig,
      render,
      Promise,
    };
    vm.createContext(ctx);
    buildConfirmFn(ctx)();
    expect(tryMig).not.toHaveBeenCalled();
  });

});

describe('_declineGuestMigration – decline path', () => {

  function buildDeclineFn(ctx) {
    const fnSrc = extractBetween(
      HTML,
      'function _declineGuestMigration() {',
      'async function _tryGuestMigration(eventId, user) {'
    );
    vm.runInContext(fnSrc, ctx);
    return ctx._declineGuestMigration;
  }

  test('FAMB7: clears _pendingMigrationConfirmEventId and calls render()', () => {
    const tryMig = jest.fn();
    const render  = jest.fn();
    const ctx = {
      _pendingMigrationConfirmEventId: 'evt1',
      _tryGuestMigration: tryMig,
      render,
    };
    vm.createContext(ctx);
    buildDeclineFn(ctx)();
    expect(ctx._pendingMigrationConfirmEventId).toBeNull();
    expect(render).toHaveBeenCalled();
    expect(tryMig).not.toHaveBeenCalled();
  });

  test('FAMB8: decline does not remove guest credentials from localStorage', () => {
    const removed = [];
    const render  = jest.fn();
    const ctx = {
      _pendingMigrationConfirmEventId: 'evt1',
      render,
      localStorage: {
        getItem: jest.fn().mockReturnValue('stored-value'),
        removeItem: jest.fn((k) => removed.push(k)),
        setItem: jest.fn(),
      },
    };
    vm.createContext(ctx);
    buildDeclineFn(ctx)();
    // No localStorage.removeItem calls — guest credentials are preserved
    expect(removed).toHaveLength(0);
    expect(ctx.localStorage.removeItem).not.toHaveBeenCalled();
  });

});
