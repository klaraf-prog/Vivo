'use strict';
// Regression tests for calendar integration on fixed-date events.
//
// FDC-A1..A11: _authEventPage — fixed-date calendar buttons (render)
// FDC-I1..I9:  _inviteEventPage — fixed-date calendar buttons (render)
// FDC-D1..D9:  _downloadICSForEvent — ICS content + desktop dispatch
// FDC-U1..U6:  _calICSUser — authenticated server-endpoint path
// FDC-S1..S6:  _calICSGuest — guest server-endpoint path
// FDC-G1..G2:  _clientGoogleCalUrl — description with event URL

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

// ── Shared event fixtures ─────────────────────────────────────────────────────

const FIXED_EVENT = {
  title: 'Geburtstag',
  emoji: '🎂',
  date: '2027-03-15',
  time: '18:00',
  location: 'Musterstraße 1, Berlin',
  details: 'Komm vorbei!',
  createdBy: 'uid-creator',
  creatorName: 'Max',
  inviteToken: 'tok-secret',
  rsvps: {},
};

const FIXED_EVENT_NO_TIME = { ...FIXED_EVENT, time: null };
const CANCELLED_EVENT     = { ...FIXED_EVENT, cancelled: true };
const OPEN_POLL_EVENT     = {
  ...FIXED_EVENT,
  date: null, time: null,
  poll: { active: true, options: { o1: { date: '2027-04-01', votes: {} } } },
};

// ── _authEventPage helper ─────────────────────────────────────────────────────

function makeAuthCtx(ev, uid, overrides = {}) {
  const id = 'evt-001';
  const ctx = {
    S: { eventId: id },
    _userData: {
      events: { [id]: ev },
      userEvents: {},
      profile: { displayName: 'Viewer' },
      spaceEvents: {},
      spaces: {},
    },
    _guestEventData: null,
    _currentUser: { uid: uid || 'uid-viewer', isAnonymous: false, email: 'v@e.de' },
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
    _rsvpToLabel: { dabei: 'Zugesagt', vielleicht: 'Vielleicht', nein: 'Abgesagt' },
    esc: s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'),
    _t: jest.fn().mockReturnValue('(offener Termin)'),
    _inviteEventPage: jest.fn().mockReturnValue('<div>invite-page</div>'),
    eventPage: jest.fn().mockReturnValue('<div>event-page</div>'),
    buildPollSection: jest.fn().mockReturnValue(''),
    _clientGoogleCalUrl: jest.fn().mockImplementation((title, date) =>
      `https://calendar.google.com/test?date=${date}`),
    localStorage: { getItem: jest.fn().mockReturnValue(null) },
    window: { location: { origin: 'https://app.someday.social' } },
    encodeURIComponent,
    JSON,
    setTimeout: jest.fn(),
    Object, String, Array, console,
    ...overrides,
  };
  vm.createContext(ctx);
  const fnSrc = extractBetween(HTML,
    'function _authEventPage() {',
    'function _shareEventWhatsApp(eventId) {');
  vm.runInContext(fnSrc, ctx);
  return ctx;
}

// ── _inviteEventPage helper ───────────────────────────────────────────────────

function makeInviteCtx(overrides = {}) {
  const ctx = {
    _currentUser: null,
    _isGuestSession: false,
    _pendingMigrationConfirmEventId: null,
    _pendingPollEventId: null,
    _pendingPollVotes: new Set(),
    _pendingRsvp: null,
    _rsvpInFlight: new Set(),
    _clientGoogleCalUrl: jest.fn().mockImplementation((title, date) =>
      `https://calendar.google.com/test?date=${date}`),
    _fmtPollDate: jest.fn().mockImplementation((d, t) => d + (t ? ' ' + t : '')),
    _formatTileDate: jest.fn().mockReturnValue({ day: 'Mo', date: '15.03.' }),
    _convState: jest.fn().mockReturnValue(''),
    _guestConversionCard: jest.fn().mockReturnValue(''),
    getGuestId: jest.fn().mockReturnValue('gid1'),
    esc: s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'),
    localStorage: { getItem: jest.fn().mockReturnValue(null) },
    window: { location: { origin: 'https://app.someday.social' } },
    encodeURIComponent,
    JSON,
    Object, String, Array, console,
    ...overrides,
  };
  vm.createContext(ctx);
  const fnSrc = extractBetween(HTML,
    'function _inviteEventPage(ev, id, { showGuestForm = false, isConfirmedGuest = false } = {}) {',
    'function _authEventPage() {');
  vm.runInContext(fnSrc, ctx);
  return ctx;
}

// ── _authEventPage tests ──────────────────────────────────────────────────────

describe('_authEventPage — fixed-date calendar buttons', () => {

  test('FDC-A1: shows Apple Kalender and Google Kalender for fixed-date event (viewer)', () => {
    const ctx  = makeAuthCtx(FIXED_EVENT, 'uid-viewer');
    const html = ctx._authEventPage();
    expect(html).toContain('Apple Kalender');
    expect(html).toContain('Google Kalender');
    expect(html).toContain('calendar.google.com');
  });

  test('FDC-A2: shows calendar buttons for event creator', () => {
    const ctx  = makeAuthCtx(FIXED_EVENT, 'uid-creator');
    const html = ctx._authEventPage();
    expect(html).toContain('Apple Kalender');
    expect(html).toContain('Google Kalender');
  });

  test('FDC-A3: calendar buttons use _calICSFixed with single-quoted eventId (HTML-safe)', () => {
    const ctx  = makeAuthCtx(FIXED_EVENT, 'uid-viewer');
    const html = ctx._authEventPage();
    // Must use single quotes inside the double-quoted onclick attribute,
    // matching the codebase standard (e.g. onclick="_rsvp('id','dabei')").
    // JSON.stringify produces double-quoted strings which break the HTML attribute.
    expect(html).toContain("_calICSFixed('evt-001')");
  });

  test('FDC-A4: _clientGoogleCalUrl called with correct date', () => {
    const ctx = makeAuthCtx(FIXED_EVENT, 'uid-viewer');
    ctx._authEventPage();
    expect(ctx._clientGoogleCalUrl).toHaveBeenCalledWith(
      expect.any(String), '2027-03-15', '18:00',
      expect.any(String), expect.any(String));
  });

  test('FDC-A5: _clientGoogleCalUrl description contains event link, NOT invite token', () => {
    const ctx = makeAuthCtx(FIXED_EVENT, 'uid-viewer');
    ctx._authEventPage();
    const [,,,, desc] = ctx._clientGoogleCalUrl.mock.calls[0];
    expect(desc).toContain('https://app.someday.social/?e=evt-001');
    expect(desc).not.toContain('tok-secret');
  });

  test('FDC-A6: no calendar buttons for cancelled event', () => {
    const ctx  = makeAuthCtx(CANCELLED_EVENT, 'uid-viewer');
    const html = ctx._authEventPage();
    expect(html).not.toContain('Apple Kalender');
    expect(html).not.toContain('_calICSFixed');
  });

  test('FDC-A7: no calendar buttons when event has no date', () => {
    const noDateEv = { ...FIXED_EVENT, date: null };
    const ctx      = makeAuthCtx(noDateEv, 'uid-viewer');
    const html     = ctx._authEventPage();
    expect(html).not.toContain('Apple Kalender');
    expect(html).not.toContain('_calICSFixed');
  });

  test('FDC-A8: no fixed-date calendar buttons when event has an open poll', () => {
    const id  = 'evt-001';
    const ctx = makeAuthCtx(OPEN_POLL_EVENT, 'uid-viewer', {
      _userData: {
        events: { [id]: OPEN_POLL_EVENT },
        userEvents: {}, profile: { displayName: 'Viewer' }, spaceEvents: {}, spaces: {},
      },
    });
    const html = ctx._authEventPage();
    expect(html).not.toContain('_calICSFixed');
  });

  test('FDC-A9: calendar buttons appear BEFORE shareSection (above sharing)', () => {
    const ctx  = makeAuthCtx(FIXED_EVENT, 'uid-creator');
    const html = ctx._authEventPage();
    const calIdx   = html.indexOf('Apple Kalender');
    const shareIdx = html.indexOf('Einladungslink');
    expect(calIdx).toBeGreaterThan(-1);
    expect(shareIdx).toBeGreaterThan(-1);
    expect(calIdx).toBeLessThan(shareIdx);
  });

  test('FDC-A10: works for all-day event (no time) — _clientGoogleCalUrl called with null time', () => {
    const ctx = makeAuthCtx(FIXED_EVENT_NO_TIME, 'uid-viewer');
    ctx._authEventPage();
    expect(ctx._clientGoogleCalUrl).toHaveBeenCalledWith(
      expect.any(String), '2027-03-15', null,
      expect.any(String), expect.any(String));
  });

  test('FDC-A11: event ID in onclick uses single-quoted format matching codebase standard', () => {
    // Firebase push keys are ASCII alphanumeric + '-'. Single-quoted format is safe
    // and consistent with all other event-ID onclick handlers in the codebase
    // (e.g. onclick="_rsvp('id','dabei')").
    // JSON.stringify produced double-quoted strings that broke the HTML attribute,
    // causing the onclick to never fire — this test guards against regression.
    const ctx = makeAuthCtx(FIXED_EVENT, 'uid-viewer');
    const html = ctx._authEventPage();
    expect(html).toContain("_calICSFixed('evt-001')");
    expect(html).not.toContain('JSON.stringify');
    expect(html).not.toContain('_calICSFixed("');
  });
});

// ── _inviteEventPage tests ────────────────────────────────────────────────────

describe('_inviteEventPage — fixed-date calendar buttons', () => {

  test('FDC-I1: shows Apple Kalender and Google Kalender for guest on fixed-date invite', () => {
    const ctx  = makeInviteCtx();
    const html = ctx._inviteEventPage(FIXED_EVENT, 'evt-001', {});
    expect(html).toContain('Apple Kalender');
    expect(html).toContain('Google Kalender');
  });

  test('FDC-I2: calendar buttons use _calICSFixedInvite with single-quoted eventId', () => {
    const ctx  = makeInviteCtx();
    const html = ctx._inviteEventPage(FIXED_EVENT, 'evt-001', {});
    expect(html).toContain("_calICSFixedInvite('evt-001')");
    expect(html).not.toContain('_calICSFixedInvite("');
  });

  test('FDC-I3: calendar buttons appear AFTER RSVP row (visual hierarchy)', () => {
    const ctx  = makeInviteCtx();
    const html = ctx._inviteEventPage(FIXED_EVENT, 'evt-001', {});
    const rsvpIdx = html.indexOf('invite-rsvp-row');
    const calIdx  = html.indexOf('Apple Kalender');
    expect(rsvpIdx).toBeGreaterThan(-1);
    expect(calIdx).toBeGreaterThan(-1);
    expect(calIdx).toBeGreaterThan(rsvpIdx);
  });

  test('FDC-I4: _clientGoogleCalUrl description does NOT contain invite token', () => {
    const ctx = makeInviteCtx();
    ctx._inviteEventPage(FIXED_EVENT, 'evt-001', {});
    const calls = ctx._clientGoogleCalUrl.mock.calls;
    const fixedCall = calls.find(c => c[1] === '2027-03-15');
    expect(fixedCall).toBeDefined();
    const desc = fixedCall[4] || '';
    expect(desc).not.toContain('tok-secret');
  });

  test('FDC-I5: _clientGoogleCalUrl called with correct date for invite page', () => {
    const ctx = makeInviteCtx();
    ctx._inviteEventPage(FIXED_EVENT, 'evt-001', {});
    const calls = ctx._clientGoogleCalUrl.mock.calls;
    const fixedCall = calls.find(c => c[1] === '2027-03-15');
    expect(fixedCall).toBeDefined();
  });

  test('FDC-I6: no calendar buttons when event has no date', () => {
    const noDateEv = { ...FIXED_EVENT, date: null };
    const ctx      = makeInviteCtx();
    const html     = ctx._inviteEventPage(noDateEv, 'evt-nd', {});
    expect(html).not.toContain('Apple Kalender');
    expect(html).not.toContain('_calICSFixedInvite');
  });

  test('FDC-I7: no calendar interaction for cancelled event (shows banner only)', () => {
    const ctx  = makeInviteCtx();
    const html = ctx._inviteEventPage(CANCELLED_EVENT, 'evt-003', {});
    expect(html).toContain('Dieser Termin wurde abgesagt');
    expect(html).not.toContain('Apple Kalender');
  });

  test('FDC-I8: all-day event — _clientGoogleCalUrl called with null time', () => {
    const ctx = makeInviteCtx();
    ctx._inviteEventPage(FIXED_EVENT_NO_TIME, 'evt-002', {});
    const calls = ctx._clientGoogleCalUrl.mock.calls;
    const fixedCall = calls.find(c => c[1] === '2027-03-15');
    expect(fixedCall).toBeDefined();
    expect(fixedCall[2]).toBeNull();
  });

  test('FDC-I9: event ID in onclick uses single-quoted format (HTML-safe, no double-quote breakage)', () => {
    // JSON.stringify produced double-quoted strings that broke onclick inside
    // double-quoted HTML attributes. Single-quoted format is the codebase standard.
    const ctx  = makeInviteCtx();
    const html = ctx._inviteEventPage(FIXED_EVENT, 'evt-001', {});
    expect(html).toContain("_calICSFixedInvite('evt-001')");
    expect(html).not.toContain('_calICSFixedInvite("');
  });
});

// ── _downloadICSForEvent — ICS content and desktop dispatch ───────────────────

describe('_downloadICSForEvent — ICS content and platform dispatch', () => {
  let capturedICS = '';
  let capturedBlobType = '';

  function makeDlCtx() {
    const locationHref = { value: '' };
    const opened       = { value: null };
    const ctx = vm.createContext({
      navigator: {
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        platform:  'MacIntel',
        maxTouchPoints: 0,
        standalone: false,
      },
      window: {
        location: locationHref,
        navigator: { standalone: false },
        open: (url) => { opened.value = url; return {}; },
      },
      document: {
        createElement: () => ({ href: '', download: '', click() {}, style: {} }),
        body: { appendChild() {}, removeChild() {} },
      },
      URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
      Blob: class {
        constructor(parts, opts) {
          capturedICS = parts[0];
          capturedBlobType = opts && opts.type;
        }
      },
      encodeURIComponent,
      setTimeout() {},
      _locationHref: locationHref,
      _opened: opened,
    });
    const fnSrc = extractBetween(HTML,
      'function _downloadICSForEvent(',
      '// Server-side ICS download for authenticated users (all event types).');
    vm.runInContext(fnSrc, ctx);
    return ctx;
  }

  let ctx;
  beforeEach(() => { capturedICS = ''; capturedBlobType = ''; });

  test('FDC-D1: existing 6-param call works without description/url (backward compat)', () => {
    ctx = makeDlCtx();
    ctx._downloadICSForEvent('e1','2027-03-15','18:00','Berlin','Party','🎉');
    expect(capturedICS).toContain('SUMMARY:🎉 Party');
    expect(capturedICS).not.toContain('DESCRIPTION:');
    expect(capturedICS).not.toContain('\r\nURL:');
  });

  test('FDC-D2: description and eventUrl added when passed', () => {
    ctx = makeDlCtx();
    ctx._downloadICSForEvent('e1','2027-03-15','18:00','Berlin','Party','🎉',
      'Details hier','https://app.someday.social/?e=e1');
    expect(capturedICS).toContain('DESCRIPTION:Details hier');
    expect(capturedICS).toContain('URL:https://app.someday.social/?e=e1');
  });

  test('FDC-D3: ICS special chars in description are escaped', () => {
    ctx = makeDlCtx();
    ctx._downloadICSForEvent('e1','2027-03-15','','','Test','','a,b;c\nd','https://x.de');
    expect(capturedICS).toContain('DESCRIPTION:a\\,b\\;c\\nd');
  });

  test('FDC-D4: timed event uses TZID=Europe/Berlin', () => {
    ctx = makeDlCtx();
    ctx._downloadICSForEvent('e1','2027-06-15','14:30','','Sommer','','','');
    expect(capturedICS).toContain('DTSTART;TZID=Europe/Berlin:20270615T143000');
  });

  test('FDC-D5: all-day event uses VALUE=DATE, no TZID', () => {
    ctx = makeDlCtx();
    ctx._downloadICSForEvent('e1','2027-06-15','','','Allday','','','');
    expect(capturedICS).toContain('DTSTART;VALUE=DATE:20270615');
    expect(capturedICS).not.toContain('TZID');
  });

  test('FDC-D6: UID stays anchored to @someday.app (must not change)', () => {
    ctx = makeDlCtx();
    ctx._downloadICSForEvent('evt-abc','2027-03-15','10:00','','Test','','','');
    expect(capturedICS).toContain('UID:evt-abc-20270315@someday.app');
  });

  test('FDC-D7: ICS contains required VCALENDAR structure', () => {
    ctx = makeDlCtx();
    ctx._downloadICSForEvent('e1','2027-03-15','18:00','','Test','','','');
    expect(capturedICS).toContain('BEGIN:VCALENDAR');
    expect(capturedICS).toContain('VERSION:2.0');
    expect(capturedICS).toContain('BEGIN:VEVENT');
    expect(capturedICS).toContain('END:VEVENT');
    expect(capturedICS).toContain('END:VCALENDAR');
  });

  test('FDC-D8: ICS uses CRLF line endings (RFC 5545)', () => {
    ctx = makeDlCtx();
    ctx._downloadICSForEvent('e1','2027-03-15','18:00','','Test','','','');
    expect(capturedICS).toContain('\r\n');
    expect(capturedICS).not.toMatch(/(?<!\r)\n/);
  });

  test('FDC-D9: desktop — uses blob URL + a.download (no location.href change)', () => {
    ctx = makeDlCtx();
    ctx._downloadICSForEvent('e1','2027-03-15','18:00','','Party','','','');
    expect(capturedBlobType).toBe('text/calendar');
    expect(ctx._locationHref.value).toBe('');
    expect(ctx._opened.value).toBeNull();
  });
  // Note: FDC-D10/D11/D12 (iOS data: URI path) intentionally removed.
  // iOS is handled via the server endpoint (_calICSUser / _calICSGuest) which navigates to
  // an HTTPS URL — this triggers the iOS system "In Kalender öffnen?" dialog reliably
  // without relying on data: URI navigation which iOS Safari blocks since iOS 11.1.
});

// ── _calICSUser — authenticated server-endpoint path ─────────────────────────

describe('_calICSUser — authenticated server-based ICS download', () => {
  // Extract the server-endpoint functions block.
  const fnBlock = extractBetween(HTML,
    '// Server-side ICS download for authenticated users (all event types).',
    '// ─────────────────────────────────────────────────────────────────────────────');

  function makeUserCtx(opts = {}) {
    const loc = { href: '' };
    // Simulate the tab opened via window.open('', '_blank') before async work.
    // opts.blockPopup = true simulates a blocked popup (returns null → fallback
    // to window.location.href).
    const openedWin = { location: { href: '' }, close: jest.fn() };
    const openMock  = jest.fn(() => opts.blockPopup ? null : openedWin);
    const fetchMock = jest.fn(() => Promise.resolve({
      ok: opts.fetchOk !== undefined ? opts.fetchOk : true,
      json: () => Promise.resolve({ token: opts.token || 'd'.repeat(64) }),
    }));
    const showToastMock = jest.fn();
    const ctx = vm.createContext({
      _currentUser: { getIdToken: jest.fn(() => Promise.resolve('mock-id-token')) },
      fetch: fetchMock,
      window: { location: loc, open: openMock },
      _showToast: showToastMock,
      _inviteChoice: null,
      localStorage: { getItem: jest.fn().mockReturnValue(null) },
      encodeURIComponent,
      JSON,
      Promise,
    });
    vm.runInContext(fnBlock, ctx);
    ctx._fetchMock     = fetchMock;
    ctx._showToastMock = showToastMock;
    ctx._loc           = loc;
    ctx._openMock      = openMock;
    ctx._openedWin     = openedWin;
    return ctx;
  }

  test('FDC-U1: POSTs to generate-ics-token with Authorization: Bearer header', async () => {
    const ctx = makeUserCtx();
    await ctx._calICSUser('evt-test');
    expect(ctx._fetchMock).toHaveBeenCalledWith(
      '/.netlify/functions/generate-ics-token',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Authorization': 'Bearer mock-id-token',
        }),
      })
    );
  });

  test('FDC-U2: includes eventId in POST body, nothing else sensitive', async () => {
    const ctx = makeUserCtx();
    await ctx._calICSUser('evt-test');
    const bodyStr = ctx._fetchMock.mock.calls[0][1].body;
    const body = JSON.parse(bodyStr);
    expect(body.eventId).toBe('evt-test');
    // No token or other sensitive field in the POST body
    expect(Object.keys(body)).toEqual(['eventId']);
  });

  test('FDC-U3: opens new tab and navigates to generate-ics-user endpoint with token', async () => {
    const ctx = makeUserCtx({ token: 'e'.repeat(64) });
    await ctx._calICSUser('evt-nav');
    // window.open('', '_blank') is called synchronously; URL set on the returned window.
    expect(ctx._openMock).toHaveBeenCalledWith('', '_blank');
    expect(ctx._openedWin.location.href).toBe(
      `/.netlify/functions/generate-ics-user?token=${'e'.repeat(64)}`
    );
    // Current page stays at its URL — no navigation away.
    expect(ctx._loc.href).toBe('');
  });

  test('FDC-U4: ID token is NOT exposed in the navigation URL', async () => {
    const ctx = makeUserCtx();
    await ctx._calICSUser('evt-nav');
    expect(ctx._openedWin.location.href).not.toContain('idToken=');
    expect(ctx._openedWin.location.href).not.toContain('mock-id-token');
  });

  test('FDC-U9: falls back to window.location.href when popup is blocked', async () => {
    const ctx = makeUserCtx({ blockPopup: true, token: 'f'.repeat(64) });
    await ctx._calICSUser('evt-nav');
    expect(ctx._loc.href).toBe(
      `/.netlify/functions/generate-ics-user?token=${'f'.repeat(64)}`
    );
  });

  test('FDC-U5: shows toast on fetch network failure, closes opened window', async () => {
    const loc = { href: '' };
    const showToastMock = jest.fn();
    const fakeWin = { location: { href: '' }, close: jest.fn() };
    const ctx = vm.createContext({
      _currentUser: { getIdToken: jest.fn(() => Promise.resolve('mock-id-token')) },
      fetch: jest.fn(() => Promise.reject(new Error('network error'))),
      window: { location: loc, open: jest.fn(() => fakeWin) },
      _showToast: showToastMock,
      _inviteChoice: null,
      localStorage: { getItem: jest.fn().mockReturnValue(null) },
      encodeURIComponent,
      JSON,
      Promise,
    });
    vm.runInContext(fnBlock, ctx);
    await ctx._calICSUser('evt-fail');
    expect(showToastMock).toHaveBeenCalledWith(expect.any(String), true);
    expect(fakeWin.close).toHaveBeenCalled();
    expect(fakeWin.location.href).toBe('');
    expect(loc.href).toBe('');
  });

  test('FDC-U6: shows toast on non-ok server response, does not navigate', async () => {
    const ctx = makeUserCtx({ fetchOk: false });
    await ctx._calICSUser('evt-500');
    expect(ctx._showToastMock).toHaveBeenCalledWith(expect.any(String), true);
    expect(ctx._loc.href).toBe('');
  });

  test('FDC-U7: _calICSFixed delegates to _calICSUser (fetch is called)', async () => {
    const ctx = makeUserCtx();
    await ctx._calICSFixed('evt-fixed');
    expect(ctx._fetchMock).toHaveBeenCalled();
    const bodyStr = ctx._fetchMock.mock.calls[0][1].body;
    expect(JSON.parse(bodyStr).eventId).toBe('evt-fixed');
  });

  test('FDC-U8: _calICSPoll delegates to _calICSUser (poll ICS button)', async () => {
    const ctx = makeUserCtx();
    await ctx._calICSPoll('evt-poll');
    expect(ctx._fetchMock).toHaveBeenCalled();
    const bodyStr = ctx._fetchMock.mock.calls[0][1].body;
    expect(JSON.parse(bodyStr).eventId).toBe('evt-poll');
  });
});

// ── _calICSGuest — guest server-endpoint path ─────────────────────────────────

describe('_calICSGuest — guest server-based ICS download', () => {
  const fnBlock = extractBetween(HTML,
    '// Server-side ICS download for authenticated users (all event types).',
    '// ─────────────────────────────────────────────────────────────────────────────');

  function makeGuestCtx(opts = {}) {
    const loc = { href: '' };
    const showToastMock = jest.fn();
    // Simulate window.open: returns falsy when popup is blocked (opts.blockPopup).
    const openMock = jest.fn(() => opts.blockPopup ? null : ({}));
    const ctx = vm.createContext({
      _currentUser: null,
      _inviteChoice: opts.inviteChoice !== undefined
        ? opts.inviteChoice
        : { eventId: 'evt-g', inviteToken: 'inv-tok-secret' },
      localStorage: { getItem: jest.fn().mockReturnValue(opts.lsToken || null) },
      window: { location: loc, open: openMock },
      _showToast: showToastMock,
      encodeURIComponent,
      JSON,
      Promise,
    });
    vm.runInContext(fnBlock, ctx);
    ctx._loc           = loc;
    ctx._showToastMock = showToastMock;
    ctx._openMock      = openMock;
    return ctx;
  }

  test('FDC-S1: opens new tab with generate-ics endpoint + invite token + eventId', () => {
    const ctx = makeGuestCtx();
    ctx._calICSGuest('evt-g');
    // window.open(icsUrl, '_blank') keeps the event page intact; fallback only when blocked.
    expect(ctx._openMock).toHaveBeenCalledTimes(1);
    const calledUrl = ctx._openMock.mock.calls[0][0];
    expect(calledUrl).toContain('/.netlify/functions/generate-ics');
    expect(calledUrl).toContain('eventId=evt-g');
    expect(calledUrl).toContain('token=inv-tok-secret');
    expect(ctx._openMock.mock.calls[0][1]).toBe('_blank');
    expect(ctx._loc.href).toBe(''); // current page stays
  });

  test('FDC-S2: invite token appears as token= param (not idToken= or Authorization)', () => {
    const ctx = makeGuestCtx();
    ctx._calICSGuest('evt-g');
    const calledUrl = ctx._openMock.mock.calls[0][0];
    expect(calledUrl).not.toContain('idToken=');
    expect(calledUrl).not.toContain('Authorization');
  });

  test('FDC-S3: falls back to localStorage when _inviteChoice has different eventId', () => {
    const ctx = makeGuestCtx({
      inviteChoice: { eventId: 'other', inviteToken: 'other-tok' },
      lsToken: 'ls-tok-fallback',
    });
    ctx._calICSGuest('evt-g');
    const calledUrl = ctx._openMock.mock.calls[0][0];
    expect(calledUrl).toContain('token=ls-tok-fallback');
  });

  test('FDC-S4: shows toast and does not open/navigate when no invite token available', () => {
    const ctx = makeGuestCtx({ inviteChoice: null });
    ctx._calICSGuest('evt-g');
    expect(ctx._showToastMock).toHaveBeenCalledWith(expect.any(String), true);
    expect(ctx._openMock).not.toHaveBeenCalled();
    expect(ctx._loc.href).toBe('');
  });

  test('FDC-S5: _calICSFixedInvite delegates to _calICSGuest', () => {
    const ctx = makeGuestCtx();
    ctx._calICSFixedInvite('evt-g');
    expect(ctx._openMock).toHaveBeenCalled();
    const calledUrl = ctx._openMock.mock.calls[0][0];
    expect(calledUrl).toContain('generate-ics');
    expect(calledUrl).toContain('token=inv-tok-secret');
  });

  test('FDC-S6: _calICSPollInvite delegates to _calICSGuest (finalized poll)', () => {
    const ctx = makeGuestCtx();
    ctx._calICSPollInvite('evt-g');
    expect(ctx._openMock).toHaveBeenCalled();
    const calledUrl = ctx._openMock.mock.calls[0][0];
    expect(calledUrl).toContain('generate-ics');
    expect(calledUrl).toContain('token=inv-tok-secret');
  });

  test('FDC-S7: falls back to window.location.href when popup is blocked', () => {
    const ctx = makeGuestCtx({ blockPopup: true });
    ctx._calICSGuest('evt-g');
    expect(ctx._loc.href).toContain('/.netlify/functions/generate-ics');
    expect(ctx._loc.href).toContain('token=inv-tok-secret');
  });
});

// ── _clientGoogleCalUrl ───────────────────────────────────────────────────────

describe('_clientGoogleCalUrl — description with event URL', () => {
  let calCtx;
  beforeAll(() => {
    calCtx = vm.createContext({ URLSearchParams });
    const fnSrc = extractBetween(HTML,
      'function _clientGoogleCalUrl(',
      'function _downloadICSForEvent(');
    vm.runInContext(fnSrc, calCtx);
  });

  test('FDC-G1: description including event URL appears in Google Calendar link', () => {
    const url = calCtx._clientGoogleCalUrl(
      'Party', '2027-03-15', '18:00', 'Berlin',
      'Komm vorbei!\n\nhttps://app.someday.social/?e=e1');
    expect(url).toContain('details=');
    const params = new URL(url).searchParams;
    expect(params.get('details')).toContain('https://app.someday.social/?e=e1');
  });

  test('FDC-G2: without time creates all-day format (no T in dates field)', () => {
    const url = calCtx._clientGoogleCalUrl('Party', '2027-03-15', null, null, null);
    const params = new URL(url).searchParams;
    const dates = params.get('dates') || '';
    expect(dates).toContain('20270315');
    expect(dates).not.toMatch(/T\d{6}/);
  });
});
