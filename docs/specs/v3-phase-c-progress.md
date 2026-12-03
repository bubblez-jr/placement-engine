# Phase C progress (working file: deleted in the final commit)

If you are picking this up after a restart: read this, then `git log --oneline origin/v3-pilot-readiness`, and continue from "Next".

Order: part 2 (legal-review faults, one commit each), then C.3, C.2, C.1, then walkthroughs, docs, final checks.

## Done

- Fault 1 (six-week dates): `sixWeekLimit()` in engine/placement.ts; clocksNow, termsRows(r, chain), counter, tasks, decision message. Tests in tests/legal-fixes.test.ts. Pack 4.4/4.6/5.2 updated.

- Faults 2-4 (notices): src/audit/notices.ts (noticesOf, deadlinesNow), event notice_address_released, cmdReleaseNoticeAddress, route notice-address (+separation attack), DecisionRecord Notices UI. Pack 9.2/9.3/9.5/10.1(d). Bundle rebuilt. Walkthrough not yet extended for these.
- Fault 5 (consent wording): consent.tsx, Decide, tasks, decision.ts; pack 8.1/8.2/8.3.
- Fault 6 (small ones): search.ts note, gates sharedKind, HOW-IT-DECIDES bases + test, audit/labels.ts (data and sign-in labels; hosted ctx.hosted -> 'SYNTHETIC TRIAL DATA' notes). Pack 2.4/4.2/15.2/15.3.
- C.3 council data: engine/referenceImport.ts (previews, fingerprint, FactsChangedError, rulesetChanges); commands cmdPreview/ApplyPropertyImport, cmdPreview/ApplySupplierImport, policy sealing when ctx.hosted; event reference_data_changed; routes import-preview, import-properties (needs previewSha256), supplier-preview, import-suppliers; migration 20261203000100 (supplier grants); server/load.ts + scripts/load-council-data.mjs (npm run council:load); UI ui/importPreview.tsx, ui/suppliers.tsx (hosted only); docs/COUNCIL-DATA.md. Tests: tests/council-data.test.ts, tests/db/council-data.test.ts, separation attacks, concurrency import race now preview-then-apply, schema test phase-B upgrade.
- C.2 journey times: server/travel.ts (serverTravel, forCouncil, reserveTravel atomic + savepoint, fails closed -> status_unavailable; cap env TRAVELTIME_DAILY_CAP_PER_COUNCIL default 500; route `travel` GET); codes daily_cap, busy; public function memoryLimiter (20/min/client, 600/h/instance) and closed (404) when DATABASE_URL set. Tests tests/db/travel.test.ts, tests/travel.test.ts.
- C.1 reminders: design in ARCHITECTURE.md; src/engine/reminders.ts (planReminders, sendableNow, reminderEmail); server/email.ts (Resend + stand-in); server/reminders.ts (runReminders job as placement_reminder, sendUrgentAfterCommit as caller, remindersFor); migration 20261203000200 (log columns, unique key, role, functions); handler op=reminders (CRON_SECRET), after-commit urgent path; routes my-reminders, travel (light); session emailReminders; UI: InAppOnly wording by mode, Tasks 'Reminders sent to you'; vercel.json cron 7 9 \* \* \*. Tests tests/reminders.test.ts, tests/db/reminders.test.ts, schema test for the role.
- Demo walkthrough extended (144 checks pass): six-week dates before/after move-in, consent wording, per-recipient drafts, safeguarding withheld/release, ended placement.

## Next

9. Hosted walkthrough (demo: notices, consent, six-week, safeguarding, ended placement; hosted: reminders, tasks wording, import preview seen by another officer).
10. Docs (ARCHITECTURE, HOW-IT-DECIDES, HOSTED-SETUP, PILOT-READINESS, README, spec), final checks, delete this file.
