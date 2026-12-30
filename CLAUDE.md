# Someday — Development & Release Guidelines

This file governs every AI-assisted development session on this repository.
All rules below are binding and must be followed without exception.

---

## Branches

| Branch    | Purpose                                        | Deploy target                        |
|-----------|------------------------------------------------|--------------------------------------|
| `staging` | **Default for all development work**           | `staging--somedayy.netlify.app`      |
| `main`    | Production — receives only approved releases   | `somedayy.netlify.app` (production)  |

**Working branch for Claude Code sessions:** `claude/vivo-social-app-U8QOY`
Changes are developed on the working branch, then merged to `staging`.

---

## Session Start Checklist

Before any coding work begins in a new session:

1. Run `git status` to confirm the current branch and that the tree is clean.
2. Run `git fetch origin && git log --oneline origin/staging..HEAD` to see any
   un-pushed local commits.
3. Confirm the branch matches the task (staging for all dev work).
4. Never start coding on `main` by mistake.

---

## Development Workflow

1. **All development happens on `staging`** (or on the designated working branch
   that targets `staging`). This includes features, bugfixes, refactorings,
   test additions, and documentation updates.
2. After implementing a change, commit and push to `origin/staging` so Netlify
   auto-deploys the staging environment.
3. Run the automated test suite (`npm test`) before pushing. All existing tests
   must continue to pass.
4. After every non-trivial change, provide a **manual test plan** that covers:
   - The golden path for the changed feature.
   - Edge cases and error paths.
   - Regression checks for neighbouring flows.
5. Never commit to `main` directly.
6. Never merge `staging` → `main` without an explicit release approval from the
   project owner.

---

## Release Process (staging → main)

A production release requires the following steps in order:

1. **Summary** — List all changes on `staging` since the last release, with
   commit hashes and a brief description of each change.
2. **Test results** — Report the full test run outcome (suite count, pass/fail).
3. **Explicit owner approval** — Do not proceed without a written "go ahead"
   or equivalent from the project owner in that session.
4. **Merge** — Merge `staging` into `main` (fast-forward or merge commit).
5. **Push** — Push `main` to `origin/main` to trigger the production deploy.
6. **Production smoke test** — After the deploy completes, verify at minimum:
   - The app loads at the production URL.
   - The last released feature works end-to-end.
   - No new errors appear in the Netlify function logs.

---

## Production Hotfixes

A hotfix directly on `main` is permitted **only** when:
- The bug is actively breaking production for real users.
- There is explicit written approval from the project owner in the session.

After merging a hotfix to `main`, it **must** be integrated into `staging`
immediately (cherry-pick or merge) before any other work continues, so the
branches do not diverge.

---

## Firebase Projects — Strict Separation

| Environment | Firebase project         | Netlify context          |
|-------------|--------------------------|--------------------------|
| Staging     | `someday-testumgebung`   | branch-deploy / staging  |
| Production  | `someday-3edba`          | production               |

- Never use production Firebase credentials in staging code or tests.
- Never write to the production Realtime Database outside of a production deploy.
- `studioAdminUsers/` must NOT be migrated or touched during any automated task.

---

## Email Guard (Fail-Closed)

Outside of a Netlify production context (`CONTEXT !== 'production'`), all
outbound emails are **blocked by default**. To permit sends in staging or
deploy-preview environments, set:

```
EMAIL_STAGING_ALLOWLIST=address1@example.com,address2@example.com
```

Set to `BLOCK_ALL` to suppress every send in that context.
Leave `EMAIL_STAGING_ALLOWLIST` unset in the Production environment — the guard
is completely disabled there (`CONTEXT=production`).

Never set `EMAIL_STAGING_ALLOWLIST` in the production Netlify deploy context.
Never set `BREVO_API_KEY` or any other secret in repository code or test files.

---

## Secrets Policy

- No API keys, tokens, passwords, Firebase service-account credentials, or other
  secrets may be committed to the repository in any file, including test files,
  CLAUDE.md, or comments.
- Secrets are managed exclusively through the Netlify dashboard environment
  variables and the Firebase console.
- If a secret appears in a diff, stop immediately and ask the project owner how
  to proceed before pushing.

---

## Security Rules

- Firebase Security Rules for `guestProfiles/` and `guestSecrets/` must not be
  loosened, even temporarily, to make tests pass.
- Security rules are deployed to production only after explicit sign-off from the
  project owner.
- Never disable or bypass security checks with `--no-verify` or equivalent flags.

---

## Database Safety

- Never perform destructive database operations (deletes, schema changes, bulk
  overwrites) on production data without explicit written approval.
- Test data must use a recognisable prefix (e.g. `_e2e_<timestamp>_`) and be
  cleaned up after test runs.
- Production and staging databases are never mixed.

---

## What Requires Explicit Owner Approval

The following actions require explicit written approval in the current session
before they are taken. A previous approval does not carry over to a new session.

| Action                                        | Reason                              |
|-----------------------------------------------|-------------------------------------|
| Merge `staging` → `main`                      | Production release                  |
| Push to `main`                                | Production deploy                   |
| Hotfix directly on `main`                     | Bypasses staging validation         |
| Deploy Firebase Security Rules to production  | Affects live data access            |
| Destructive database operations on production | Irreversible                        |
| Any change to production Netlify env vars     | Affects live environment            |

---

## Automated Tests

- Run `npm test` before every push to `staging`.
- All pre-existing tests must remain green. A failing test is a release blocker.
- New features and bugfixes must include regression tests.
- Tests must not make real network calls or write to Firebase (mock everything).
- Do not label a feature "end-to-end tested" if only unit/mock tests were run.

### Frontend validation tests

Client-side validation logic in `index.html` (e.g. `saveCustom()`) is **not**
covered by the server-side tests in `tests/event-create.test.js`. Dedicated
frontend tests live in `tests/frontend-*.test.js` and extract functions via vm
sandbox (see `tests/frontend-rsvp.test.js` for the pattern). Every client-side
guard that was once broken and fixed **must** have a test here.

---

## Product Logic — Group Plan Space Assignment

**Binding rule (do not change without owner approval):**

| Event kind   | Space required? |
|--------------|-----------------|
| Personal     | Never           |
| Group plan   | **Optional**    |
| Idea         | Required        |

A group plan (both poll and fixed-date) can be created without selecting any
Space. Spaceless group plans are saved normally, generate a functional invite
link, and are **not** publicly listed.

After a spaceless group plan is saved, the app navigates to the Calendar view
and opens the new event directly (using the `eventId` from the server response).

### Regression history

| Commit    | Change                                                                 |
|-----------|------------------------------------------------------------------------|
| `5e8b6e9` | Original fix: Space optional for polls (`&&D.method!=='poll'` guard)   |
| `a4923ac` | **Regression introduced**: guard removed; Space required for ALL group plans; alert message reverted to English |
| current   | Fix: Space optional for ALL group plan types (guard removed entirely)  |

**Why the 654 existing tests did not catch this regression:**
`tests/event-create.test.js` only covers the server-side Netlify function.
The broken guard lives in the client-side `saveCustom()` function, which had no
dedicated test at the time. The regression test in
`tests/frontend-event-create.test.js` (added with commit fixing `a4923ac`)
now catches any future recurrence.

---

## Event Lifecycle — Invite Link Rendering

**Binding rule (do not change without owner approval):**

The invite link (`/?e=<eventId>&t=<token>`) must reflect the current server-side
event state on every load. `_inviteEventPage()` in `index.html` is responsible
for rendering the correct UI based on the event's RTDB fields.

### State machine

| State            | RTDB fields                                              | Invite UI shown                              |
|------------------|----------------------------------------------------------|----------------------------------------------|
| Active poll      | `poll.active = true`                                     | Poll tiles ("Wann passt dir?")               |
| Finalized poll   | `poll.active = false`, `poll.confirmedOption = <id>`, `date`/`time` set | "🗓 Der Termin steht fest" card, RSVP buttons |
| Fixed-date event | No `poll` field, or `poll.active = false` with no `confirmedOption` | RSVP buttons ("Nimmst du teil?")             |
| Cancelled        | `cancelled = true`                                       | Cancellation banner, no interaction          |

### Personalized RSVP nudge (finalized poll only)

Shown above the RSVP buttons, before the guest RSVPs:

| Case | Condition | Nudge |
|------|-----------|-------|
| A | Guest/user voted for the winning option | "💚 Gute Nachrichten! Dieser Termin hat dir bei der Abstimmung gepasst…" |
| B | Guest/user voted, but NOT for the winning option | "Der gemeinsame Termin steht fest. Vielleicht klappt es bei dir ja doch?" |
| C | No prior vote, or identity not reliably known | No nudge |

Nudge disappears once RSVP is submitted. No auto-pre-selection of RSVP.
Poll votes remain in RTDB after finalization (for nudge computation).

### Visual hierarchy for finalized poll (binding order, do not reorder)

1. Event title and host (`eventCard`)
2. "🗓 Der Termin steht fest" card with date/time only
3. Personalized nudge (Cases A/B — before RSVP)
4. "Bist du dabei?" + RSVP buttons (Zusagen/Vielleicht/Absagen)
5. Calendar integration (ICS + Google Calendar) — MUST be BELOW RSVP buttons
6. RSVP confirmation panel (after RSVP submitted) + registration CTA

### Registration CTA for identified guests (`isConfirmedGuest: true`)

Shown below the RSVP section for all confirmed guests instead of the identity
panel ("Als Gast fortfahren", "Anmelden", "Registrieren"). Text:
- "Lust auf mehr Someday?"
- "Plane deine eigenen Treffen und bring deine Freunde zusammen."
- Button: "Kostenlos registrieren"
- Fine print: "Deine Teilnahme ist auch ohne Account möglich."

New visitors (no prior identification on this device) still see the identity
panel unchanged.

### Guest session restoration (`_handleInviteLink` + `_authEventPage`)

A returning guest's identity must survive the poll → finalized transition and
page reloads without re-entry of name/email.

**Two-layer protection:**

1. **Race-condition guard** (`_handleInviteLink`): `_inviteGuestEventId` is
   pre-set to `eventId` BEFORE `signInWithCustomToken` starts. This prevents
   an intermediate render (triggered by `onAuthStateChanged` mid-sign-in) from
   showing the identity panel while Firebase auth is in flight.
   On sign-in failure, `_inviteGuestEventId` is reset to `null`.

2. **localStorage fallback** (`_authEventPage`): `gpRestored` checks
   `vivo_gp_saved_<eventId>` before `hasInviteChoice`. If that key exists
   (set when the guest successfully identified), `isConfirmedGuest: true` is
   used even if Firebase auth failed. This covers sign-in failure edge cases
   without loosening authentication.

**RSVP re-auth in `_rsvp`**: if `_currentUser` is null but `_inviteChoice`
holds a `customToken`, a fresh `signInWithCustomToken` is attempted before the
RSVP request. On failure, a toast "Verbindung unterbrochen" is shown.
A saved vote alone is NOT used as authentication proof — Firebase auth is
always required before submitting an RSVP.

### Key implementation notes

- `isPollActive`, `isPollFinalized`, `isCancelled` derived from `ev.poll.active`,
  `ev.poll.confirmedOption`, `ev.cancelled` at the top of `_inviteEventPage()`.
- `hasPoll = isPollActive` (NOT `isPollActive || isPollFinalized` — that was the bug).
- For finalized polls with a confirmed guest who hasn't RSVPed yet, `confirmPanel`
  is empty but the registration CTA still shows.
- `poll-confirm.js` does NOT auto-convert guest votes to RSVPs; guests must RSVP
  explicitly after finalization.
- Tests in `tests/frontend-invite-lifecycle.test.js` cover all state transitions,
  nudge cases, visual hierarchy, and registration CTA logic.

---

## Calendar Integration — ICS Download

### Architecture

| User type       | Flow                                                                               |
|-----------------|------------------------------------------------------------------------------------|
| Authenticated   | POST `generate-ics-token` (Bearer ID token) → GET `generate-ics-user?token=<hex>` |
| Guest (invite)  | Direct GET `generate-ics?eventId=<id>&token=<inviteToken>`                         |

### Binding rules (do not change without owner approval)

- Calendar buttons must NOT appear for cancelled events or open polls.
- Firebase ID tokens must never be placed in query parameters. Use `Authorization: Bearer` headers for the token exchange POST.
- **Default duration**: events without an explicit `durationMinutes` field default to **2 hours** (120 minutes) in the ICS export.
- Event links in the ICS description must point to `app.someday.social`, not `somedayy.netlify.app`.

### Token lifecycle

- Tokens are 64 random hex chars, stored at `_icsTokens/<token>` in RTDB.
- TTL: 60 seconds from issuance. Multiple GET requests within the window are allowed.
- Tokens are deleted **only on expiry** (not on first use). Reason: iOS Safari makes two
  separate requests to the same ICS URL — one when `window.open` navigates to it
  (shows the "Kalenderdatei verfügbar" dialog) and a second when the user taps "Weiter"
  (the actual Calendar import). Single-use deletion broke the second request.
- `generate-ics-token.js` runs a best-effort cleanup of up to 20 expired tokens per call
  (via `orderByChild('expiresAt').endAt(now-1).limitToFirst(20)`), keeping the namespace tidy.

### Blank-page prevention on iOS

`window.open('', '_blank')` is called **synchronously** at the start of `_calICSUser`
(before any `await`) so iOS Safari's popup blocker permits it. After the async token
exchange completes, the opened window is navigated to the ICS URL. This keeps the event
page open in the original tab; only the new blank tab briefly shows before iOS handles
the calendar file. If `window.open` returns `null` (popup blocked), the function falls
back to `window.location.href`.

### Regression tests

- `tests/generate-ics-token.test.js` — GIT-T1..T17 (token issuance, auth, event guards)
- `tests/generate-ics-user.test.js` — GIU-T1..T17 (ICS content, expiry, multi-request)
- `tests/frontend-fixed-date-calendar.test.js` — FDC-U1..U9 (authenticated flow), FDC-S1..S7 (guest flow)

---

## Commit Message Format

```
<type>: <short summary>

<optional body — what changed and why>

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_<id>
```

Types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `release`.
