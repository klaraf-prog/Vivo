'use strict';
// One-time setup: deploy database.rules.json to the Firebase RTDB.
//
// Protection: requires the header  X-Deploy-Secret: <DEPLOY_RULES_SECRET>
// Set DEPLOY_RULES_SECRET in Netlify → Site configuration → Environment variables.
//
// Usage (curl, header only — do NOT use query params: they appear in logs):
//   curl -X POST https://<your-site>.netlify.app/.netlify/functions/deploy-database-rules \
//        -H "X-Deploy-Secret: <your-secret>"
//
// After rules are deployed, delete DEPLOY_RULES_SECRET from Netlify env vars
// to permanently disable this endpoint (returns 500 without the env var).

const path = require('path');
const fs   = require('fs');
const { initAdmin, json } = require('./_studio-shared');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method Not Allowed — use POST with X-Deploy-Secret header' });
  }

  // Verify secret — header only; query params are intentionally not supported
  // (secrets in URLs appear in server logs, CDN access logs, and browser history)
  const secret   = process.env.DEPLOY_RULES_SECRET;
  const provided = (event.headers || {})['x-deploy-secret'] || '';

  if (!secret) {
    // Also the "disabled" state: delete DEPLOY_RULES_SECRET from Netlify to deactivate this endpoint
    return json(500, { error: 'DEPLOY_RULES_SECRET env var is not set — endpoint is disabled' });
  }
  if (provided !== secret) {
    return json(401, { error: 'Unauthorized — provide the correct X-Deploy-Secret header' });
  }

  // Read and validate the rules file
  const rulesPath = path.join(__dirname, '../../database.rules.json');
  let rulesText;
  try {
    rulesText = fs.readFileSync(rulesPath, 'utf8');
    JSON.parse(rulesText); // validate JSON
  } catch (e) {
    return json(500, { error: 'Failed to read database.rules.json: ' + e.message });
  }

  // Get an OAuth2 access token from the Firebase service account
  let accessToken;
  try {
    const app      = initAdmin();
    const tokenRes = await app.options.credential.getAccessToken();
    accessToken    = tokenRes.access_token;
  } catch (e) {
    return json(500, { error: 'Failed to get service account token: ' + e.message });
  }

  const dbUrl = (process.env.FIREBASE_RTDB_URL || '').replace(/\/$/, '');
  if (!dbUrl) return json(500, { error: 'FIREBASE_RTDB_URL not set' });

  // Deploy rules via Firebase RTDB REST API
  try {
    const res = await fetch(`${dbUrl}/.settings/rules.json`, {
      method:  'PUT',
      headers: {
        Authorization:  `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: rulesText,
    });

    const responseText = await res.text();
    if (!res.ok) {
      return json(500, {
        error:  'Firebase rejected the rules deployment',
        status: res.status,
        detail: responseText,
      });
    }

    return json(200, {
      ok:      true,
      message: 'RTDB security rules deployed successfully to ' + dbUrl,
      status:  res.status,
    });
  } catch (e) {
    return json(500, { error: 'HTTP request to Firebase failed: ' + e.message });
  }
};
