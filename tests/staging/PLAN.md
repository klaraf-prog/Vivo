# Staging Integration Test Suite — Implementation Plan

> **Status**: Plan only. Implementation deferred to a separate session.
> **Scope**: Tests against `someday-testumgebung` (staging Firebase project) only.
> **Staging URL**: `https://staging--somedayy.netlify.app`
> **Branch**: `claude/vivo-social-app-U8QOY`

---

## Goals

Automated end-to-end tests that verify full user flows against the real staging
infrastructure (Netlify Functions, Firebase RTDB, Firebase Auth) so that:

- Guest identity, RSVP and poll-vote bugs cannot regress silently.
- A failing test blocks a production release (enforced via GitHub Actions CI on the
  staging branch).
- No manual re-testing of every flow is required after each staging deploy.

---

## Flows to cover

| ID  | Flow | Key assertions |
|-----|------|----------------|
| ST-01 | Event creation (host, logged-in) | Event appears in RTDB, participants count = 1 |
| ST-02 | Guest invite link opens event view | Custom token issued, `_isGuestSession = true` |
| ST-03 | Guest RSVP — fixed-date event (Flow B) | RSVP written with correct `name`; not UID |
| ST-04 | Guest RSVP — confirmed poll date (Flow A) | Same as ST-03 |
| ST-05 | Guest poll vote (Flow C) | Vote stored; profile save toast correct |
| ST-06 | Guest profile save — success | Toast = "Du wirst per E-Mail benachrichtigt." |
| ST-07 | Guest profile save — 400 (bad email) | Error toast; email cleared from localStorage |
| ST-08 | Guest profile save — network error | Error toast; RSVP/vote still proceeds |
| ST-09 | Date change notification | RTDB updated; previous RSVPs preserved |
| ST-10 | Event cancellation | Participants notified; RTDB updated |
| ST-11 | No-name RSVP attempt | Validation error; nothing written to DB |
| ST-12 | Duplicate RSVP (second vote) | Existing key reused; no duplicate entry |

---

## Technical approach

### Test runner
- **Playwright** (already installed in the repo environment) with **Node.js**.
- Each test boots a fresh Playwright browser context (no shared state between tests).
- Tests target `https://staging--somedayy.netlify.app` directly — no local server.

### Authentication
- A **dedicated staging test account** (Firebase Auth user in `someday-testumgebung`)
  is used to create events. Its UID/email are stored as GitHub Actions secrets.
- Guest flows use real invite tokens generated during the test run.
- No privileged service-account keys are needed for read-only assertions; Firestore
  REST API with the test account's ID token covers them.
- **Regular test accounts suffice** — no extra Firebase Admin SDK keys required for
  the guest flows.

### Data isolation & cleanup
- Each test run generates events/RSVPs under a unique run ID prefix
  (e.g. `_e2e_<timestamp>_<runId>`).
- A `cleanup` hook deletes all RTDB paths the test run created, keyed by that prefix.
- The cleanup runs in `afterAll` and also on `SIGINT` / `SIGTERM` to avoid orphaned
  test data even on interrupted runs.
- **Cleanup never touches paths without the test prefix** — production data is safe
  even on accidental mis-configuration.

### Production safeguards
- The test entry point reads `STAGING_URL` from the environment and aborts with an
  explicit error if it contains `somedayy.netlify.app` without the `staging--` prefix,
  or if the Firebase project ID is not `someday-testumgebung`.
- Tests will not run against `someday-3edba` (production project) under any
  circumstances — the guard is a hard assertion, not a warning.

### Email verification
- Only pre-approved test email addresses (stored as secrets) are used in tests that
  exercise the `guest-profile` Netlify Function.
- No real emails are sent during the test run — the staging Netlify Function
  environment disables outbound email (to be confirmed during setup).

### Secrets
- No secrets appear in the repository, frontend code, or test logs.
- All credentials are injected via GitHub Actions `secrets` and accessed as
  environment variables inside the test runner process only.

---

## CI integration (GitHub Actions)

```yaml
# .github/workflows/staging-e2e.yml  (to be created during implementation)
name: Staging E2E

on:
  push:
    branches: [claude/vivo-social-app-U8QOY]
  pull_request:
    branches: [main]          # blocks production merge if staging tests fail

jobs:
  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '20' }
      - run: npm ci
      - run: npx playwright install chromium --with-deps
      - run: node tests/staging/run.js
        env:
          STAGING_URL: ${{ secrets.STAGING_URL }}
          STAGING_TEST_EMAIL: ${{ secrets.STAGING_TEST_EMAIL }}
          STAGING_TEST_PASSWORD: ${{ secrets.STAGING_TEST_PASSWORD }}
          STAGING_FIREBASE_PROJECT: someday-testumgebung
```

A failing run exits non-zero and blocks the merge.

---

## Manual setup steps (required before first run)

The following steps must be completed by a human before the automated tests can run:

1. **Create staging test account** — register a dedicated email/password user in
   Firebase Auth for the `someday-testumgebung` project. This account must be able
   to create events (i.e. have the necessary RTDB write permissions for `events/`).

2. **Add GitHub Actions secrets** — in the repository settings, add:
   - `STAGING_URL` = `https://staging--somedayy.netlify.app`
   - `STAGING_TEST_EMAIL` = email of the test account created in step 1
   - `STAGING_TEST_PASSWORD` = password of the test account
   - `STAGING_FIREBASE_PROJECT` = `someday-testumgebung` (or confirm it matches)

3. **Verify RTDB rules allow test cleanup** — the test account must be able to
   delete the RTDB paths it creates (under its own UID prefix). Confirm this does
   not require rule changes; if it does, the rule change requires explicit sign-off.

4. **Confirm staging Netlify Function disables outbound email** — check the
   `someday-testumgebung` environment variables in the Netlify dashboard to ensure
   no real email is dispatched during test runs.

5. **Verify staging Netlify branch** — confirm that pushes to
   `claude/vivo-social-app-U8QOY` auto-deploy to `staging--somedayy.netlify.app`
   (or identify the correct Netlify branch URL for this git branch).

---

## File structure (to be created during implementation)

```
tests/staging/
  PLAN.md              ← this file
  run.js               ← test entry point; validates env, then runs all suites
  helpers/
    auth.js            ← Firebase Auth login helper (test account)
    db.js              ← RTDB read/write helpers for assertion & cleanup
    guest.js           ← invite-link generation + guest token helpers
  suites/
    ST-01-event-creation.js
    ST-02-guest-invite.js
    ST-03-rsvp-fixed-date.js
    ST-04-rsvp-poll-date.js
    ST-05-poll-vote.js
    ST-06-profile-success.js
    ST-07-profile-400.js
    ST-08-profile-network-error.js
    ST-09-date-change.js
    ST-10-cancellation.js
    ST-11-no-name-validation.js
    ST-12-duplicate-rsvp.js
```
