'use strict';
// E2E browser tests for guest identity prompt (Flow A + Flow B).
// Uses Playwright (system-installed) + a local HTTP server serving a fixture page.
// Run standalone: node tests/e2e/guest-identity.e2e.js
// Not included in npm test (jest) — requires a headless browser.

const http = require('http');
const { chromium } = require('playwright');

// ── Fixture HTML ──────────────────────────────────────────────────────────────

const FIXTURE_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Guest Identity E2E Fixture</title></head>
<body>

<!-- Flow B: fixed-date event (no poll) -->
<section id="flow-b">
  <h2>Flow B – Fixed Date RSVP</h2>
  <div id="guest-form-b">
    <input type="text" id="guest-name-rsvp" placeholder="Dein Name">
    <input type="email" id="guest-email-rsvp" placeholder="E-Mail">
  </div>
  <div class="toggle">
    <button id="btn-dabei-b" onclick="_rsvpCheckGuestIdentity('ev1','dabei')">Going</button>
    <button id="btn-nein-b" onclick="_rsvpCheckGuestIdentity('ev1','nein')">No</button>
  </div>
</section>

<!-- Flow A: confirmed poll date -->
<section id="flow-a">
  <h2>Flow A – Confirmed Poll RSVP</h2>
  <div id="poll-anon-form">
    <input type="text" id="poll-anon-inp" placeholder="Dein Name">
    <input type="email" id="poll-email-inp" placeholder="E-Mail">
  </div>
  <div class="toggle">
    <button id="btn-dabei-a"
      onclick="_rsvpGuest('ev1','dabei',localStorage.getItem('vivo_poll_anon_name')||'')">Zusagen</button>
  </div>
</section>

<script>
// ── Mock environment ──────────────────────────────────────────────────────────
let _isGuestSession = true;
let _guestEventData = null;

const _currentUser = {
  uid: 'g_testguest',
  isAnonymous: false,
  getIdToken: async () => 'fake-token',
};

function esc(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function getGuestId(eventId) { return 'testguestid123'; }
function getGuestSecret(eventId) { return 'a'.repeat(32); }

function _showToast(msg) { window._lastToast = msg; }
function render() {}
async function _refreshGuestEventData(eventId, token) { return Promise.resolve(); }
async function _rsvp(eventId, status, name) {
  window._lastRsvp = { eventId, status, name };
}

// Track fetch calls for assertion
window._fetchCalls = [];
const _origFetch = window.fetch;
window.fetch = async (url, opts) => {
  window._fetchCalls.push({ url, body: opts && opts.body ? JSON.parse(opts.body) : null });
  return { ok: true, json: async () => ({}) };
};

// ── Functions under test (copied verbatim from index.html post-fix) ───────────

async function _rsvpGuest(eventId, fbStatus, guestName) {
  if (!_currentUser || _currentUser.isAnonymous || _isGuestSession) {
    const nameInp = document.getElementById('poll-anon-inp');
    const resolvedName = (nameInp ? nameInp.value.trim() : '') || guestName || '';
    if (!resolvedName) {
      if (nameInp) {
        nameInp.focus();
        nameInp.style.borderColor = '#e74c3c';
        setTimeout(() => { nameInp.style.borderColor = ''; }, 2500);
      }
      _showToast('Bitte gib zuerst deinen Namen ein');
      return;
    }
    guestName = resolvedName;
    localStorage.setItem('vivo_poll_anon_name', guestName);
    if (_currentUser && _isGuestSession) {
      const emailInp = document.getElementById('poll-email-inp');
      const email = (emailInp ? emailInp.value.trim() : '') || localStorage.getItem('vivo_guest_email') || '';
      if (email) {
        localStorage.setItem('vivo_guest_email', email);
        try {
          const idToken = await _currentUser.getIdToken();
          const guestId = getGuestId(eventId);
          const guestSecret = getGuestSecret(eventId);
          await fetch('/.netlify/functions/guest-profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + idToken },
            body: JSON.stringify({ eventId, guestId, name: guestName, email, guestSecret }),
          });
        } catch (e) {}
      }
    }
  }
  try { localStorage.setItem('vivo_rsvp_guest_' + eventId, fbStatus); } catch {}
  if (_guestEventData && _guestEventData.id === eventId) {
    if (!_guestEventData._guestRsvp) _guestEventData._guestRsvp = {};
    _guestEventData._guestRsvp[eventId] = fbStatus;
  }
  render();
  if (_currentUser) {
    try {
      const token = await _currentUser.getIdToken();
      const body  = { eventId, status: fbStatus };
      if (guestName) body.guestName = String(guestName).trim().slice(0, 100);
      const rsvpRes = await fetch('/.netlify/functions/event-rsvp', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (rsvpRes.ok) {
        const invTok = localStorage.getItem('vivo_invite_' + eventId);
        if (invTok) _refreshGuestEventData(eventId, invTok).catch(() => {});
      }
    } catch (e) {}
  }
}

async function _rsvpCheckGuestIdentity(eventId, status) {
  const nameInp = document.getElementById('guest-name-rsvp');
  const name = (nameInp ? nameInp.value.trim() : '') || localStorage.getItem('vivo_poll_anon_name') || '';
  if (!name) {
    if (nameInp) {
      nameInp.focus();
      nameInp.style.borderColor = '#e74c3c';
      setTimeout(() => { nameInp.style.borderColor = ''; }, 2500);
    }
    _showToast('Bitte gib zuerst deinen Namen ein');
    return;
  }
  localStorage.setItem('vivo_poll_anon_name', name);
  if (_currentUser && _isGuestSession) {
    const emailInp = document.getElementById('guest-email-rsvp');
    const email = (emailInp ? emailInp.value.trim() : '') || localStorage.getItem('vivo_guest_email') || '';
    if (email) {
      localStorage.setItem('vivo_guest_email', email);
      try {
        const idToken = await _currentUser.getIdToken();
        const guestId = getGuestId(eventId);
        const guestSecret = getGuestSecret(eventId);
        await fetch('/.netlify/functions/guest-profile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + idToken },
          body: JSON.stringify({ eventId, guestId, name, email, guestSecret }),
        });
      } catch (e) {}
    }
  }
  try { localStorage.setItem('vivo_rsvp_guest_' + eventId, status); } catch {}
  render();
  await _rsvp(eventId, status, name);
  const invTok = localStorage.getItem('vivo_invite_' + eventId);
  if (invTok) _refreshGuestEventData(eventId, invTok).catch(() => {});
}
</script>
</body></html>`;

// ── Test runner ───────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

function assert(label, condition, detail) {
  if (condition) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.error(`  ✗ ${label}${detail ? ': ' + detail : ''}`);
    failed++;
  }
}

async function runTests() {
  // Start local HTTP server
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_HTML);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const BASE = `http://127.0.0.1:${port}`;

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const ctx = await browser.newContext();

  try {
    // ── Flow B tests ──────────────────────────────────────────────────────────
    console.log('\nFlow B — Fixed-date RSVP:');

    // B1: identity form visible
    {
      const page = await ctx.newPage();
      await page.goto(BASE);
      const inp = await page.$('#guest-name-rsvp');
      assert('B1 name input is present', inp !== null);
      await page.close();
    }

    // B2: RSVP without name → validation error
    {
      const page = await ctx.newPage();
      await page.goto(BASE);
      await page.click('#btn-dabei-b');
      await page.waitForTimeout(100);
      const toast = await page.evaluate(() => window._lastToast);
      const borderColor = await page.evaluate(() => {
        const el = document.getElementById('guest-name-rsvp');
        return el ? el.style.borderColor : '';
      });
      assert('B2 toast shown on empty name', toast === 'Bitte gib zuerst deinen Namen ein', `toast="${toast}"`);
      assert('B2 input highlighted red', borderColor === 'rgb(231, 76, 60)' || borderColor === '#e74c3c', `color="${borderColor}"`);
      await page.close();
    }

    // B3: RSVP with name → _lastRsvp.name set correctly
    {
      const page = await ctx.newPage();
      await page.goto(BASE);
      await page.fill('#guest-name-rsvp', 'Max Mustermann');
      await page.click('#btn-dabei-b');
      await page.waitForTimeout(200);
      const lastRsvp = await page.evaluate(() => window._lastRsvp);
      assert('B3 _rsvp called with correct name', lastRsvp && lastRsvp.name === 'Max Mustermann', JSON.stringify(lastRsvp));
      assert('B3 _rsvp called with correct status', lastRsvp && lastRsvp.status === 'dabei', JSON.stringify(lastRsvp));
      await page.close();
    }

    // B4: with name + email → guest-profile fetch called BEFORE event-rsvp fetch
    {
      const page = await ctx.newPage();
      await page.goto(BASE);
      await page.fill('#guest-name-rsvp', 'Max Mustermann');
      await page.fill('#guest-email-rsvp', 'max@example.com');
      await page.click('#btn-dabei-b');
      await page.waitForTimeout(300);
      const fetchCalls = await page.evaluate(() => window._fetchCalls.map(c => c.url));
      const profileIdx = fetchCalls.indexOf('/.netlify/functions/guest-profile');
      const rsvpIdx = fetchCalls.findIndex(u => u.includes('event-rsvp'));
      assert('B4 guest-profile fetch occurs', profileIdx !== -1, `calls=${JSON.stringify(fetchCalls)}`);
      // event-rsvp is called via _rsvp → fetch not in this fixture (goes through _rsvp mock)
      // but guest-profile must be the first fetch
      assert('B4 guest-profile called before any other fetch', profileIdx === 0, `profileIdx=${profileIdx}`);
      await page.close();
    }

    // B5: name saved to localStorage
    {
      const page = await ctx.newPage();
      await page.goto(BASE);
      await page.fill('#guest-name-rsvp', 'Erika Musterfrau');
      await page.click('#btn-dabei-b');
      await page.waitForTimeout(200);
      const stored = await page.evaluate(() => localStorage.getItem('vivo_poll_anon_name'));
      assert('B5 name saved to localStorage', stored === 'Erika Musterfrau', `stored="${stored}"`);
      await page.close();
    }

    // ── Flow A tests ──────────────────────────────────────────────────────────
    console.log('\nFlow A — Confirmed poll RSVP:');

    // A6: poll-anon-inp present (identity form visible)
    {
      const page = await ctx.newPage();
      await page.goto(BASE);
      const inp = await page.$('#poll-anon-inp');
      assert('A6 poll-anon-inp is present', inp !== null);
      await page.close();
    }

    // A7: RSVP without name → validation error
    {
      const page = await ctx.newPage();
      await page.goto(BASE);
      await page.evaluate(() => localStorage.clear()); // clear leftover state from Flow B tests
      await page.click('#btn-dabei-a');
      await page.waitForTimeout(100);
      const toast = await page.evaluate(() => window._lastToast);
      const borderColor = await page.evaluate(() => {
        const el = document.getElementById('poll-anon-inp');
        return el ? el.style.borderColor : '';
      });
      assert('A7 toast shown on empty name', toast === 'Bitte gib zuerst deinen Namen ein', `toast="${toast}"`);
      assert('A7 input highlighted red', borderColor === 'rgb(231, 76, 60)' || borderColor === '#e74c3c', `color="${borderColor}"`);
      await page.close();
    }

    // A8: RSVP with name → _rsvp called with correct name via event-rsvp fetch
    {
      const page = await ctx.newPage();
      await page.goto(BASE);
      await page.fill('#poll-anon-inp', 'Anna Schmidt');
      await page.click('#btn-dabei-a');
      await page.waitForTimeout(300);
      const fetchCalls = await page.evaluate(() => window._fetchCalls);
      const rsvpCall = fetchCalls.find(c => c.url && c.url.includes('event-rsvp'));
      assert('A8 event-rsvp fetch called', rsvpCall !== undefined, `calls=${JSON.stringify(fetchCalls.map(c=>c.url))}`);
      assert('A8 guestName sent correctly', rsvpCall && rsvpCall.body && rsvpCall.body.guestName === 'Anna Schmidt',
        `body=${JSON.stringify(rsvpCall && rsvpCall.body)}`);
      await page.close();
    }

  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n${'─'.repeat(50)}`);
  console.log(`Result: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests().catch(e => { console.error('E2E runner error:', e); process.exit(1); });
