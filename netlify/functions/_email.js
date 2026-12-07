'use strict';
// Internal email utility — NOT a Netlify function endpoint.
// Provider: Brevo transactional email API (EU data storage, DPA available).
// Set BREVO_API_KEY and EMAIL_FROM env vars.
// Manual setup:
//   1. Create account at https://app.brevo.com
//   2. Verify sender domain in Settings → Senders & Domains
//   3. Generate API key in Settings → API Keys → Create API Key
//   4. Set BREVO_API_KEY env var in Netlify dashboard
//   5. Optionally set EMAIL_FROM (default: 'Someday <noreply@someday.app>')
// To switch providers: replace _callBrevoApi() with another provider's REST call.
// The sendPollConfirmedEmail interface is the stable API.

const { googleCalendarLink } = require('./_calendar');

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const EMAIL_TIMEOUT_MS = 9000;

function _fmtDateDE(date, time) {
  if (!date) return '';
  try {
    const d = new Date(date + 'T00:00:00');
    const ds = d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    return time ? ds + ' um ' + time + ' Uhr' : ds;
  } catch { return date + (time ? ' um ' + time + ' Uhr' : ''); }
}

function _esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function _buildPollConfirmedHtml({ name, eventTitle, dateLabel, location, eventUrl, googleCalUrl, icsUrl }) {
  const safeTitle    = _esc(eventTitle);
  const safeName     = _esc(name || 'Gast');
  const safeDate     = _esc(dateLabel);
  const safeLocation = _esc(location || '');
  const locationRow  = safeLocation
    ? `<tr><td style="padding:4px 0;color:#68786d;font-size:14px">📍 ${safeLocation}</td></tr>`
    : '';

  const calSection = googleCalUrl ? `
    <table cellpadding="0" cellspacing="0" style="margin-bottom:24px;width:100%">
    <tr><td style="padding:0 0 10px;font-size:13px;font-weight:600;color:#183b28">Zum Kalender hinzufügen:</td></tr>
    <tr><td>
      <table cellpadding="0" cellspacing="0"><tr>
        <td style="padding-right:8px">
          <a href="${_esc(googleCalUrl)}" target="_blank"
             style="display:inline-block;padding:10px 16px;font-size:13px;font-weight:600;color:#183b28;background:#e7f7e4;border-radius:8px;text-decoration:none">
            📅 Google Kalender
          </a>
        </td>
        ${icsUrl ? `<td><a href="${_esc(icsUrl)}" target="_blank"
             style="display:inline-block;padding:10px 16px;font-size:13px;font-weight:600;color:#183b28;background:#e7f7e4;border-radius:8px;text-decoration:none">
            📥 ICS (Apple / Outlook)
          </a></td>` : ''}
      </tr></table>
    </td></tr>
    </table>` : '';

  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle}</title>
<style>
  body{margin:0;padding:0;background:#f4f7f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif}
  a{color:#287e43}
  @media(max-width:600px){.wrapper{padding:16px!important}}
</style>
</head>
<body>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f7f4">
<tr><td class="wrapper" style="padding:40px 16px">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.07)">

  <!-- Header -->
  <tr><td style="background:#183b28;padding:28px 32px;text-align:center">
    <span style="font-size:28px;font-weight:800;color:#fff;letter-spacing:-0.5px">someday</span>
  </td></tr>

  <!-- Body -->
  <tr><td style="padding:32px">
    <p style="margin:0 0 8px;font-size:13px;color:#68786d;text-transform:uppercase;letter-spacing:.5px;font-weight:600">Terminbestätigung</p>
    <h1 style="margin:0 0 20px;font-size:22px;font-weight:800;color:#183b28;line-height:1.2">${safeTitle}</h1>
    <p style="margin:0 0 20px;font-size:16px;color:#183b28">Hallo ${safeName},</p>
    <p style="margin:0 0 24px;font-size:15px;color:#3a4a3f;line-height:1.5">
      Der Termin steht fest! Hier sind die Details:
    </p>

    <!-- Event card -->
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#e7f7e4;border-radius:12px;padding:20px 24px;margin-bottom:28px">
    <tr><td>
      <table cellpadding="0" cellspacing="0">
        <tr><td style="padding:0 0 8px;font-size:16px;font-weight:700;color:#183b28">📅 ${safeDate}</td></tr>
        ${locationRow}
      </table>
    </td></tr>
    </table>

    <p style="margin:0 0 24px;font-size:15px;color:#3a4a3f;line-height:1.5">
      Bist du dabei? Öffne die Einladung, um deine Antwort zu bestätigen:
    </p>

    <!-- CTA Button -->
    <table cellpadding="0" cellspacing="0" style="margin-bottom:28px">
    <tr><td style="border-radius:10px;background:#65db70">
      <a href="${_esc(eventUrl)}" target="_blank"
         style="display:inline-block;padding:14px 28px;font-size:15px;font-weight:700;color:#183b28;text-decoration:none;letter-spacing:-.1px">
        Jetzt zu-&nbsp;oder absagen →
      </a>
    </td></tr>
    </table>

    ${calSection}

    <p style="margin:0;font-size:13px;color:#98a89f;line-height:1.5">
      Falls der Button nicht funktioniert, kopiere diesen Link in deinen Browser:<br>
      <a href="${_esc(eventUrl)}" style="word-break:break-all">${_esc(eventUrl)}</a>
    </p>
  </td></tr>

  <!-- Footer -->
  <tr><td style="background:#f4f7f4;padding:20px 32px;text-align:center;border-top:1px solid #e6eae3">
    <p style="margin:0;font-size:12px;color:#98a89f;line-height:1.6">
      Diese E-Mail wurde von Someday gesendet.<br>
      Du erhältst sie, weil du zu diesem Event eingeladen wurdest.<br>
      Diese E-Mail enthält keine Werbung.
    </p>
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>`;
}

async function _callBrevoApi({ apiKey, fromAddr, to, subject, html, idempotencyKey }) {
  const payload = {
    sender:  { name: fromAddr.replace(/<[^>]+>/, '').trim() || 'Someday', email: (fromAddr.match(/<([^>]+)>/) || [, fromAddr])[1] },
    to:      [{ email: to }],
    subject,
    htmlContent: html,
  };

  const headers = {
    'api-key':      apiKey,
    'Content-Type': 'application/json',
    'accept':       'application/json',
  };
  if (idempotencyKey) {
    // X-Mailin-custom: custom tag for Brevo dashboard filtering/tracking only.
    // It does NOT prevent duplicate sends. Deduplication is handled by the
    // emailQueue transaction in poll-confirm.js / email-retry.js.
    headers['X-Mailin-custom'] = String(idempotencyKey).slice(0, 255);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EMAIL_TIMEOUT_MS);

  try {
    const res = await fetch(BREVO_API_URL, {
      method:  'POST',
      headers,
      body:    JSON.stringify(payload),
      signal:  controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      const errText = await res.text().catch(() => String(res.status));
      return { error: `Brevo HTTP ${res.status}: ${errText.slice(0, 200)}` };
    }

    const data = await res.json().catch(() => ({}));
    return { ok: true, id: data.messageId || data.id || null };
  } catch (e) {
    clearTimeout(timer);
    if (e.name === 'AbortError') return { error: 'Email API timeout' };
    return { error: e.message };
  }
}

/**
 * Sends a poll-confirmed notification email via Brevo.
 * Returns { ok, id } on success, { skipped: true } if no API key, or { error } on failure.
 * Never throws — callers must NOT let email failures block the main confirmation flow.
 *
 * @param {{ to, name, eventTitle, date, time?, location?, eventUrl,
 *           idempotencyKey?, googleCalUrl?, icsUrl? }} opts
 */
async function sendPollConfirmedEmail({ to, name, eventTitle, date, time, location, eventUrl,
                                        idempotencyKey, googleCalUrl, icsUrl }) {
  // Staging email isolation: if EMAIL_STAGING_ALLOWLIST is set, only send to
  // explicitly listed addresses. Set to 'BLOCK_ALL' to suppress all sends.
  // This env var must NEVER be set in the Production deploy context.
  const allowlist = process.env.EMAIL_STAGING_ALLOWLIST;
  if (allowlist !== undefined) {
    const permitted = allowlist === 'BLOCK_ALL'
      ? []
      : allowlist.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (!permitted.includes(to.toLowerCase())) {
      console.warn(`[email] STAGING: send to <${to}> blocked — not in EMAIL_STAGING_ALLOWLIST`);
      return { skipped: true, stagingBlocked: true };
    }
    console.log(`[email] STAGING: send to <${to}> permitted by allowlist`);
  }

  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) {
    console.warn('[email] BREVO_API_KEY not set — skipping email');
    return { skipped: true };
  }

  try {
    const dateLabel = _fmtDateDE(date, time);
    const calUrl    = googleCalUrl || googleCalendarLink({ title: eventTitle, date, time, location });
    const html      = _buildPollConfirmedHtml({
      name, eventTitle, dateLabel, location, eventUrl,
      googleCalUrl: calUrl,
      icsUrl:       icsUrl || null,
    });
    const subject  = `Dein Termin steht fest! – ${eventTitle}`;
    const fromAddr = process.env.EMAIL_FROM || 'Someday <noreply@someday.app>';

    return await _callBrevoApi({ apiKey, fromAddr, to, subject, html, idempotencyKey });
  } catch (e) {
    console.error('[email] unexpected error:', e.message);
    return { error: e.message };
  }
}

// ── Event cancelled email ──────────────────────────────────────────────────

function _buildEventCancelledHtml({ name, eventTitle, dateLabel }) {
  const safeTitle = _esc(eventTitle);
  const safeName  = _esc(name || 'Gast');
  const safeDate  = _esc(dateLabel);
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle}</title>
<style>
  body{margin:0;padding:0;background:#f4f7f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif}
  a{color:#287e43}
  @media(max-width:600px){.wrapper{padding:16px!important}}
</style>
</head>
<body>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f7f4">
<tr><td class="wrapper" style="padding:40px 16px">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.07)">
  <tr><td style="background:#183b28;padding:28px 32px;text-align:center">
    <span style="font-size:28px;font-weight:800;color:#fff;letter-spacing:-0.5px">someday</span>
  </td></tr>
  <tr><td style="padding:32px">
    <p style="margin:0 0 8px;font-size:13px;color:#68786d;text-transform:uppercase;letter-spacing:.5px;font-weight:600">Event abgesagt</p>
    <h1 style="margin:0 0 20px;font-size:22px;font-weight:800;color:#183b28;line-height:1.2">${safeTitle}</h1>
    <p style="margin:0 0 20px;font-size:16px;color:#183b28">Hallo ${safeName},</p>
    <p style="margin:0 0 24px;font-size:15px;color:#3a4a3f;line-height:1.5">
      Leider müssen wir dir mitteilen, dass dieses Event abgesagt wurde${safeDate ? ` (war geplant für ${safeDate})` : ''}.
    </p>
  </td></tr>
  <tr><td style="background:#f4f7f4;padding:20px 32px;text-align:center;border-top:1px solid #e6eae3">
    <p style="margin:0;font-size:12px;color:#98a89f;line-height:1.6">
      Diese E-Mail wurde von Someday gesendet.<br>
      Du erhältst sie, weil du zu diesem Event eingeladen wurdest.<br>
      Diese E-Mail enthält keine Werbung.
    </p>
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

async function sendEventCancelledEmail({ to, name, eventTitle, date, time, idempotencyKey }) {
  const allowlist = process.env.EMAIL_STAGING_ALLOWLIST;
  if (allowlist !== undefined) {
    const permitted = allowlist === 'BLOCK_ALL'
      ? []
      : allowlist.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (!permitted.includes(to.toLowerCase())) {
      console.warn(`[email] STAGING: send to <${to}> blocked — not in EMAIL_STAGING_ALLOWLIST`);
      return { skipped: true, stagingBlocked: true };
    }
    console.log(`[email] STAGING: send to <${to}> permitted by allowlist`);
  }

  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) {
    console.warn('[email] BREVO_API_KEY not set — skipping email');
    return { skipped: true };
  }

  try {
    const dateLabel = _fmtDateDE(date, time);
    const html      = _buildEventCancelledHtml({ name, eventTitle, dateLabel });
    const subject   = `„${eventTitle}" wurde abgesagt`;
    const fromAddr  = process.env.EMAIL_FROM || 'Someday <noreply@someday.app>';
    return await _callBrevoApi({ apiKey, fromAddr, to, subject, html, idempotencyKey });
  } catch (e) {
    console.error('[email] unexpected error:', e.message);
    return { error: e.message };
  }
}

// ── Date changed email ─────────────────────────────────────────────────────

function _buildDateChangedHtml({ name, eventTitle, oldDateLabel, newDateLabel, location, eventUrl }) {
  const safeTitle    = _esc(eventTitle);
  const safeName     = _esc(name || 'Gast');
  const safeOld      = _esc(oldDateLabel);
  const safeNew      = _esc(newDateLabel);
  const safeLocation = _esc(location || '');
  const locationRow  = safeLocation
    ? `<tr><td style="padding:4px 0;color:#68786d;font-size:14px">📍 ${safeLocation}</td></tr>`
    : '';

  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle}</title>
<style>
  body{margin:0;padding:0;background:#f4f7f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif}
  a{color:#287e43}
  @media(max-width:600px){.wrapper{padding:16px!important}}
</style>
</head>
<body>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f7f4">
<tr><td class="wrapper" style="padding:40px 16px">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.07)">
  <tr><td style="background:#183b28;padding:28px 32px;text-align:center">
    <span style="font-size:28px;font-weight:800;color:#fff;letter-spacing:-0.5px">someday</span>
  </td></tr>
  <tr><td style="padding:32px">
    <p style="margin:0 0 8px;font-size:13px;color:#68786d;text-transform:uppercase;letter-spacing:.5px;font-weight:600">Termin geändert</p>
    <h1 style="margin:0 0 20px;font-size:22px;font-weight:800;color:#183b28;line-height:1.2">${safeTitle}</h1>
    <p style="margin:0 0 20px;font-size:16px;color:#183b28">Hallo ${safeName},</p>
    <p style="margin:0 0 24px;font-size:15px;color:#3a4a3f;line-height:1.5">
      Der Termin für dieses Event wurde geändert.
    </p>
    ${safeOld ? `<table width="100%" cellpadding="0" cellspacing="0" style="background:#fce8e8;border-radius:12px;padding:16px 20px;margin-bottom:16px">
    <tr><td>
      <table cellpadding="0" cellspacing="0">
        <tr><td style="font-size:12px;font-weight:700;color:#c0392b;text-transform:uppercase;letter-spacing:.5px;padding-bottom:4px">Alter Termin</td></tr>
        <tr><td style="font-size:15px;font-weight:600;color:#c0392b;text-decoration:line-through">${safeOld}</td></tr>
      </table>
    </td></tr>
    </table>` : ''}
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#e7f7e4;border-radius:12px;padding:20px 24px;margin-bottom:28px">
    <tr><td>
      <table cellpadding="0" cellspacing="0">
        <tr><td style="font-size:12px;font-weight:700;color:#287e43;text-transform:uppercase;letter-spacing:.5px;padding-bottom:4px">Neuer Termin</td></tr>
        <tr><td style="padding:0 0 8px;font-size:16px;font-weight:700;color:#183b28">📅 ${safeNew}</td></tr>
        ${locationRow}
      </table>
    </td></tr>
    </table>
    <table cellpadding="0" cellspacing="0" style="margin-bottom:28px">
    <tr><td style="border-radius:10px;background:#65db70">
      <a href="${_esc(eventUrl)}" target="_blank"
         style="display:inline-block;padding:14px 28px;font-size:15px;font-weight:700;color:#183b28;text-decoration:none;letter-spacing:-.1px">
        Einladung öffnen →
      </a>
    </td></tr>
    </table>
    <p style="margin:0;font-size:13px;color:#98a89f;line-height:1.5">
      Falls der Button nicht funktioniert, kopiere diesen Link in deinen Browser:<br>
      <a href="${_esc(eventUrl)}" style="word-break:break-all">${_esc(eventUrl)}</a>
    </p>
  </td></tr>
  <tr><td style="background:#f4f7f4;padding:20px 32px;text-align:center;border-top:1px solid #e6eae3">
    <p style="margin:0;font-size:12px;color:#98a89f;line-height:1.6">
      Diese E-Mail wurde von Someday gesendet.<br>
      Du erhältst sie, weil du zu diesem Event eingeladen wurdest.<br>
      Diese E-Mail enthält keine Werbung.
    </p>
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

async function sendDateChangedEmail({ to, name, eventTitle, oldDate, oldTime, newDate, newTime,
                                      location, eventUrl, idempotencyKey }) {
  const allowlist = process.env.EMAIL_STAGING_ALLOWLIST;
  if (allowlist !== undefined) {
    const permitted = allowlist === 'BLOCK_ALL'
      ? []
      : allowlist.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (!permitted.includes(to.toLowerCase())) {
      console.warn(`[email] STAGING: send to <${to}> blocked — not in EMAIL_STAGING_ALLOWLIST`);
      return { skipped: true, stagingBlocked: true };
    }
    console.log(`[email] STAGING: send to <${to}> permitted by allowlist`);
  }

  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) {
    console.warn('[email] BREVO_API_KEY not set — skipping email');
    return { skipped: true };
  }

  try {
    const oldDateLabel = _fmtDateDE(oldDate, oldTime);
    const newDateLabel = _fmtDateDE(newDate, newTime);
    const html         = _buildDateChangedHtml({ name, eventTitle, oldDateLabel, newDateLabel,
                                                 location, eventUrl });
    const subject      = `Neuer Termin: ${eventTitle}`;
    const fromAddr     = process.env.EMAIL_FROM || 'Someday <noreply@someday.app>';
    return await _callBrevoApi({ apiKey, fromAddr, to, subject, html, idempotencyKey });
  } catch (e) {
    console.error('[email] unexpected error:', e.message);
    return { error: e.message };
  }
}

// ── Poll vote confirmation email ───────────────────────────────────────────

function _buildPollVoteConfirmedHtml({ name, eventTitle, eventUrl }) {
  const safeTitle = _esc(eventTitle);
  const safeName  = _esc(name || 'Gast');
  return `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle}</title>
<style>
  body{margin:0;padding:0;background:#f4f7f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif}
  a{color:#287e43}
  @media(max-width:600px){.wrapper{padding:16px!important}}
</style>
</head>
<body>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f7f4">
<tr><td class="wrapper" style="padding:40px 16px">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,.07)">
  <tr><td style="background:#183b28;padding:28px 32px;text-align:center">
    <span style="font-size:28px;font-weight:800;color:#fff;letter-spacing:-0.5px">someday</span>
  </td></tr>
  <tr><td style="padding:32px">
    <p style="margin:0 0 8px;font-size:13px;color:#68786d;text-transform:uppercase;letter-spacing:.5px;font-weight:600">Abstimmung gespeichert</p>
    <h1 style="margin:0 0 20px;font-size:22px;font-weight:800;color:#183b28;line-height:1.2">${safeTitle}</h1>
    <p style="margin:0 0 20px;font-size:16px;color:#183b28">Hallo ${safeName},</p>
    <p style="margin:0 0 24px;font-size:15px;color:#3a4a3f;line-height:1.5">
      Deine Abstimmung wurde gespeichert. Die Terminfindung läuft noch — du wirst benachrichtigt, sobald der finale Termin feststeht.
    </p>
    <table cellpadding="0" cellspacing="0" style="margin-bottom:28px">
    <tr><td style="border-radius:10px;background:#65db70">
      <a href="${_esc(eventUrl)}" target="_blank"
         style="display:inline-block;padding:14px 28px;font-size:15px;font-weight:700;color:#183b28;text-decoration:none;letter-spacing:-.1px">
        Abstimmung ansehen →
      </a>
    </td></tr>
    </table>
    <p style="margin:0;font-size:13px;color:#98a89f;line-height:1.5">
      Falls der Button nicht funktioniert, kopiere diesen Link in deinen Browser:<br>
      <a href="${_esc(eventUrl)}" style="word-break:break-all">${_esc(eventUrl)}</a>
    </p>
  </td></tr>
  <tr><td style="background:#f4f7f4;padding:20px 32px;text-align:center;border-top:1px solid #e6eae3">
    <p style="margin:0;font-size:12px;color:#98a89f;line-height:1.6">
      Diese E-Mail wurde von Someday gesendet.<br>
      Du erhältst sie, weil du an einer Terminabstimmung teilgenommen hast.<br>
      Diese E-Mail enthält keine Werbung.
    </p>
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

async function sendPollVoteConfirmedEmail({ to, name, eventTitle, eventUrl, idempotencyKey }) {
  const allowlist = process.env.EMAIL_STAGING_ALLOWLIST;
  if (allowlist !== undefined) {
    const permitted = allowlist === 'BLOCK_ALL'
      ? []
      : allowlist.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (!permitted.includes(to.toLowerCase())) {
      console.warn(`[email] STAGING: send to <${to}> blocked — not in EMAIL_STAGING_ALLOWLIST`);
      return { skipped: true, stagingBlocked: true };
    }
    console.log(`[email] STAGING: send to <${to}> permitted by allowlist`);
  }

  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) {
    console.warn('[email] BREVO_API_KEY not set — skipping email');
    return { skipped: true };
  }

  try {
    const html     = _buildPollVoteConfirmedHtml({ name, eventTitle, eventUrl });
    const subject  = `Deine Abstimmung wurde gespeichert – ${eventTitle}`;
    const fromAddr = process.env.EMAIL_FROM || 'Someday <noreply@someday.app>';
    return await _callBrevoApi({ apiKey, fromAddr, to, subject, html, idempotencyKey });
  } catch (e) {
    console.error('[email] unexpected error:', e.message);
    return { error: e.message };
  }
}

module.exports = { sendPollConfirmedEmail, sendEventCancelledEmail, sendDateChangedEmail, sendPollVoteConfirmedEmail };
