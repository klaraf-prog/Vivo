'use strict';
// Regression tests for calendar integration on fixed-date events.
// Covers _authEventPage (creator/participant) and _inviteEventPage (guests).
//
// FDC-A1..A11: _authEventPage — fixed-date calendar buttons
// FDC-I1..I9:  _inviteEventPage — fixed-date calendar buttons
// FDC-D1..D6:  _downloadICSForEvent — optional description + eventUrl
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

  test('FDC-A3: calendar buttons use _calICSFixed with eventId (no inline string args)', () => {
    const ctx  = makeAuthCtx(FIXED_EVENT, 'uid-viewer');
    const html = ctx._authEventPage();
    expect(html).toContain('_calICSFixed(');
    // JSON.stringify encodes the id — check for quoted form
    expect(html).toContain('"evt-001"');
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
    // _calICSFixed is for fixed-date path only; buildPollSection handles poll calendars
    expect(html).not.toContain('_calICSFixed');
  });

  test('FDC-A9: calendar buttons appear BEFORE shareSection (above sharing)', () => {
    // Creator sees shareSection (Einladungslink teilen)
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

  test('FDC-A11: event ID in onclick uses JSON.stringify (safe against special chars)', () => {
    // Simulate an event ID that would break single-quoted onclick if not JSON-encoded
    const specialId = "evt'x";
    const ctx = makeAuthCtx(FIXED_EVENT, 'uid-viewer', {
      S: { eventId: specialId },
      _userData: {
        events: { [specialId]: FIXED_EVENT },
        userEvents: {}, profile: { displayName: 'V' }, spaceEvents: {}, spaces: {},
      },
    });
    const html = ctx._authEventPage();
    // JSON.stringify("evt'x") → "evt'x" — single quote is safe inside double-quoted string
    expect(html).toContain(`_calICSFixed("evt'x")`);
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

  test('FDC-I2: calendar buttons use _calICSFixedInvite with eventId', () => {
    const ctx  = makeInviteCtx();
    const html = ctx._inviteEventPage(FIXED_EVENT, 'evt-001', {});
    expect(html).toContain('_calICSFixedInvite(');
    expect(html).toContain('"evt-001"');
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

  test('FDC-I9: event ID in onclick uses JSON.stringify (safe for special chars)', () => {
    const ctx  = makeInviteCtx();
    const html = ctx._inviteEventPage(FIXED_EVENT, 'evt-001', {});
    expect(html).toContain('_calICSFixedInvite("evt-001")');
  });
});

// ── _downloadICSForEvent — ICS content and platform dispatch ─────────────────

describe('_downloadICSForEvent — ICS content and platform dispatch', () => {
  let capturedICS = '';
  let capturedBlobType = '';

  // Build a vm context that simulates either iOS Safari, iOS PWA, or desktop.
  // `platform`: 'ios-safari' | 'ios-pwa' | 'desktop' (default)
  function makeDlCtx(platform = 'desktop') {
    const isIOS = platform === 'ios-safari' || platform === 'ios-pwa';
    const isStandalone = platform === 'ios-pwa';
    const locationHref = { value: '' };
    const opened       = { value: null };
    const ctx = vm.createContext({
      navigator: {
        userAgent: isIOS
          ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15'
          : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        platform:  isIOS ? 'iPhone' : 'MacIntel',
        maxTouchPoints: isIOS ? 5 : 0,
        standalone: isStandalone,
      },
      window: {
        location: locationHref,
        navigator: { standalone: isStandalone },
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
      'function _calICSFixed(');
    vm.runInContext(fnSrc, ctx);
    return ctx;
  }

  let ctx;
  beforeEach(() => { capturedICS = ''; capturedBlobType = ''; });

  // ── ICS content ──────────────────────────────────────────────────────────────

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
    // No bare LF between CRLF pairs
    expect(capturedICS).not.toMatch(/(?<!\r)\n/);
  });

  // ── Platform dispatch ────────────────────────────────────────────────────────

  test('FDC-D9: desktop — uses blob URL + a.download (no location.href change)', () => {
    ctx = makeDlCtx('desktop');
    ctx._downloadICSForEvent('e1','2027-03-15','18:00','','Party','','','');
    // Blob was created with correct MIME type
    expect(capturedBlobType).toBe('text/calendar');
    // window.location.href was NOT set to a data: URI
    expect(ctx._locationHref.value).toBe('');
    // window.open was NOT called
    expect(ctx._opened.value).toBeNull();
  });

  test('FDC-D10: iOS Safari — sets window.location.href to data:text/calendar URI', () => {
    ctx = makeDlCtx('ios-safari');
    ctx._downloadICSForEvent('e1','2027-03-15','18:00','','Party','','','');
    const href = ctx.window.location.href;
    expect(href).toMatch(/^data:text\/calendar;charset=utf-8,/);
    // Data URI must contain encoded ICS content
    const decoded = decodeURIComponent(href.replace('data:text/calendar;charset=utf-8,', ''));
    expect(decoded).toContain('BEGIN:VCALENDAR');
    expect(decoded).toContain('SUMMARY:Party');
    // Blob download path was NOT taken (no Blob created)
    expect(capturedBlobType).toBe('');
  });

  test('FDC-D11: iOS Safari — data URI contains correct event data', () => {
    ctx = makeDlCtx('ios-safari');
    ctx._downloadICSForEvent('evt-x','2027-06-21','20:00','München','Konzert','🎵',
      'Viel Spaß!','https://app.someday.social/?e=evt-x');
    const decoded = decodeURIComponent(
      ctx.window.location.href.replace('data:text/calendar;charset=utf-8,', ''));
    expect(decoded).toContain('UID:evt-x-20270621@someday.app');
    expect(decoded).toContain('DTSTART;TZID=Europe/Berlin:20270621T200000');
    expect(decoded).toContain('SUMMARY:🎵 Konzert');
    expect(decoded).toContain('LOCATION:München');
    expect(decoded).toContain('DESCRIPTION:Viel Spaß!');
    expect(decoded).toContain('URL:https://app.someday.social/?e=evt-x');
  });

  test('FDC-D12: iOS PWA — calls window.open() with data URI (not location.href)', () => {
    ctx = makeDlCtx('ios-pwa');
    ctx._downloadICSForEvent('e1','2027-03-15','18:00','','Party','','','');
    const opened = ctx._opened.value;
    expect(opened).toMatch(/^data:text\/calendar;charset=utf-8,/);
    // window.location.href must NOT be set (would leave the PWA)
    expect(ctx._locationHref.value).toBe('');
  });
});

// ── _calICSFixed — integration: correct event data passed to _downloadICSForEvent ──

describe('_calICSFixed — integration with _downloadICSForEvent', () => {
  function makeWrapperCtx(userData, overrides = {}) {
    const capturedArgs = [];
    const ctx = vm.createContext({
      _userData: userData,
      _guestEventData: null,
      _downloadICSForEvent: (...args) => { capturedArgs.push(args); },
      window: { location: { origin: 'https://app.someday.social' } },
      encodeURIComponent,
      ...overrides,
      _capturedArgs: capturedArgs,
    });
    const fnSrc = extractBetween(HTML,
      'function _calICSFixed(',
      'function _calICSFixedInvite(');
    vm.runInContext(fnSrc, ctx);
    return ctx;
  }

  test('FDC-W1: _calICSFixed passes all event fields to _downloadICSForEvent', () => {
    const ev = { date: '2027-03-15', time: '18:00', location: 'Berlin', title: 'Party',
                 emoji: '🎉', details: 'Details' };
    const ctx = makeWrapperCtx({ events: { 'evt-1': ev } });
    ctx._calICSFixed('evt-1');
    expect(ctx._capturedArgs).toHaveLength(1);
    const [id, date, time, location, title, emoji, desc, url] = ctx._capturedArgs[0];
    expect(id).toBe('evt-1');
    expect(date).toBe('2027-03-15');
    expect(time).toBe('18:00');
    expect(location).toBe('Berlin');
    expect(title).toBe('Party');
    expect(emoji).toBe('🎉');
    expect(desc).toContain('Details');
    expect(desc).toContain('https://app.someday.social/?e=evt-1');
    expect(url).toBe('https://app.someday.social/?e=evt-1');
  });

  test('FDC-W2: _calICSFixed description does NOT contain invite token', () => {
    const ev = { date: '2027-03-15', time: '18:00', title: 'Party', inviteToken: 'secret-token' };
    const ctx = makeWrapperCtx({ events: { 'evt-2': ev } });
    ctx._calICSFixed('evt-2');
    const [,,,,,,desc, url] = ctx._capturedArgs[0];
    expect(desc).not.toContain('secret-token');
    expect(url).not.toContain('secret-token');
  });

  test('FDC-W3: _calICSFixed is a no-op when event has no date', () => {
    const ev = { title: 'No date', date: null };
    const ctx = makeWrapperCtx({ events: { 'evt-3': ev } });
    ctx._calICSFixed('evt-3');
    expect(ctx._capturedArgs).toHaveLength(0);
  });

  test('FDC-W4: _calICSFixed is a no-op when event not found', () => {
    const ctx = makeWrapperCtx({ events: {} });
    ctx._calICSFixed('nonexistent');
    expect(ctx._capturedArgs).toHaveLength(0);
  });

  test('FDC-W5: _calICSFixed event URL uses only eventId, no extra params', () => {
    const ev = { date: '2027-03-15', time: '', title: 'T', inviteToken: 'tok' };
    const ctx = makeWrapperCtx({ events: { 'evt-5': ev } });
    ctx._calICSFixed('evt-5');
    const url = ctx._capturedArgs[0][7];
    expect(url).toBe('https://app.someday.social/?e=evt-5');
    expect(url).not.toContain('&t=');
  });
});

// ── _calICSFixedInvite — integration ─────────────────────────────────────────

describe('_calICSFixedInvite — integration with _downloadICSForEvent', () => {
  function makeInviteWrapperCtx(guestEventData, userData, overrides = {}) {
    const capturedArgs = [];
    const ctx = vm.createContext({
      _userData: userData || null,
      _guestEventData: guestEventData,
      _downloadICSForEvent: (...args) => { capturedArgs.push(args); },
      window: { location: { origin: 'https://app.someday.social' } },
      encodeURIComponent,
      ...overrides,
      _capturedArgs: capturedArgs,
    });
    const fnSrc = extractBetween(HTML,
      'function _calICSFixedInvite(',
      '// ─────────────────────────────────────────────────────────────────────────────');
    vm.runInContext(fnSrc, ctx);
    return ctx;
  }

  test('FDC-V1: _calICSFixedInvite reads from _guestEventData when id matches', () => {
    const ev = { id: 'evt-g', date: '2027-05-01', time: '19:00', title: 'BBQ',
                 emoji: '🔥', location: 'Garten', details: 'Info', inviteToken: 'tok-x' };
    const ctx = makeInviteWrapperCtx(ev, null);
    ctx._calICSFixedInvite('evt-g');
    expect(ctx._capturedArgs).toHaveLength(1);
    const [id, date,,, title,, desc, url] = ctx._capturedArgs[0];
    expect(id).toBe('evt-g');
    expect(date).toBe('2027-05-01');
    expect(title).toBe('BBQ');
    expect(desc).not.toContain('tok-x');
    expect(url).toBe('https://app.someday.social/?e=evt-g');
  });

  test('FDC-V2: _calICSFixedInvite falls back to _userData.events when guestEventData id differs', () => {
    const ev = { date: '2027-05-01', time: '', title: 'Fallback', inviteToken: 'tok-y' };
    const guestEv = { id: 'other-id', date: '2027-01-01', title: 'Other' };
    const ctx = makeInviteWrapperCtx(guestEv, { events: { 'evt-fb': ev } });
    ctx._calICSFixedInvite('evt-fb');
    expect(ctx._capturedArgs).toHaveLength(1);
    expect(ctx._capturedArgs[0][4]).toBe('Fallback');
  });

  test('FDC-V3: _calICSFixedInvite is a no-op when event has no date', () => {
    const ev = { id: 'evt-nd', date: null, title: 'No date' };
    const ctx = makeInviteWrapperCtx(ev, null);
    ctx._calICSFixedInvite('evt-nd');
    expect(ctx._capturedArgs).toHaveLength(0);
  });

  test('FDC-V4: _calICSFixedInvite URL contains no invite token', () => {
    const ev = { id: 'evt-sec', date: '2027-05-01', time: '', title: 'Sec',
                 inviteToken: 'very-secret' };
    const ctx = makeInviteWrapperCtx(ev, null);
    ctx._calICSFixedInvite('evt-sec');
    const url = ctx._capturedArgs[0][7];
    expect(url).toBe('https://app.someday.social/?e=evt-sec');
    expect(url).not.toContain('very-secret');
    expect(url).not.toContain('&t=');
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
