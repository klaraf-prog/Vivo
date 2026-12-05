'use strict';
// Internal email utility — NOT a Netlify function endpoint.
// Uses Resend (already in package.json). Set RESEND_API_KEY and EMAIL_FROM env vars.
// Idempotency: callers check emailNotified/... before calling to prevent duplicate sends.
// A send failure does NOT throw — it returns { error } so callers can continue safely.

const { Resend } = require('resend');

let _resend = null;
function _getResend() {
  if (!_resend) _resend = new Resend(process.env.RESEND_API_KEY);
  return _resend;
}

function _fmtDateDE(date, time) {
  if (!date) return '';
  try {
    const d = new Date(date + 'T00:00:00');
    const ds = d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    return time ? ds + ' um ' + time + ' Uhr' : ds;
  } catch { return date + (time ? ' um ' + time + ' Uhr' : ''); }
}

function _buildPollConfirmedHtml({ name, eventTitle, dateLabel, location, eventUrl }) {
  const safeTitle    = eventTitle.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeName     = (name || 'Gast').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeDate     = dateLabel.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeLocation = location ? location.replace(/</g, '&lt;').replace(/>/g, '&gt;') : '';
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
      <a href="${eventUrl}" target="_blank"
         style="display:inline-block;padding:14px 28px;font-size:15px;font-weight:700;color:#183b28;text-decoration:none;letter-spacing:-.1px">
        Jetzt zu-&nbsp;oder absagen →
      </a>
    </td></tr>
    </table>

    <p style="margin:0;font-size:13px;color:#98a89f;line-height:1.5">
      Falls der Button nicht funktioniert, kopiere diesen Link in deinen Browser:<br>
      <a href="${eventUrl}" style="word-break:break-all">${eventUrl}</a>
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

/**
 * Sends a poll-confirmed notification email.
 * Returns { ok: true, id } on success, { skipped: true } if no API key, or { error } on failure.
 * Never throws — callers must NOT let email failures block the main confirmation flow.
 */
async function sendPollConfirmedEmail({ to, name, eventTitle, date, time, location, eventUrl }) {
  if (!process.env.RESEND_API_KEY) {
    console.warn('[email] RESEND_API_KEY not set — skipping email');
    return { skipped: true };
  }

  try {
    const resend     = _getResend();
    const dateLabel  = _fmtDateDE(date, time);
    const html       = _buildPollConfirmedHtml({ name, eventTitle, dateLabel, location, eventUrl });
    const subject    = `Dein Termin steht fest! – ${eventTitle}`;
    const fromAddr   = process.env.EMAIL_FROM || 'Someday <noreply@someday.app>';

    const { data, error } = await resend.emails.send({
      from:    fromAddr,
      to:      [to],
      subject,
      html,
    });

    if (error) {
      console.error('[email] Resend error:', error.message || error);
      return { error: String(error.message || error) };
    }

    return { ok: true, id: data?.id };
  } catch (e) {
    console.error('[email] unexpected error:', e.message);
    return { error: e.message };
  }
}

module.exports = { sendPollConfirmedEmail };
