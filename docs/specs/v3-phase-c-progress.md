# Phase C progress (working file: deleted in the final commit)

If you are picking this up after a restart: read this, then `git log --oneline origin/v3-pilot-readiness`, and continue from "Next".

Order: part 2 (legal-review faults, one commit each), then C.3, C.2, C.1, then walkthroughs, docs, final checks.

## Done

- Fault 1 (six-week dates): `sixWeekLimit()` in engine/placement.ts; clocksNow, termsRows(r, chain), counter, tasks, decision message. Tests in tests/legal-fixes.test.ts. Pack 4.4/4.6/5.2 updated.

- Faults 2-4 (notices): src/audit/notices.ts (noticesOf, deadlinesNow), event notice_address_released, cmdReleaseNoticeAddress, route notice-address (+separation attack), DecisionRecord Notices UI. Pack 9.2/9.3/9.5/10.1(d). Bundle rebuilt. Walkthrough not yet extended for these.
- Fault 5 (consent wording): consent.tsx, Decide, tasks, decision.ts; pack 8.1/8.2/8.3.
- Fault 6 (small ones): search.ts note, gates sharedKind, HOW-IT-DECIDES bases + test, audit/labels.ts (data and sign-in labels; hosted ctx.hosted -> 'SYNTHETIC TRIAL DATA' notes). Pack 2.4/4.2/15.2/15.3.

## Next

7. C.3 council data; C.2 journey times; C.1 reminders.
