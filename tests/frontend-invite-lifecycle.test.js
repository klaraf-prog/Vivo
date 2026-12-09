'use strict';
// Regression tests for event lifecycle rendering in _inviteEventPage() (index.html).
//
// Covers the transitions:
//   Active poll   → shows poll tiles, no RSVP section
//   Finalized poll → shows "Der Termin steht fest", RSVP buttons, NO poll tiles
//   Cancelled      → shows cancellation banner, no interaction
//   Personalized nudge: Case A (voted for winner), B (voted for other), C (no vote)
//   RSVP submitted → nudge hidden, confirmation panel shown
//   Guest form on finalized poll → confirmFn is _guestInlineRsvp (not _guestFormActivate)
//
// Strategy: extract _inviteEventPage from index.html via brace-counting and run it
// in a vm sandbox with mocked globals. Inspect the returned HTML string.

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf-8');

// Extract the source of one function by finding the text between its opening
// line and the next top-level function declaration. More robust than brace
// counting when the function body contains template literals with ${…}.
function extractBetween(html, startLine, nextLine) {
  const startIdx = html.indexOf('\n' + startLine);
  if (startIdx < 0) throw new Error(`Not found in index.html: "${startLine}"`);
  const endIdx = html.indexOf('\n' + nextLine, startIdx);
  if (endIdx < 0) throw new Error(`Next function not found: "${nextLine}"`);
  return html.slice(startIdx + 1, endIdx);
}

function makeContext(overrides = {}) {
  const ctx = {
    // minimal esc that handles the characters used in test data
    esc: s => String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;'),
    getGuestId: jest.fn().mockReturnValue('gid1'),
    _inviteSubmittedEventId:    null,
    _inviteSubmittedVotes:      new Set(),
    _inviteSubmittedRsvp:       null,
    _inviteSubmittedRsvpEventId: null,
    _pendingPollEventId:        null,
    _pendingPollVotes:          new Set(),
    _pendingRsvp:               null,
    _rsvpInFlight:              new Set(),
    _formatTileDate: jest.fn().mockReturnValue({ day: 'Mo', date: '20.12.' }),
    _clientGoogleCalUrl: jest.fn().mockReturnValue('https://calendar.google.com/test'),
    _fmtPollDate: jest.fn().mockImplementation((d, t) => d + (t ? ' ' + t : '')),
    _currentUser:    null,
    _isGuestSession: false,
    localStorage: { getItem: jest.fn().mockReturnValue(null) },
    String, Object, console,
    ...overrides,
  };
  vm.createContext(ctx);
  return ctx;
}

function buildFn(ctx) {
  const fnSrc = extractBetween(
    HTML,
    'function _inviteEventPage(ev, id, { showGuestForm = false, isConfirmedGuest = false } = {}) {',
    'function _authEventPage() {'
  );
  vm.runInContext(fnSrc, ctx);
  return ctx._inviteEventPage;
}

// --- Shared test events ---

const ACTIVE_POLL_EV = {
  title: 'Team Dinner',
  creatorName: 'Alice',
  emoji: '🍕',
  poll: {
    active: true,
    confirmedOption: null,
    options: {
      opt1: { date: '2026-12-20', time: '18:00', votes: {} },
      opt2: { date: '2026-12-21', time: '19:00', votes: {} },
    },
  },
};

const FINALIZED_POLL_EV = {
  title: 'Team Dinner',
  creatorName: 'Alice',
  emoji: '🍕',
  poll: {
    active: false,
    confirmedOption: 'opt1',
    options: {
      opt1: { date: '2026-12-20', time: '18:00', votes: {} },
      opt2: { date: '2026-12-21', time: '19:00', votes: {} },
    },
  },
};

const CANCELLED_EV = {
  title: 'Team Dinner',
  creatorName: 'Alice',
  cancelled: true,
};

// --- Tests ---

describe('_inviteEventPage – event lifecycle rendering', () => {

  test('active poll: shows poll tiles and "Wann passt dir?"', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(ACTIVE_POLL_EV, 'evt1');
    expect(html).toContain('Wann passt dir?');
    expect(html).toContain('invite-tiles');
    expect(html).not.toContain('Der Termin steht fest');
    expect(html).not.toContain('Nimmst du teil?');
    expect(html).not.toContain('Bist du dabei?');
  });

  test('active poll: does NOT show RSVP buttons', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(ACTIVE_POLL_EV, 'evt1');
    expect(html).not.toContain('invite-rsvp-btn');
  });

  test('finalized poll: shows "Der Termin steht fest" section', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(FINALIZED_POLL_EV, 'evt1');
    expect(html).toContain('Der Termin steht fest');
  });

  test('finalized poll: does NOT show poll tiles', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(FINALIZED_POLL_EV, 'evt1');
    expect(html).not.toContain('invite-tiles');
    expect(html).not.toContain('Wann passt dir?');
  });

  test('finalized poll: shows RSVP buttons with "Bist du dabei?"', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(FINALIZED_POLL_EV, 'evt1');
    expect(html).toContain('Bist du dabei?');
    expect(html).toContain('invite-rsvp-btn');
    expect(html).toContain('Zusagen');
    expect(html).toContain('Absagen');
  });

  test('finalized poll: shows calendar buttons', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(FINALIZED_POLL_EV, 'evt1');
    expect(html).toContain('Kalender-Datei');
    expect(html).toContain('Google Kalender');
  });

  test('finalized poll: confirmed date card does not appear in event card meta', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(FINALIZED_POLL_EV, 'evt1');
    // date should NOT appear in event card meta (invite-event-meta)
    // it appears in the confirmed-date card inside selectionHtml instead
    expect(html).not.toContain('invite-event-meta');
  });

  test('cancelled event: shows cancellation banner', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(CANCELLED_EV, 'evt1');
    expect(html).toContain('Dieser Termin wurde abgesagt');
  });

  test('cancelled event: does NOT show RSVP or poll UI', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(CANCELLED_EV, 'evt1');
    expect(html).not.toContain('invite-tiles');
    expect(html).not.toContain('invite-rsvp-btn');
    expect(html).not.toContain('Bist du dabei?');
    expect(html).not.toContain('Nimmst du teil?');
  });

});

describe('_inviteEventPage – personalized RSVP nudge', () => {

  function finalizedWithVotes({ winnerVotes = {}, otherVotes = {} } = {}) {
    return {
      title: 'Team Dinner',
      creatorName: 'Alice',
      emoji: '🍕',
      poll: {
        active: false,
        confirmedOption: 'opt1',
        options: {
          opt1: { date: '2026-12-20', time: '18:00', votes: winnerVotes },
          opt2: { date: '2026-12-21', time: '19:00', votes: otherVotes },
        },
      },
    };
  }

  test('Case A: voted for winning option → "Gute Nachrichten!" nudge shown', () => {
    const ev  = finalizedWithVotes({ winnerVotes: { 'g_gid1': true } });
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(ev, 'evt1');
    expect(html).toContain('Gute Nachrichten');
    expect(html).not.toContain('Vielleicht klappt es');
  });

  test('Case B: voted for a losing option → "Vielleicht klappt es" nudge shown', () => {
    const ev  = finalizedWithVotes({ otherVotes: { 'g_gid1': true } });
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(ev, 'evt1');
    expect(html).toContain('Vielleicht klappt es');
    expect(html).not.toContain('Gute Nachrichten');
  });

  test('Case C: no vote at all → no nudge shown', () => {
    const ev  = finalizedWithVotes();
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(ev, 'evt1');
    expect(html).not.toContain('Gute Nachrichten');
    expect(html).not.toContain('Vielleicht klappt es');
  });

  test('nudge hidden after RSVP submitted (isConfirmedGuest + displayRsvp set)', () => {
    const ev  = finalizedWithVotes({ winnerVotes: { 'g_gid1': true } });
    // Simulate confirmed guest with stored RSVP
    const confirmedEv = { ...ev, _guestRsvp: 'dabei' };
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(confirmedEv, 'evt1', { isConfirmedGuest: true });
    expect(html).not.toContain('Gute Nachrichten');
    expect(html).not.toContain('Vielleicht klappt es');
  });

  test('nudge hidden after RSVP submitted (in-session _inviteSubmittedRsvp)', () => {
    const ev  = finalizedWithVotes({ winnerVotes: { 'g_gid1': true } });
    const ctx = makeContext({
      _inviteSubmittedRsvpEventId: 'evt1',
      _inviteSubmittedRsvp: 'dabei',
    });
    const fn  = buildFn(ctx);
    const html = fn(ev, 'evt1', { isConfirmedGuest: true });
    expect(html).not.toContain('Gute Nachrichten');
  });

});

describe('_inviteEventPage – guest form on finalized poll', () => {

  test('showGuestForm on finalized poll: confirmFn is _guestInlineRsvp, not _guestFormActivate', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(FINALIZED_POLL_EV, 'evt1', { showGuestForm: true });
    expect(html).toContain('_guestInlineRsvp');
    expect(html).not.toContain('_guestFormActivate');
  });

  test('showGuestForm on active poll: confirmFn is _guestFormActivate', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(ACTIVE_POLL_EV, 'evt1', { showGuestForm: true });
    expect(html).toContain('_guestFormActivate');
    expect(html).not.toContain('_guestInlineRsvp');
  });

});

describe('_inviteEventPage – confirmed guest on finalized poll', () => {

  test('no RSVP yet: no confirmation bottomPanel, but RSVP buttons visible', () => {
    const confirmedEv = { ...FINALIZED_POLL_EV, _guestRsvp: null };
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(confirmedEv, 'evt1', { isConfirmedGuest: true });
    // No confirmation panel because RSVP not yet submitted
    expect(html).not.toContain('Deine Antwort wurde gespeichert');
    expect(html).not.toContain('Deine Zusage wurde gespeichert');
    // RSVP buttons still present
    expect(html).toContain('invite-rsvp-btn');
  });

  test('RSVP stored: confirmation bottomPanel shown', () => {
    const confirmedEv = { ...FINALIZED_POLL_EV, _guestRsvp: 'dabei' };
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(confirmedEv, 'evt1', { isConfirmedGuest: true });
    expect(html).toContain('Deine Zusage wurde gespeichert');
  });

  test('confirmed guest RSVP buttons call _rsvp (not _setPendingRsvp)', () => {
    const confirmedEv = { ...FINALIZED_POLL_EV, _guestRsvp: null };
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(confirmedEv, 'evt1', { isConfirmedGuest: true });
    expect(html).toContain("_rsvp('evt1'");
    expect(html).not.toContain("_setPendingRsvp('evt1'");
  });

  test('selected RSVP button gets "sel" class', () => {
    const confirmedEv = { ...FINALIZED_POLL_EV, _guestRsvp: 'vielleicht' };
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(confirmedEv, 'evt1', { isConfirmedGuest: true });
    // The "vielleicht" button should have the sel class
    expect(html).toMatch(/invite-rsvp-btn\s+sel[^"]*"[^>]*>Vielleicht/);
  });

  test('confirmed guest sees registration CTA, not identity panel', () => {
    const confirmedEv = { ...FINALIZED_POLL_EV, _guestRsvp: null };
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(confirmedEv, 'evt1', { isConfirmedGuest: true });
    expect(html).toContain('Lust auf mehr Someday?');
    expect(html).toContain('Kostenlos registrieren');
    expect(html).toContain('Deine Teilnahme ist auch ohne Account');
    expect(html).not.toContain('Wie möchtest du teilnehmen?');
    expect(html).not.toContain('Als Gast fortfahren');
  });

  test('confirmed guest with RSVP: shows both confirmation and registration CTA', () => {
    const confirmedEv = { ...FINALIZED_POLL_EV, _guestRsvp: 'dabei' };
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(confirmedEv, 'evt1', { isConfirmedGuest: true });
    expect(html).toContain('Deine Zusage wurde gespeichert');
    expect(html).toContain('Lust auf mehr Someday?');
  });

  test('new visitor (identity panel): identity options shown, no registration CTA', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(FINALIZED_POLL_EV, 'evt1'); // default: no isConfirmedGuest
    expect(html).toContain('Wie möchtest du teilnehmen?');
    expect(html).toContain('Als Gast fortfahren');
    expect(html).not.toContain('Lust auf mehr Someday?');
  });

});

describe('_inviteEventPage – visual hierarchy (calendar after RSVP)', () => {

  test('finalized poll: calendar buttons appear AFTER RSVP row', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(FINALIZED_POLL_EV, 'evt1');
    const rsvpPos = html.indexOf('invite-rsvp-row');
    const calPos  = html.indexOf('Kalender-Datei');
    expect(rsvpPos).toBeGreaterThan(-1);
    expect(calPos).toBeGreaterThan(-1);
    expect(calPos).toBeGreaterThan(rsvpPos);
  });

  test('finalized poll: calendar buttons NOT inside the "Der Termin steht fest" card', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(FINALIZED_POLL_EV, 'evt1');
    // Find the closing tag of the confirmed-date card, then verify ICS comes after
    const cardEnd = html.indexOf('183b28');  // color unique to the confirmed date text
    const icsPos  = html.indexOf('Kalender-Datei');
    expect(icsPos).toBeGreaterThan(cardEnd);
  });

  test('confirmed guest: personalized nudge appears before RSVP buttons', () => {
    const ev = {
      ...FINALIZED_POLL_EV,
      poll: {
        ...FINALIZED_POLL_EV.poll,
        options: {
          opt1: { date: '2026-12-20', time: '18:00', votes: { 'g_gid1': true } },
          opt2: { date: '2026-12-21', time: '19:00', votes: {} },
        },
      },
    };
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(ev, 'evt1', { isConfirmedGuest: true });
    const nudgePos = html.indexOf('Gute Nachrichten');
    const rsvpPos  = html.indexOf('invite-rsvp-row');
    expect(nudgePos).toBeGreaterThan(-1);
    expect(nudgePos).toBeLessThan(rsvpPos);
  });

});

describe('_inviteEventPage – "Wie geht\'s weiter?" hint', () => {

  test('active poll + confirmed guest: hint is shown', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(ACTIVE_POLL_EV, 'evt1', { isConfirmedGuest: true });
    expect(html).toContain("Wie geht's weiter?");
    expect(html).toContain('informieren wir dich per E-Mail');
  });

  test('active poll + confirmed guest: hint appears between confirmation and CTA', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(ACTIVE_POLL_EV, 'evt1', { isConfirmedGuest: true });
    const confirmPos = html.indexOf('Deine Abstimmung wurde gespeichert');
    const hintPos    = html.indexOf("Wie geht's weiter?");
    const ctaPos     = html.indexOf('Lust auf mehr Someday?');
    expect(confirmPos).toBeGreaterThan(-1);
    expect(hintPos).toBeGreaterThan(confirmPos);
    expect(ctaPos).toBeGreaterThan(hintPos);
  });

  test('finalized poll + confirmed guest: hint is NOT shown', () => {
    const confirmedEv = { ...FINALIZED_POLL_EV, _guestRsvp: 'dabei' };
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(confirmedEv, 'evt1', { isConfirmedGuest: true });
    expect(html).not.toContain("Wie geht's weiter?");
  });

  test('non-poll event + confirmed guest: hint is NOT shown', () => {
    const fixedDateEv = { title: 'Party', creatorName: 'Bob', date: '2026-12-25', time: '20:00', _guestRsvp: 'dabei' };
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(fixedDateEv, 'evt1', { isConfirmedGuest: true });
    expect(html).not.toContain("Wie geht's weiter?");
  });

  test('active poll + non-identified guest: hint is NOT shown', () => {
    const ctx = makeContext();
    const fn  = buildFn(ctx);
    const html = fn(ACTIVE_POLL_EV, 'evt1'); // default: no isConfirmedGuest
    expect(html).not.toContain("Wie geht's weiter?");
  });

});
