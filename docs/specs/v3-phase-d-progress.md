# Phase D progress (working file, deleted at the end of the phase)

Branch `v3-pilot-readiness`, started from `cc27165`. Baseline: `npm run check` 633 tests; `npm run test:db` 126 tests (about 55 s).

## Done

- D.1 authorisation over every route and job; DB functions as each role; request limits (migration 20261204000100); email set-up faults; anchor outside the database + `anchor:check`; CSP and headers (both walkthroughs); CSV formula injection, encodings, streamed body limit; log-field test; SECURITY.md; idle warning.
- Found and fixed: plain error messages returned to callers (low); staff flash before table refresh (walkthrough flake).

## Next

1. D.2 axe in both walkthroughs, keyboard-only run, contrast test, fixes; ACCESSIBILITY.md.
2. D.4 consent button on ended placements; hosted reminder title; GO-LIVE-CHECKLIST, HOSTED-SETUP, BACKUPS, reply to Spenser, docs pass.
