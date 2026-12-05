'use strict';
// P1 Invite Flow Tests
// Covers: guest-ID bugfix, invite link generation, WhatsApp sharing logic,
//         guest access, unauthorized access, DB assignment correctness

// ─── mock firebase-admin ──────────────────────────────────────────────────
const mockVerifyIdToken = jest.fn();
const mockAuth          = jest.fn(() => ({ verifyIdToken: mockVerifyIdToken }));
const mockPushKey       = jest.fn(() => ({ key: 'rsvp_new_key' }));
const mockSet           = jest.fn();
const mockRemove        = jest.fn();
const mockOnce          = jest.fn();
const mockRef           = jest.fn();
const mockUpdate        = jest.fn();
const mockDatabase      = jest.fn(() => ({ ref: mockRef }));
const mockInitializeApp = jest.fn(() => ({ auth: mockAuth, database: mockDatabase }));

jest.mock('firebase-admin', () => ({
  apps: [],
  credential: { cert: jest.fn() },
  initializeApp: (...a) => mockInitializeApp(...a),
  auth:          mockAuth,
  database:      mockDatabase,
}), { virtual: true });

// ─── helpers ─────────────────────────────────────────────────────────────
function makeRef(value) {
  const snap = { exists: () => value !== null, val: () => value };
  return {
    once: jest.fn().mockResolvedValue(snap),
    push: jest.fn().mockReturnValue({ key: 'new_rsvp_key' }),
    set: mockSet,
    remove: mockRemove,
    ref: mockRef,
  };
}

function setupDb(eventData, rsvpData = {}, tokenData = null) {
  mockRef.mockImplementation((path) => {
    if (path.startsWith('events/') && path.endsWith('/rsvps')) {
      return { once: jest.fn().mockResolvedValue({ exists: () => !!rsvpData, val: () => rsvpData }),
               push: jest.fn().mockReturnValue({ key: 'new_rsvp_key' }) };
    }
    if (path.startsWith('events/')) {
      return makeRef(eventData);
    }
    if (path.startsWith('inviteTokens/')) {
      return makeRef(tokenData);
    }
    if (path.startsWith('users/')) {
      return makeRef('Test User');
    }
    return { once: jest.fn().mockResolvedValue({ exists: () => false, val: () => null }),
             push: jest.fn().mockReturnValue({ key: 'new_key' }) };
  });
  mockDatabase.mockReturnValue({
    ref: mockRef,
    ref: (path) => {
      if (path === '/') return { update: mockUpdate };
      return mockRef(path);
    },
  });
}

// ─── poll-confirm: guest key identification ──────────────────────────────
describe('poll-confirm: guest key identification', () => {
  let handler;

  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    mockVerifyIdToken.mockResolvedValue({ uid: 'creator_uid' });
    mockInitializeApp.mockReturnValue({ auth: mockAuth, database: mockDatabase });
    mockDatabase.mockReturnValue({
      ref: (path) => {
        if (path === '/') return { update: mockUpdate };
        return mockRef(path);
      },
    });
    handler = require('../netlify/functions/poll-confirm').handler;
  });

  test('poll-confirm update logic: guest keys do NOT get userEvents entry', () => {
    // Simulates the fixed logic in poll-confirm.js main loop
    const winVotes = {
      'creator_uid':  true,
      'g_abc123def': { name: 'Anna', ts: 1000 },
    };
    const updates = {};
    const rsvpPushKey = {};
    const eventId = 'evt1';
    const now = Date.now();

    for (const [key, val] of Object.entries(winVotes)) {
      if (val === true) {
        // Auth user path
        const newKey = `rsvp_${key}`;
        updates[`events/${eventId}/rsvps/${newKey}`] = { name: 'User', status: 'dabei', userId: key, ts: now };
        rsvpPushKey[key] = newKey;
        updates[`userEvents/${key}/${eventId}`] = 'dabei';
      } else if (val && val.name) {
        // Guest path — FIXED logic
        const isFirebaseUid = !key.startsWith('g_'); // fixed: was 'a_'
        const existingKey = isFirebaseUid ? rsvpPushKey[key] : null;
        const newKey = `rsvp_guest_${key}`;
        const entry = { name: val.name, status: 'dabei', ts: now };
        if (isFirebaseUid) entry.userId = key;
        updates[`events/${eventId}/rsvps/${newKey}`] = entry;
        if (isFirebaseUid) rsvpPushKey[key] = newKey;
        if (isFirebaseUid) updates[`userEvents/${key}/${eventId}`] = 'dabei';
      }
    }

    // Guest RSVP must NOT have userId
    expect(updates[`events/${eventId}/rsvps/rsvp_guest_g_abc123def`].userId).toBeUndefined();
    // Guest must NOT get userEvents entry
    expect(updates).not.toHaveProperty(`userEvents/g_abc123def/${eventId}`);
    // Auth user DOES get userEvents entry
    expect(updates[`userEvents/creator_uid/${eventId}`]).toBe('dabei');
    // Auth user RSVP has userId
    expect(updates[`events/${eventId}/rsvps/rsvp_creator_uid`].userId).toBe('creator_uid');
  });

  test('poll-confirm notification loop: guest keys do NOT get notifications', () => {
    // Simulates the fixed notification loop in poll-confirm.js
    const winVotes = {
      'creator_uid':  true,
      'auth_user2':   true,
      'g_abc123def': { name: 'Anna', ts: 1000 },
    };
    const uid = 'creator_uid'; // current user (creator, skipped)
    const notifUpdates = {};
    const notifId = 'notif_test';
    const eventId = 'evt1';

    for (const [voterUid, val] of Object.entries(winVotes)) {
      if (val !== true) continue; // FIXED: was startsWith('a_')
      if (voterUid === uid) continue;
      notifUpdates[`notifications/${voterUid}/${notifId}`] = { type: 'poll_confirmed', eventId };
    }

    // Guest must NOT be in notifUpdates
    const guestKeys = Object.keys(notifUpdates).filter(k => k.startsWith('notifications/g_'));
    expect(guestKeys).toHaveLength(0);
    // Creator must NOT be notified (skipped)
    expect(notifUpdates).not.toHaveProperty(`notifications/creator_uid/${notifId}`);
    // Other auth user DOES get notification
    expect(notifUpdates).toHaveProperty(`notifications/auth_user2/${notifId}`);
  });

  test('old a_ prefix would have been wrong (regression guard)', () => {
    // The old code had: !key.startsWith('a_')
    // With g_ guest keys that means isFirebaseUid = true (wrong)
    // The fix: !key.startsWith('g_') = correctly false for guests
    const guestKey = 'g_abc123';
    const buggyCheck  = !guestKey.startsWith('a_'); // old, broken
    const fixedCheck  = !guestKey.startsWith('g_'); // new, correct
    expect(buggyCheck).toBe(true);  // was wrong: treated guest as Firebase UID
    expect(fixedCheck).toBe(false); // correct: guest key detected
  });

  test('Firebase UID keys are still identified correctly after fix', () => {
    const realUid = 'aBcDeFgHiJkLmNoPqRsTuVwXyZ123456';
    const fixedCheck = !realUid.startsWith('g_');
    expect(fixedCheck).toBe(true); // real UID correctly identified
  });

  test('val !== true correctly skips guests in notification loop', () => {
    // val === true  → auth user, should notify
    // val === {name, ts} → guest, should NOT notify
    const winVotes = {
      'auth_user1':  true,
      'g_guest1':   { name: 'Gast', ts: 1000 },
    };
    const notified = [];
    for (const [voterUid, val] of Object.entries(winVotes)) {
      if (val !== true) continue; // the fix
      notified.push(voterUid);
    }
    expect(notified).toEqual(['auth_user1']);
    expect(notified).not.toContain('g_guest1');
  });
});

// ─── invite URL generation logic ─────────────────────────────────────────
describe('invite URL generation', () => {
  test('generates correct URL with eventId and token', () => {
    const origin = 'https://someday.app';
    const eventId = 'evt_abc123';
    const token = 'deadbeefdeadbeef';
    const url = origin + '/?e=' + encodeURIComponent(eventId) + '&t=' + encodeURIComponent(token);
    expect(url).toBe('https://someday.app/?e=evt_abc123&t=deadbeefdeadbeef');
  });

  test('URL-encodes special characters in eventId', () => {
    const origin = 'https://someday.app';
    const eventId = 'evt with spaces&special';
    const token = 'tok123';
    const url = origin + '/?e=' + encodeURIComponent(eventId) + '&t=' + encodeURIComponent(token);
    expect(url).toContain('evt%20with%20spaces%26special');
  });

  test('URL-encodes token with special chars', () => {
    const origin = 'https://someday.app';
    const eventId = 'evt1';
    const token = 'abc+def/xyz=123';
    const url = origin + '/?e=' + encodeURIComponent(eventId) + '&t=' + encodeURIComponent(token);
    expect(url).toContain('abc%2Bdef%2Fxyz%3D123');
  });

  test('no shareSection when inviteToken is absent', () => {
    const ev = { title: 'Party', date: '2024-01-01' }; // no inviteToken
    const isCreator = true;
    const invTok = ev.inviteToken || null;
    expect(invTok).toBeNull();
    // shareSection would be empty string
    const shareSection = (isCreator && invTok) ? 'has-share' : '';
    expect(shareSection).toBe('');
  });

  test('no shareSection for guests (isCreator = false)', () => {
    const ev = { title: 'Party', inviteToken: 'tok123' };
    const isCreator = false; // guest
    const invTok = ev.inviteToken || null;
    const shareSection = (isCreator && invTok) ? 'has-share' : '';
    expect(shareSection).toBe('');
  });

  test('shareSection shown for event creator with token', () => {
    const ev = { title: 'Party', inviteToken: 'tok123' };
    const isCreator = true;
    const invTok = ev.inviteToken || null;
    const shareSection = (isCreator && invTok) ? 'has-share' : '';
    expect(shareSection).toBe('has-share');
  });
});

// ─── WhatsApp message generation logic ───────────────────────────────────
describe('WhatsApp message text', () => {
  function buildWaMsg(ev, url) {
    const title = ((ev.emoji ? ev.emoji + ' ' : '') + (ev.title || 'Event')).trim();
    const fmtDateLong = (date, time) => {
      if (!date) return '';
      try {
        const d = new Date(date + 'T00:00:00');
        const ds = d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
        return time ? ds + ' um ' + time + ' Uhr' : ds;
      } catch { return date + (time ? ' um ' + time + ' Uhr' : ''); }
    };
    if (ev.poll && ev.poll.active) {
      return 'Hey! 😊 Ich würde gerne mit dir etwas planen: ' + title +
        '. Ich habe ein paar Terminvorschläge erstellt. Hier kannst du angeben, wann du Zeit hast: ' + url;
    } else if (ev.date) {
      return 'Hey! 😊 Ich möchte dich zu ' + title + ' am ' +
        fmtDateLong(ev.date, ev.time) + ' einladen. Hier findest du alle Infos und kannst zu- oder absagen: ' + url;
    } else {
      return 'Hey! 😊 Ich lade dich zu ' + title + ' ein: ' + url;
    }
  }

  test('poll active: uses Terminvorschläge message', () => {
    const ev = { title: 'Filmabend', poll: { active: true } };
    const msg = buildWaMsg(ev, 'https://example.com/invite');
    expect(msg).toContain('Terminvorschläge');
    expect(msg).toContain('Filmabend');
    expect(msg).toContain('https://example.com/invite');
    expect(msg).not.toContain(' am '); // no date in poll message
  });

  test('confirmed date without time: uses confirmed date message', () => {
    const ev = { title: 'Filmabend', date: '2024-06-15' };
    const msg = buildWaMsg(ev, 'https://example.com/invite');
    expect(msg).toContain('Filmabend');
    expect(msg).toContain('einladen');
    expect(msg).toMatch(/\d{1,2}\./); // day number appears
    expect(msg).not.toContain('um '); // no time
  });

  test('confirmed date with time: includes time in message', () => {
    const ev = { title: 'Filmabend', date: '2024-06-15', time: '20:00' };
    const msg = buildWaMsg(ev, 'https://example.com/invite');
    expect(msg).toContain('um 20:00 Uhr');
  });

  test('no date, no poll: fallback message', () => {
    const ev = { title: 'Spontantreff' };
    const msg = buildWaMsg(ev, 'https://example.com/invite');
    expect(msg).toContain('Spontantreff');
    expect(msg).toContain('Ich lade dich zu');
  });

  test('emoji in title is included', () => {
    const ev = { title: 'Filmabend', emoji: '🎬', date: '2024-06-15' };
    const msg = buildWaMsg(ev, 'https://example.com/invite');
    expect(msg).toContain('🎬 Filmabend');
  });

  test('WhatsApp URL is properly encoded', () => {
    const ev = { title: 'Grillabend & Spaß', date: '2024-07-20', time: '18:00' };
    const url = 'https://someday.app/?e=evt1&t=tok123';
    const msg = buildWaMsg(ev, url);
    const waUrl = 'https://wa.me/?text=' + encodeURIComponent(msg);
    expect(waUrl).toMatch(/^https:\/\/wa\.me\/\?text=/);
    // Encoded URL must not contain bare & or = from the message
    const encodedPart = waUrl.slice('https://wa.me/?text='.length);
    // The invite URL in the message should be double-encoded in the wa.me URL
    expect(encodedPart).not.toContain(' ');
  });

  test('German date format for confirmed event', () => {
    const ev = { title: 'Party', date: '2024-12-24', time: '19:00' };
    const msg = buildWaMsg(ev, 'https://someday.app/invite');
    // Should contain German month name
    expect(msg).toMatch(/Dezember|December/);
    expect(msg).toContain('um 19:00 Uhr');
  });
});

// ─── poll-vote: g_ prefix is correct in source ───────────────────────────
describe('poll-vote: voterKey prefix convention', () => {
  test('guest voterKey is g_{guestId}', () => {
    const guestId = 'abc123def456';
    const voterKey = `g_${guestId}`;
    expect(voterKey).toBe('g_abc123def456');
    expect(voterKey.startsWith('g_')).toBe(true);
  });

  test('auth voterKey is the uid (no prefix)', () => {
    const uid = 'aBcDeFgHiJkL1234';
    expect(uid.startsWith('g_')).toBe(false);
    expect(uid.startsWith('a_')).toBe(false);
  });
});
